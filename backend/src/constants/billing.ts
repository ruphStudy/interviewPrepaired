/** Stable B2C interview-credit pack codes — referenced by CreditPack documents and PaymentOrder rows. Never rename once shipped. */
export enum CreditPackCode {
  SINGLE = 'SINGLE',
  SMALL = 'SMALL',
  MEDIUM = 'MEDIUM',
  LARGE = 'LARGE',
}

export interface DefaultCreditPackDefinition {
  code: CreditPackCode;
  name: string;
  description: string;
  credits: number;
  priceInrPaise: number;
  sortOrder: number;
}

/**
 * Starter B2C top-up catalog. Priced at a modest per-credit premium over the
 * cheapest subscription's per-credit cost (a la carte convenience, no
 * monthly commitment) — centralized here so pricing never needs to be
 * duplicated in frontend code. Amounts are integer paise.
 */
export const DEFAULT_CREDIT_PACKS: DefaultCreditPackDefinition[] = [
  {
    code: CreditPackCode.SINGLE,
    name: 'Single Credit',
    description: '1 interview credit — top up as you go.',
    credits: 1,
    priceInrPaise: 9900,
    sortOrder: 0,
  },
  {
    code: CreditPackCode.SMALL,
    name: 'Starter Pack',
    description: '5 interview credits.',
    credits: 5,
    priceInrPaise: 39900,
    sortOrder: 1,
  },
  {
    code: CreditPackCode.MEDIUM,
    name: 'Value Pack',
    description: '10 interview credits.',
    credits: 10,
    priceInrPaise: 69900,
    sortOrder: 2,
  },
  {
    code: CreditPackCode.LARGE,
    name: 'Pro Pack',
    description: '25 interview credits.',
    credits: 25,
    priceInrPaise: 149900,
    sortOrder: 3,
  },
];

/** Stable machine-readable billing error codes surfaced via ApiError's optional `code`. */
export enum BillingErrorCode {
  PAYMENT_PROVIDER_UNAVAILABLE = 'PAYMENT_PROVIDER_UNAVAILABLE',
  PAYMENT_PROVIDER_ERROR = 'PAYMENT_PROVIDER_ERROR',
  INVALID_PLAN = 'INVALID_PLAN',
  INVALID_CREDIT_PACK = 'INVALID_CREDIT_PACK',
  IDEMPOTENCY_KEY_CONFLICT = 'IDEMPOTENCY_KEY_CONFLICT',
  PAYMENT_ORDER_NOT_FOUND = 'PAYMENT_ORDER_NOT_FOUND',
  PAYMENT_ORDER_MISMATCH = 'PAYMENT_ORDER_MISMATCH',
  PAYMENT_SIGNATURE_INVALID = 'PAYMENT_SIGNATURE_INVALID',
  PAYMENT_VERIFICATION_FAILED = 'PAYMENT_VERIFICATION_FAILED',
  PAYMENT_ALREADY_SETTLED = 'PAYMENT_ALREADY_SETTLED',
  PAYMENT_FAILED = 'PAYMENT_FAILED',
  PAYMENT_PENDING_CAPTURE = 'PAYMENT_PENDING_CAPTURE',
  SUBSCRIPTION_ALREADY_ACTIVE = 'SUBSCRIPTION_ALREADY_ACTIVE',
  REFUND_NOT_ALLOWED = 'REFUND_NOT_ALLOWED',
  /** QA-BL-054: another refund for the same order is in progress (or was interrupted and needs reconciliation). */
  REFUND_IN_PROGRESS = 'REFUND_IN_PROGRESS',
  REFUND_FAILED = 'REFUND_FAILED',
  /** QA-BL-048 audit: payment captured and recorded, but the entitlement grant has not completed yet; retrying is safe. */
  PAYMENT_FULFILLMENT_PENDING = 'PAYMENT_FULFILLMENT_PENDING',
  /** QA-BL-060: another request is creating the provider order for the same checkout; retry returns it. */
  CHECKOUT_IN_PROGRESS = 'CHECKOUT_IN_PROGRESS',
  /** QA-BL-056: a concurrent plan change already replaced the current subscription. */
  SUBSCRIPTION_CHANGE_CONFLICT = 'SUBSCRIPTION_CHANGE_CONFLICT',

  // Organization (B2B) billing — PR-B2B-BILL.
  ORGANIZATION_BILLING_NOT_ALLOWED = 'ORGANIZATION_BILLING_NOT_ALLOWED',
  ORGANIZATION_PAYMENT_ORDER_NOT_FOUND = 'ORGANIZATION_PAYMENT_ORDER_NOT_FOUND',
  ORGANIZATION_PLAN_INVALID = 'ORGANIZATION_PLAN_INVALID',
  ORGANIZATION_CREDIT_PLAN_INVALID = 'ORGANIZATION_CREDIT_PLAN_INVALID',
  ORGANIZATION_SUBSCRIPTION_ALREADY_ACTIVE = 'ORGANIZATION_SUBSCRIPTION_ALREADY_ACTIVE',
  ORGANIZATION_PAYMENT_REQUIRED = 'ORGANIZATION_PAYMENT_REQUIRED',
  ORGANIZATION_BILLING_PERMISSION_DENIED = 'ORGANIZATION_BILLING_PERMISSION_DENIED',
  ORGANIZATION_ARCHIVED = 'ORGANIZATION_ARCHIVED',
  CONTRACT_ALREADY_ACTIVE = 'CONTRACT_ALREADY_ACTIVE',
  CONTRACT_ACTIVATION_INCOMPLETE = 'CONTRACT_ACTIVATION_INCOMPLETE',
  CREDIT_REVIEW_NOT_OPEN = 'CREDIT_REVIEW_NOT_OPEN',
  CREDIT_REVIEW_INVALID = 'CREDIT_REVIEW_INVALID',
  CREDIT_REVIEW_INSUFFICIENT_BALANCE = 'CREDIT_REVIEW_INSUFFICIENT_BALANCE',
  /** QA-BL-133: an interrupted decision already removed credits for this review; the new decision must match it. */
  CREDIT_REVIEW_LEDGER_CONFLICT = 'CREDIT_REVIEW_LEDGER_CONFLICT',
}

/** How long an entitlement grant may stay 'in_progress' before it is considered interrupted and re-claimable. */
export const FULFILLMENT_LEASE_MS = 2 * 60 * 1000;
/** How long a refund lock is honoured before an interrupted refund may be retried (after reconciliation). */
export const REFUND_LOCK_TTL_MS = 10 * 60 * 1000;
/**
 * QA-BL-120: a credit-operation claim still PENDING after this long belongs to
 * an interrupted process and is recovered by the next caller with the same key.
 * Far longer than any real ledger write, so a live operation is never taken over.
 */
export const CREDIT_CLAIM_STALE_MS = 2 * 60 * 1000;

/** A refund credit review claimed by an admin request that never finished can be re-claimed after this long. */
export const CREDIT_REVIEW_CLAIM_STALE_MS = 5 * 60 * 1000;

/** QA-BL-134: a two-step financial audit row still 'pending' after this long is listed by the reconciliation report. */
export const FINANCIAL_AUDIT_PENDING_STALE_MS = 5 * 60 * 1000;

/** Refund credit review states that still need a Super Admin decision (QA-BL-072). */
export const OPEN_CREDIT_REVIEW_STATUSES = ['manual_review_required', 'removal_failed'] as const;
