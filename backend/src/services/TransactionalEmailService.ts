import crypto from 'crypto';
import { EmailDelivery, IEmailDelivery, EmailProviderName } from '../models/EmailDelivery.model';
import { EmailSuppression } from '../models/EmailSuppression.model';
import { User } from '../models/user.model';
import {
  EmailTemplateCode,
  EmailSuppressionReason,
  EMAIL_MAX_ATTEMPTS,
  EMAIL_SEND_LEASE_MS,
  ESSENTIAL_ACCOUNT_EMAIL_TEMPLATES,
  PROVISIONED_ACTIVATION_EMAIL_TEMPLATES,
  getRetryDelayMs,
} from '../constants/email';
import { isReservedPlaceholderEmail } from '../utils/deletionPlaceholder';
import { getEmailProvider } from '../emails';
import { ApiError } from '../utils/ApiError';

export interface SendTransactionalEmailParams {
  to: string;
  templateCode: EmailTemplateCode;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  /** Business-event idempotency key — e.g. `password-reset:<userId>:<generation>`. Repeated calls with the SAME key never send a second time. */
  idempotencyKey: string;
  relatedEntityType?: string;
  relatedEntityId?: string;
  /** Bounded, non-sensitive context only — the caller MUST NEVER put a raw security token here. */
  metadata?: Record<string, unknown>;
}

const TERMINAL_STATUSES = new Set(['sent', 'delivered', 'bounced', 'complained', 'suppressed', 'cancelled']);

/**
 * The ONLY path business services use to send a transactional email
 * (PR-COMM-1) — never call an email provider SDK/HTTP API directly from a
 * business service. Handles idempotency, suppression, delivery-record
 * persistence, the immediate first send attempt, and holds the rendered
 * content (`pendingContent`, a `select:false` field — see the model) just
 * long enough for the background retry worker to finish an in-flight send;
 * that content is deleted the moment the delivery reaches a terminal
 * state. Never logs the rendered HTML/text (which may embed a raw
 * security-link token) — only the subject and recipient are ever logged.
 */
class TransactionalEmailService {
  async sendTransactionalEmail(params: SendTransactionalEmailParams): Promise<IEmailDelivery> {
    const recipient = params.to.trim().toLowerCase();
    if (!recipient || !recipient.includes('@')) {
      throw new ApiError(400, 'A valid recipient email is required');
    }
    const recipientHash = this.hashRecipient(recipient);

    const existing = await EmailDelivery.findOne({ idempotencyKey: params.idempotencyKey });
    if (existing) {
      // Same deliberate business event — never send a second time, even on
      // an HTTP retry of the calling request.
      return existing;
    }

    const suppressed = await this.isSuppressed(recipient, params.templateCode);

    let created: IEmailDelivery;
    try {
      created = await EmailDelivery.create({
        recipient,
        recipientHash,
        templateCode: params.templateCode,
        // QA-BL-070: the inline first attempt is created already claimed ('sending' + lease), so the retry worker can
        // neither pick it up while it is in flight nor lose it if this process dies before the attempt is recorded.
        status: suppressed ? 'suppressed' : 'sending',
        ...(suppressed ? {} : { claimToken: crypto.randomUUID(), leaseExpiresAt: new Date(Date.now() + EMAIL_SEND_LEASE_MS) }),
        provider: this.currentProviderName(),
        subjectSnapshot: params.subject.slice(0, 300),
        relatedEntityType: params.relatedEntityType,
        relatedEntityId: params.relatedEntityId,
        attemptCount: 0,
        maxAttempts: EMAIL_MAX_ATTEMPTS,
        idempotencyKey: params.idempotencyKey,
        metadata: params.metadata,
        pendingContent: suppressed ? undefined : { html: params.html, text: params.text, replyTo: params.replyTo },
      });
    } catch (error: any) {
      if (error?.code === 11000) {
        // Race: a concurrent call with the same key won — return its record.
        const winner = await EmailDelivery.findOne({ idempotencyKey: params.idempotencyKey });
        if (winner) return winner;
      }
      throw error;
    }

    if (suppressed) {
      return created;
    }

    return this.attemptSend(created);
  }

  /**
   * Performs exactly one send attempt for a delivery that already has
   * `pendingContent` loaded (either just-created above, or re-fetched with
   * `.select('+pendingContent')` by the retry worker). Idempotent against
   * being called on an already-terminal delivery.
   */
  async attemptSend(delivery: IEmailDelivery): Promise<IEmailDelivery> {
    if (TERMINAL_STATUSES.has(delivery.status)) {
      return delivery;
    }
    // QA-BL-070: the outcome is written only while this caller still holds the 'sending' claim, and the claim is
    // released with it.
    if (delivery.claimToken) {
      delivery.$where = { claimToken: delivery.claimToken };
      delivery.claimToken = undefined;
      delivery.leaseExpiresAt = undefined;
    }
    if (!delivery.pendingContent) {
      // Nothing to send (already cleared, or somehow never set) — treat as
      // a permanent failure rather than looping forever with no content.
      delivery.status = 'failed';
      delivery.failureCode = 'MISSING_CONTENT';
      delivery.failureMessage = 'No rendered content was available for this delivery';
      delivery.failedAt = new Date();
      await delivery.save();
      return delivery;
    }

    const provider = getEmailProvider();
    const now = new Date();
    delivery.attemptCount += 1;
    delivery.lastAttemptAt = now;

    if (!provider) {
      // Infra/config issue, not a recipient-side rejection — treated as
      // transient so it retries (bounded by maxAttempts) in case the
      // provider gets configured before attempts run out.
      return this.recordFailure(delivery, { code: 'EMAIL_PROVIDER_UNAVAILABLE', message: 'No email provider is configured' }, true);
    }

    const content = delivery.pendingContent;
    let result;
    try {
      result = await provider.sendEmail({
        to: delivery.recipient,
        subject: delivery.subjectSnapshot,
        html: content.html,
        text: content.text,
        replyTo: content.replyTo,
        idempotencyKey: delivery.idempotencyKey,
      });
    } catch (error: any) {
      return this.recordFailure(delivery, { code: 'PROVIDER_EXCEPTION', message: String(error?.message || error).slice(0, 300) }, true);
    }

    if (result.accepted) {
      delivery.status = 'sent';
      delivery.sentAt = now;
      delivery.providerMessageId = result.providerMessageId;
      delivery.failureCode = undefined;
      delivery.failureMessage = undefined;
      delivery.nextAttemptAt = undefined;
      delivery.pendingContent = undefined;
      await delivery.save();
      console.log('[TransactionalEmailService] Email sent', {
        deliveryId: delivery._id.toString(),
        templateCode: delivery.templateCode,
        recipient: delivery.recipient,
        provider: provider.name,
      });
      return delivery;
    }

    return this.recordFailure(delivery, { code: result.failureCode, message: result.failureMessage }, result.transient !== false);
  }

  private async recordFailure(
    delivery: IEmailDelivery,
    failure: { code?: string; message?: string },
    transient: boolean
  ): Promise<IEmailDelivery> {
    const now = new Date();
    delivery.failureCode = failure.code?.slice(0, 100);
    delivery.failureMessage = failure.message?.slice(0, 500);

    const attemptsRemaining = delivery.attemptCount < delivery.maxAttempts;
    if (transient && attemptsRemaining) {
      delivery.status = 'queued';
      delivery.nextAttemptAt = new Date(now.getTime() + getRetryDelayMs(delivery.attemptCount + 1));
    } else {
      delivery.status = 'failed';
      delivery.failedAt = now;
      delivery.nextAttemptAt = undefined;
      delivery.pendingContent = undefined;
    }

    await delivery.save();
    console.error('[TransactionalEmailService] Email send attempt failed', {
      deliveryId: delivery._id.toString(),
      templateCode: delivery.templateCode,
      recipient: delivery.recipient,
      failureCode: delivery.failureCode,
      attemptCount: delivery.attemptCount,
      willRetry: delivery.status === 'queued',
    });
    return delivery;
  }

  /**
   * QA-BL-058 / QA-BL-129 (Phase 2D policy): whether this send is suppressed.
   *  - A deletion placeholder address (`@deleted.invalid`, legacy `@deleted.inv`) is never sent to.
   *  - A bounce/complaint suppression always applies, to every template.
   *  - The suppression written when an account is deleted protects that person's former address. While a NEW,
   *    non-deleted account the owner activated holds the address (never one an organization provisioned and that is
   *    still awaiting activation, QA-BL-430) AND that account verified the address after the suppression was created
   *    (QA-BL-431; before that only the verification email itself is sent), it is lifted ONLY for essential account email to that account
   *    (ESSENTIAL_ACCOUNT_EMAIL_TEMPLATES: verification, password reset, account setup); every other template —
   *    organization invitations, employer interview invitations, anything added later (including any future
   *    marketing category) — stays suppressed. It applies fully again if that account is deleted too.
   *    Deletion suppressions recorded before `source` existed are recognised by reason MANUAL, which only account
   *    deletion writes.
   *  - QA-BL-440 (QA-6C2): until the suppression is lifted, the account-activation mail is still delivered:
   *    EMAIL_VERIFICATION to any live account, and the set-up link (ACCOUNT_SETUP, PASSWORD_RESET,
   *    ORGANIZATION_INVITATION) to an organization-provisioned account still awaiting activation.
   *  - No unsubscribe or mail-preference mechanism exists; a future 'marketing' template is never essential.
   */
  private async isSuppressed(recipient: string, templateCode: EmailTemplateCode): Promise<boolean> {
    if (isReservedPlaceholderEmail(recipient)) return true;
    const suppression = await EmailSuppression.findOne({ normalizedEmail: recipient });
    if (!suppression) return false;
    const isDeletionSuppression =
      suppression.source === 'account_deletion' || (suppression.reason === EmailSuppressionReason.MANUAL && !suppression.source);
    if (!isDeletionSuppression) return true;
    // QA-BL-440 (QA-6C2 approved policy): an ORGANIZATION_INVITATION is service mail, except when it is the activation
    // link of an account an organization provisioned for this address (see ACCOUNT_ACTIVATION_EMAIL_TEMPLATES).
    const activationOnly = !ESSENTIAL_ACCOUNT_EMAIL_TEMPLATES.has(templateCode);
    if (activationOnly && !PROVISIONED_ACTIVATION_EMAIL_TEMPLATES.has(templateCode)) return true;
    const liveAccount = await User.findOne({ email: recipient, isDeleted: { $ne: true } })
      .select('isVerified emailVerifiedAt pendingPasswordActivation')
      .lean();
    if (!liveAccount) return true;
    const pendingActivation = liveAccount.pendingPasswordActivation === true;
    if (!pendingActivation && !activationOnly) {
      // QA-BL-431 (QA-6C approved policy): the deletion suppression is lifted only after FRESH verification — the live,
      // owner-activated account verified this address after the suppression was created. An account an organization
      // provisioned and that is still awaiting activation never lifts it (QA-BL-430).
      const verifiedAt = liveAccount.emailVerifiedAt ? new Date(liveAccount.emailVerifiedAt).getTime() : 0;
      const freshlyVerified = Boolean(liveAccount.isVerified) && verifiedAt > new Date(suppression.createdAt).getTime();
      if (freshlyVerified) return false;
    }
    // Not lifted: only the mail the new holder needs to set up and verify the account is delivered (QA-BL-431/440).
    //  - EMAIL_VERIFICATION, to any live account (the means of fresh verification);
    //  - for an organization-provisioned account still awaiting activation, its set-up link: ACCOUNT_SETUP,
    //    PASSWORD_RESET (a reset of a never-activated account is its set-up link and verifies the address on
    //    completion) and ORGANIZATION_INVITATION (the activation link of invited owners, trainers and recruiters).
    // Completing either path verifies the address, after which the suppression is lifted as above.
    if (templateCode === EmailTemplateCode.EMAIL_VERIFICATION) return false;
    if (pendingActivation && PROVISIONED_ACTIVATION_EMAIL_TEMPLATES.has(templateCode)) return false;
    return true;
  }

  private hashRecipient(normalizedEmail: string): string {
    return crypto.createHash('sha256').update(normalizedEmail).digest('hex');
  }

  private currentProviderName(): EmailProviderName {
    const provider = getEmailProvider();
    return (provider?.name as EmailProviderName) || 'resend';
  }
}

export const transactionalEmailService = new TransactionalEmailService();
