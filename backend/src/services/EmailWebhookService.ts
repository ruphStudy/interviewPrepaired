import crypto from 'crypto';
import { EmailDelivery } from '../models/EmailDelivery.model';
import { EmailProviderEvent, IEmailProviderEvent } from '../models/EmailProviderEvent.model';
import { EmailSuppression } from '../models/EmailSuppression.model';
import { EmailSuppressionReason } from '../constants/email';
import { env } from '../config/environment';
import { logError, logWarn } from '../middleware/logger';
import { claimWebhookEvent, isPermanentWebhookFailure } from './webhookEventClaim';
import { captureException } from '../config/monitoring';

export interface WebhookProcessingOutcome {
  httpStatus: number;
  body: { success: boolean; message: string };
}

/**
 * Resend delivery/bounce/complaint webhook processing (PR-COMM-6). Resend
 * signs webhooks using the Svix format: HMAC-SHA256 over
 * `${svix-id}.${svix-timestamp}.${rawBody}`, keyed by the base64-decoded
 * secret (after stripping the `whsec_` prefix), base64-encoded, compared
 * against one or more `v1,<sig>` values in the `svix-signature` header.
 * `svix-id` doubles as our EmailProviderEvent idempotency key — Resend
 * guarantees it is stable across redelivery of the exact same event.
 */
class EmailWebhookService {
  verifySignature(rawBody: Buffer, headers: { id?: string; timestamp?: string; signature?: string }): boolean {
    if (!env.emailWebhookSecret || !headers.id || !headers.timestamp || !headers.signature) {
      return false;
    }
    try {
      const signedContent = `${headers.id}.${headers.timestamp}.${rawBody.toString('utf8')}`;
      const provided = headers.signature
        .split(' ')
        .map((part) => part.split(',')[1])
        .filter(Boolean) as string[];
      // The previous secret is accepted only while a rotation is configured (QA-BL-059).
      const secrets = [env.emailWebhookSecret, env.emailWebhookSecretPrevious].filter(Boolean);
      return secrets.some((secret) => {
        const secretBytes = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
        const expected = crypto.createHmac('sha256', secretBytes).update(signedContent).digest('base64');
        return provided.some((sig) => this.safeCompare(sig, expected));
      });
    } catch {
      return false;
    }
  }

  async handleWebhook(
    rawBody: Buffer,
    headers: { id?: string; timestamp?: string; signature?: string }
  ): Promise<WebhookProcessingOutcome> {
    if (!env.emailWebhookSecret) {
      return { httpStatus: 503, body: { success: false, message: 'Email webhook is not configured' } };
    }

    // Authenticate before ANY write (QA-BL-059): an unsigned or wrongly
    // signed request never creates an event row, so it can neither occupy a
    // genuine event's svix-id nor fill the database.
    if (!this.verifySignature(rawBody, headers)) {
      logWarn('[EmailWebhookService] Rejected webhook with an invalid signature', { bytes: rawBody.length });
      return { httpStatus: 400, body: { success: false, message: 'Invalid signature' } };
    }

    let payload: any;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return { httpStatus: 400, body: { success: false, message: 'Invalid webhook payload' } };
    }
    if (!payload || typeof payload !== 'object' || typeof payload.type !== 'string') {
      return { httpStatus: 400, body: { success: false, message: 'Invalid webhook payload' } };
    }

    const eventType: string = payload.type;
    const providerMessageId: string | undefined = typeof payload?.data?.email_id === 'string' ? payload.data.email_id : undefined;
    // svix-id (part of the signed content) is the stable dedup key.
    const providerEventId = headers.id || crypto.createHash('sha256').update(rawBody).digest('hex');
    const occurredAt = payload?.created_at ? new Date(payload.created_at) : undefined;

    const claim = await claimWebhookEvent<IEmailProviderEvent>(
      EmailProviderEvent,
      { provider: 'resend', providerEventId },
      { providerMessageId, eventType, ...(occurredAt && !Number.isNaN(occurredAt.getTime()) ? { occurredAt } : {}) }
    );
    if (claim.kind === 'duplicate') {
      return { httpStatus: 200, body: { success: true, message: 'Event already processed' } };
    }
    if (claim.kind === 'in_flight') {
      return { httpStatus: 200, body: { success: true, message: 'Event is already being processed' } };
    }
    const eventDoc = claim.doc;

    try {
      const outcome = await this.applyEvent(eventType, providerMessageId);
      eventDoc.processingStatus = outcome;
      await eventDoc.save();
      return { httpStatus: 200, body: { success: true, message: 'Webhook received' } };
    } catch (error: any) {
      const permanent = isPermanentWebhookFailure(error);
      eventDoc.processingStatus = 'failed';
      eventDoc.retryable = !permanent;
      eventDoc.failureReason = String(error?.message || error).slice(0, 500);
      await eventDoc.save();
      // Same alert-ready-signal discipline as RazorpayWebhookService — durably
      // recorded above, and also surfaced to structured logs + Sentry.
      const normalizedError = error instanceof Error ? error : new Error(String(error?.message || error));
      logError('[EmailWebhookService] Event processing failed', { eventType, permanent, error: normalizedError.message });
      captureException(normalizedError, { eventType, permanent, webhookEventId: eventDoc._id.toString() });
      if (permanent) {
        return { httpStatus: 200, body: { success: true, message: 'Webhook received' } };
      }
      // Transient: Svix redelivers on 5xx and the redelivery re-claims this event.
      return { httpStatus: 500, body: { success: false, message: 'Webhook processing failed; it will be retried' } };
    }
  }

  private async applyEvent(eventType: string, providerMessageId?: string): Promise<'processed' | 'ignored'> {
    if (!providerMessageId) return 'ignored';

    const delivery = await EmailDelivery.findOne({ provider: 'resend', providerMessageId });
    if (!delivery) return 'ignored';

    switch (eventType) {
      case 'email.delivered':
        if (delivery.status !== 'bounced' && delivery.status !== 'complained') {
          delivery.status = 'delivered';
          delivery.deliveredAt = new Date();
          await delivery.save();
        }
        return 'processed';

      case 'email.bounced': {
        delivery.status = 'bounced';
        delivery.bouncedAt = new Date();
        await delivery.save();
        await this.suppress(delivery.recipient, EmailSuppressionReason.HARD_BOUNCE, 'resend');
        return 'processed';
      }

      case 'email.complained': {
        delivery.status = 'complained';
        await delivery.save();
        await this.suppress(delivery.recipient, EmailSuppressionReason.COMPLAINT, 'resend');
        return 'processed';
      }

      default:
        return 'ignored';
    }
  }

  private async suppress(normalizedEmail: string, reason: EmailSuppressionReason, provider: string): Promise<void> {
    try {
      await EmailSuppression.create({ normalizedEmail, reason, provider });
    } catch (error: any) {
      if (error?.code !== 11000) throw error; // already suppressed — fine
      // QA-BL-058: an existing account-deletion suppression stops applying while a new account owns the address, so a
      // real bounce/complaint must upgrade it to an unconditional suppression rather than be swallowed.
      await EmailSuppression.updateOne(
        { normalizedEmail, reason: EmailSuppressionReason.MANUAL },
        { $set: { reason, provider }, $unset: { source: 1 } }
      );
    }
  }

  private safeCompare(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'base64');
    const bufB = Buffer.from(b, 'base64');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  }
}

export const emailWebhookService = new EmailWebhookService();
