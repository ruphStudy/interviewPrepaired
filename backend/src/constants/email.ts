/**
 * Transactional email foundation (PR-COMM). Stable template codes and
 * retry policy — centralized here so retry timing/attempt bounds are never
 * duplicated or drifted between the send path and the retry worker.
 */
export enum EmailTemplateCode {
  PASSWORD_RESET = 'PASSWORD_RESET',
  ORGANIZATION_INVITATION = 'ORGANIZATION_INVITATION',
  EMPLOYER_INTERVIEW_INVITATION = 'EMPLOYER_INTERVIEW_INVITATION',
  EMAIL_VERIFICATION = 'EMAIL_VERIFICATION',
  ACCOUNT_SETUP = 'ACCOUNT_SETUP',
  /** QA-6B: an institute asks an existing account's owner to link it to their student record. */
  STUDENT_LINK_INVITATION = 'STUDENT_LINK_INVITATION',
  // Reserved for future PR-BILL work — architecture only, not implemented here.
  // PAYMENT_RECEIPT = 'PAYMENT_RECEIPT',
  // SUBSCRIPTION_NOTICE = 'SUBSCRIPTION_NOTICE',
}

/**
 * QA-BL-058 (Phase 2D policy) — what kind of mail a template is, which decides how suppressions apply:
 *  - 'essential_account': mail the account holder needs to use their OWN account (verify the address, reset the
 *    password, set up an account created for them). Permitted to a reused address whose previous account was deleted,
 *    while a live account holds it.
 *  - 'transactional_service': service mail triggered by someone else's action (an organization inviting the person,
 *    an employer inviting a candidate). A deletion suppression keeps applying to it.
 *  - 'marketing': none exist today; reserved so a future template must declare itself and is never treated as
 *    essential. Marketing mail would additionally require explicit marketing consent, which does not exist yet.
 * Bounce/complaint suppressions apply to every category.
 */
export type EmailCategory = 'essential_account' | 'transactional_service' | 'marketing';

/** Every template must declare its category (enforced by the Record type). */
export const EMAIL_TEMPLATE_CATEGORY: Readonly<Record<EmailTemplateCode, EmailCategory>> = {
  [EmailTemplateCode.EMAIL_VERIFICATION]: 'essential_account',
  [EmailTemplateCode.PASSWORD_RESET]: 'essential_account',
  [EmailTemplateCode.ACCOUNT_SETUP]: 'essential_account',
  [EmailTemplateCode.ORGANIZATION_INVITATION]: 'transactional_service',
  [EmailTemplateCode.EMPLOYER_INTERVIEW_INVITATION]: 'transactional_service',
  // Triggered by the institute, not by the account holder: a deletion suppression keeps applying (QA-BL-058).
  [EmailTemplateCode.STUDENT_LINK_INVITATION]: 'transactional_service',
};

/** The explicit allow-list of templates a deletion suppression does not block while a live account owns the address. */
export const ESSENTIAL_ACCOUNT_EMAIL_TEMPLATES: ReadonlySet<EmailTemplateCode> = new Set(
  (Object.keys(EMAIL_TEMPLATE_CATEGORY) as EmailTemplateCode[]).filter((code) => EMAIL_TEMPLATE_CATEGORY[code] === 'essential_account')
);

/**
 * QA-BL-440 (QA-6C2 approved policy): the set-up links of an account an organization provisioned for an address and
 * that is still awaiting activation (`pendingPasswordActivation`). Delivered to a reused address despite a deletion
 * suppression (bounce/complaint suppressions still block them), because without them the new holder can never set up
 * and verify the account. ORGANIZATION_INVITATION is otherwise service mail and stays suppressed for any other account.
 */
export const PROVISIONED_ACTIVATION_EMAIL_TEMPLATES: ReadonlySet<EmailTemplateCode> = new Set([
  EmailTemplateCode.ACCOUNT_SETUP,
  EmailTemplateCode.PASSWORD_RESET,
  EmailTemplateCode.ORGANIZATION_INVITATION,
]);

/** Category of a template code; an unknown code is never treated as essential (fail closed). */
export function getEmailTemplateCategory(templateCode: string): EmailCategory | undefined {
  return (EMAIL_TEMPLATE_CATEGORY as Record<string, EmailCategory>)[templateCode];
}

export type EmailDeliveryStatus =
  | 'queued'
  | 'sending'
  | 'sent'
  | 'delivered'
  | 'failed'
  | 'bounced'
  | 'complained'
  | 'suppressed'
  | 'cancelled';

/** A transient failure is retried; a permanent one is not. */
export type EmailFailureClass = 'transient' | 'permanent';

export const EMAIL_MAX_ATTEMPTS = 5;

/**
 * QA-BL-070 — how long a 'sending' claim on an EmailDelivery stays valid. One send is a single provider HTTP call, so
 * a row still 'sending' after this long belongs to a worker that crashed or was killed mid-send and is reclaimed.
 */
export const EMAIL_SEND_LEASE_MS = 10 * 60_000;

/** Delay in ms BEFORE attempt N (1-indexed) — attempt 1 is immediate (no prior delay). */
export const EMAIL_RETRY_DELAYS_MS = [
  0, // attempt 1 (immediate)
  60 * 1000, // attempt 2 — ~1 minute
  5 * 60 * 1000, // attempt 3 — ~5 minutes
  30 * 60 * 1000, // attempt 4 — ~30 minutes
  2 * 60 * 60 * 1000, // attempt 5 — ~2 hours
];

export function getRetryDelayMs(nextAttemptNumber: number): number {
  const index = Math.min(Math.max(nextAttemptNumber - 1, 0), EMAIL_RETRY_DELAYS_MS.length - 1);
  return EMAIL_RETRY_DELAYS_MS[index];
}

export enum EmailSuppressionReason {
  HARD_BOUNCE = 'hard_bounce',
  COMPLAINT = 'complaint',
  MANUAL = 'manual',
}
