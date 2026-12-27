import crypto from 'crypto';
import { PaymentOrder } from '../models/PaymentOrder.model';
import { PaymentWebhookEvent, IPaymentWebhookEvent } from '../models/PaymentWebhookEvent.model';
import { getPaymentProvider } from '../payments';
import { billingSettlementService, SETTLEABLE_STATUSES } from './BillingSettlementService';
import { logError, logWarn } from '../middleware/logger';
import { claimWebhookEvent, isPermanentWebhookFailure, WebhookRejection } from './webhookEventClaim';
import { billingAdminService } from './BillingAdminService';
import { captureException } from '../config/monitoring';

export interface WebhookProcessingOutcome {
  httpStatus: number;
  body: { success: boolean; message: string };
}

/**
 * Razorpay webhook processing (PR-BILL-3, QA-BL-059). Signature is verified
 * against the RAW request body bytes (never the parsed/re-serialized JSON — a
 * re-serialization can byte-differ from what Razorpay actually signed).
 *
 * Nothing is written for a request that fails authentication or carries a
 * malformed payload: only an authenticated event is claimed for processing
 * (see webhookEventClaim), so an unauthenticated request can neither block a
 * genuine event nor fill the database. A transient processing failure returns
 * 5xx, so Razorpay redelivers the event and the redelivery re-claims it; a
 * permanent rejection (wrong amount, non-captured payment) returns 200 and is
 * never retried.
 */
class RazorpayWebhookService {
  async handleWebhook(rawBody: Buffer, signatureHeader: string | undefined): Promise<WebhookProcessingOutcome> {
    const provider = getPaymentProvider();
    if (!provider) {
      return { httpStatus: 503, body: { success: false, message: 'Payment provider is not configured' } };
    }

    if (!provider.verifyWebhookSignature(rawBody, signatureHeader)) {
      logWarn('[RazorpayWebhookService] Rejected webhook with an invalid signature', { bytes: rawBody.length });
      return { httpStatus: 400, body: { success: false, message: 'Invalid signature' } };
    }

    let payload: any;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return { httpStatus: 400, body: { success: false, message: 'Invalid webhook payload' } };
    }
    if (!payload || typeof payload !== 'object' || typeof payload.event !== 'string') {
      return { httpStatus: 400, body: { success: false, message: 'Invalid webhook payload' } };
    }

    const eventType: string = payload.event;
    const paymentEntity = payload?.payload?.payment?.entity;
    const orderEntity = payload?.payload?.order?.entity;
    const providerPaymentId: string | undefined = typeof paymentEntity?.id === 'string' ? paymentEntity.id : undefined;
    const providerOrderIdRaw = paymentEntity?.order_id || orderEntity?.id;
    const providerOrderId: string | undefined = typeof providerOrderIdRaw === 'string' ? providerOrderIdRaw : undefined;

    // Razorpay does not guarantee a stable event id on every plan/webhook
    // configuration — a deterministic fingerprint of the raw body makes a
    // redelivery of the exact same event map to the same row.
    const providerEventId = crypto.createHash('sha256').update(rawBody).digest('hex');

    const claim = await claimWebhookEvent<IPaymentWebhookEvent>(
      PaymentWebhookEvent,
      { provider: 'razorpay', providerEventId },
      { eventType, providerOrderId, providerPaymentId }
    );
    if (claim.kind === 'duplicate') {
      return { httpStatus: 200, body: { success: true, message: 'Event already processed' } };
    }
    if (claim.kind === 'in_flight') {
      return { httpStatus: 200, body: { success: true, message: 'Event is already being processed' } };
    }
    const eventDoc = claim.doc;

    try {
      const outcome = await this.processEvent(eventType, payload);
      eventDoc.processingStatus = outcome;
      eventDoc.processedAt = new Date();
      await eventDoc.save();
      return { httpStatus: 200, body: { success: true, message: 'Webhook received' } };
    } catch (error: any) {
      const permanent = isPermanentWebhookFailure(error);
      eventDoc.processingStatus = 'failed';
      eventDoc.retryable = !permanent;
      eventDoc.failureReason = String(error?.message || error).slice(0, 500);
      await eventDoc.save();
      // Durably recorded above for admin/reconciliation visibility (PR-BILL-3);
      // also surfaced to structured logs + Sentry.
      const normalizedError = error instanceof Error ? error : new Error(String(error?.message || error));
      logError('[RazorpayWebhookService] Event processing failed', { eventType, permanent, error: normalizedError.message });
      captureException(normalizedError, { eventType, permanent, webhookEventId: eventDoc._id.toString() });
      if (permanent) {
        // Will never succeed on redelivery: acknowledge it.
        return { httpStatus: 200, body: { success: true, message: 'Webhook received' } };
      }
      // Transient: ask Razorpay to redeliver; the redelivery re-claims this event.
      return { httpStatus: 500, body: { success: false, message: 'Webhook processing failed; it will be retried' } };
    }
  }

  /** The order a provider order id belongs to, including one replaced by a checkout retry (late capture). */
  private async findOrderByProviderOrderId(providerOrderId: string) {
    return (
      (await PaymentOrder.findOne({ provider: 'razorpay', providerOrderId })) ??
      (await PaymentOrder.findOne({ provider: 'razorpay', previousProviderOrderIds: providerOrderId }))
    );
  }

  private async processEvent(eventType: string, payload: any): Promise<'processed' | 'ignored'> {
    switch (eventType) {
      case 'payment.captured': {
        const paymentEntity = payload?.payload?.payment?.entity;
        if (!paymentEntity?.order_id || !paymentEntity?.id) return 'ignored';
        const order = await this.findOrderByProviderOrderId(String(paymentEntity.order_id));
        if (!order) return 'ignored';
        // The signed event must describe a captured payment for exactly this order's amount and currency
        // (QA-BL-048); anything else is recorded as a failure and never settles.
        if (paymentEntity.status !== undefined && paymentEntity.status !== 'captured') {
          throw new WebhookRejection(`payment.captured event carries payment status "${paymentEntity.status}"`);
        }
        if (Number(paymentEntity.amount) !== order.amountPaise || String(paymentEntity.currency || '').toUpperCase() !== String(order.currency).toUpperCase()) {
          throw new WebhookRejection('Captured payment amount or currency does not match the order');
        }
        await billingSettlementService.settleSuccessfulPayment((order._id as any).toString(), {
          providerPaymentId: paymentEntity.id,
          source: 'webhook',
        });
        return 'processed';
      }

      case 'payment.failed': {
        const paymentEntity = payload?.payload?.payment?.entity;
        if (!paymentEntity?.order_id) return 'ignored';
        const order = await this.findOrderByProviderOrderId(String(paymentEntity.order_id));
        if (!order || !SETTLEABLE_STATUSES.includes(order.status)) {
          // Never let a stale/out-of-order failure event downgrade a settled
          // (paid, refunded) or closed order.
          return 'ignored';
        }
        await PaymentOrder.updateOne(
          { _id: order._id, status: { $in: SETTLEABLE_STATUSES } },
          {
            $set: {
              status: 'failed',
              failureCode: paymentEntity.error_code || 'PAYMENT_FAILED',
              failureMessage: String(paymentEntity.error_description || 'Payment failed').slice(0, 500),
            },
          }
        );
        return 'processed';
      }

      case 'subscription.charged': {
        // Foundation only — this codebase's MVP does not create Razorpay
        // recurring subscriptions yet (manual renewal checkout is the
        // supported mode). Reserved for when that mode is added.
        return 'ignored';
      }

      case 'payment.dispute.created': {
        // Reserved for future dispute handling — no automatic entitlement
        // change happens purely from a dispute being opened.
        return 'ignored';
      }

      case 'refund.created':
      case 'refund.processed':
      case 'refund.failed': {
        const paymentEntity = payload?.payload?.payment?.entity;
        const refundEntity = payload?.payload?.refund?.entity;
        const providerPaymentId = paymentEntity?.id ?? refundEntity?.payment_id;
        if (typeof providerPaymentId !== 'string' || !providerPaymentId) return 'ignored';
        const order = await PaymentOrder.findOne({ provider: 'razorpay', providerPaymentId });
        if (!order) return 'ignored';
        // Each refund id is counted once, whatever order the events arrive in;
        // amount_refunded is used only when the refund entity has no amount.
        const cumulative = Number(paymentEntity?.amount_refunded ?? 0);
        const entityAmount = Number(refundEntity?.amount ?? 0);
        const amountPaise =
          Number.isFinite(entityAmount) && entityAmount > 0
            ? entityAmount
            : Math.max((Number.isFinite(cumulative) ? cumulative : 0) - (order.refundedAmountPaise ?? 0), 0);
        if (amountPaise <= 0) return 'ignored';
        const record = {
          refundId: typeof refundEntity?.id === 'string' ? refundEntity.id : `webhook:${providerPaymentId}:${cumulative}`,
          amountPaise,
          source: 'webhook' as const,
        };

        if (eventType === 'refund.created') {
          // Not final yet (QA-BL-119): reserve the amount, change nothing else.
          if (refundEntity?.status === 'processed') {
            const done = await billingAdminService.finalizeRefund(String(order._id), record);
            return done ? 'processed' : 'ignored';
          }
          const pending = await billingAdminService.recordPendingRefund(String(order._id), record);
          return pending ? 'processed' : 'ignored';
        }
        if (eventType === 'refund.failed') {
          await billingAdminService.markRefundFailed(String(order._id), record);
          return 'processed';
        }
        // refund.processed — final: totals, status and purchased credits (QA-BL-072).
        // The total is the sum of this order's processed refunds, never the
        // payment's amount_refunded, which may include refunds still pending.
        const applied = await billingAdminService.finalizeRefund(String(order._id), record);
        return applied ? 'processed' : 'ignored';
      }

      default:
        return 'ignored';
    }
  }
}

export const razorpayWebhookService = new RazorpayWebhookService();
