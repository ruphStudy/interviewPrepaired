import mongoose, { Schema, Document, Types } from 'mongoose';

/**
 * ONE B2C checkout attempt/order (PR-BILL-1/2). This is the local source of
 * truth for "what was this payment supposed to be for and how much" —
 * created BEFORE any provider call, so the amount/currency/purchase
 * identity are always server-decided and never trusted from the client.
 * `status` only ever advances via BillingCheckoutService (order creation),
 * BillingSettlementService (verified settlement — the ONLY path that grants
 * entitlement), or provider webhook processing (failure/refund markers).
 * Never stores a provider secret or raw webhook payload.
 */
export type PaymentPurchaseType = 'subscription' | 'credit_pack' | 'organization_credit_pack' | 'organization_subscription';
export type PaymentProviderName = 'razorpay';
/** 'user' = B2C (existing, default for every pre-existing row). 'organization' = B2B (PR-B2B-BILL) — userId still stores the ACTING/initiating member's user id, never blank. */
export type PaymentBuyerType = 'user' | 'organization';
export type PaymentOrderStatus =
  | 'created'
  | 'provider_created'
  | 'payment_pending'
  | 'paid'
  | 'failed'
  | 'cancelled'
  | 'expired'
  | 'refunded'
  | 'partially_refunded';

/**
 * Whether the entitlement (subscription or credits) a PAID order pays for has
 * actually been granted (QA-BL-048 audit). Tracked separately from `status`:
 * the payment can be captured (status 'paid') while the grant is still
 * running, failed, or interrupted by a crash, and those orders must be
 * retried instead of staying paid with nothing granted. Absent on orders
 * settled before this field existed (treated as fulfilled).
 */
export type PaymentFulfillmentStatus = 'in_progress' | 'fulfilled' | 'failed';

/** Per-order refund lock (QA-BL-054): held from before the provider refund call until the local totals are written. */
export interface IPaymentRefundLock {
  token: string;
  adminUserId?: string;
  acquiredAt: Date;
}

/**
 * QA-BL-119: a refund the provider accepted but has not completed is 'pending'
 * — it reserves its amount (no second refund can exceed the payment) but does
 * not change the order status or remove credits until the provider confirms it
 * ('processed'). Entries written before this field existed were final.
 */
export type PaymentRefundStatus = 'pending' | 'processed' | 'failed';

export interface IPaymentRefundRecord {
  refundId: string;
  amountPaise: number;
  status?: PaymentRefundStatus;
  processedAt?: Date;
  reason?: string;
  byAdminUserId?: string;
  source: 'admin' | 'webhook';
  at: Date;
}

export interface IPaymentOrder extends Document {
  userId: Types.ObjectId;
  /** Defaults to 'user' for every existing/legacy row — see PaymentBuyerType. */
  buyerType: PaymentBuyerType;
  /** Set only when buyerType === 'organization'. */
  organizationId?: Types.ObjectId;
  purchaseType: PaymentPurchaseType;
  planId?: Types.ObjectId;
  planCode?: string;
  creditPackId?: Types.ObjectId;
  creditPackCode?: string;
  amountPaise: number;
  currency: string;
  provider: PaymentProviderName;
  providerOrderId?: string;
  providerPaymentId?: string;
  status: PaymentOrderStatus;
  idempotencyKey: string;
  receiptReference: string;
  failureCode?: string;
  failureMessage?: string;
  paidAt?: Date;
  cancelledAt?: Date;
  expiredAt?: Date;
  refundedAt?: Date;
  refundedAmountPaise?: number;
  fulfillmentStatus?: PaymentFulfillmentStatus;
  fulfillmentAttempts?: number;
  fulfillmentClaimedAt?: Date;
  fulfilledAt?: Date;
  fulfillmentError?: string;
  refundLock?: IPaymentRefundLock;
  refunds?: IPaymentRefundRecord[];
  /** QA-BL-060: held by the one request that is creating this order's provider order. */
  providerOrderClaim?: { token: string; at: Date };
  /** Provider orders this order used before a retry reset; a late capture on one of them still settles this order. */
  previousProviderOrderIds?: string[];
  /** Bounded, internal-only context — never provider credentials/secrets/raw webhook payloads. */
  metadata?: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

export const PERSONAL_IDEMPOTENCY_INDEX_NAME = 'userId_1_idempotencyKey_1_personal';

const paymentOrderSchema = new Schema<IPaymentOrder>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    buyerType: {
      type: String,
      enum: ['user', 'organization'],
      required: true,
      default: 'user',
    },
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: 'Organization',
    },
    purchaseType: {
      type: String,
      enum: ['subscription', 'credit_pack', 'organization_credit_pack', 'organization_subscription'],
      required: true,
    },
    planId: {
      type: Schema.Types.ObjectId,
      ref: 'SubscriptionPlan',
    },
    planCode: {
      type: String,
      trim: true,
      uppercase: true,
    },
    creditPackId: {
      type: Schema.Types.ObjectId,
      ref: 'CreditPack',
    },
    creditPackCode: {
      type: String,
      trim: true,
      uppercase: true,
    },
    amountPaise: {
      type: Number,
      required: true,
      min: 1,
      validate: { validator: Number.isInteger, message: '{PATH} must be an integer' },
    },
    currency: {
      type: String,
      required: true,
      default: 'INR',
      uppercase: true,
    },
    provider: {
      type: String,
      enum: ['razorpay'],
      required: true,
      default: 'razorpay',
    },
    providerOrderId: {
      type: String,
      trim: true,
    },
    providerPaymentId: {
      type: String,
      trim: true,
    },
    status: {
      type: String,
      enum: ['created', 'provider_created', 'payment_pending', 'paid', 'failed', 'cancelled', 'expired', 'refunded', 'partially_refunded'],
      required: true,
      default: 'created',
    },
    idempotencyKey: {
      type: String,
      required: true,
      trim: true,
      maxlength: [200, 'idempotencyKey cannot exceed 200 characters'],
    },
    receiptReference: {
      type: String,
      required: true,
      trim: true,
    },
    failureCode: {
      type: String,
      trim: true,
      maxlength: [100, 'failureCode cannot exceed 100 characters'],
    },
    failureMessage: {
      type: String,
      trim: true,
      maxlength: [500, 'failureMessage cannot exceed 500 characters'],
    },
    paidAt: { type: Date },
    cancelledAt: { type: Date },
    expiredAt: { type: Date },
    refundedAt: { type: Date },
    refundedAmountPaise: { type: Number, min: 0 },
    fulfillmentStatus: { type: String, enum: ['in_progress', 'fulfilled', 'failed'] },
    fulfillmentAttempts: { type: Number, min: 0 },
    fulfillmentClaimedAt: { type: Date },
    fulfilledAt: { type: Date },
    fulfillmentError: { type: String, trim: true, maxlength: [500, 'fulfillmentError cannot exceed 500 characters'] },
    refundLock: {
      type: new Schema({ token: { type: String, required: true }, adminUserId: { type: String }, acquiredAt: { type: Date, required: true } }, { _id: false }),
    },
    providerOrderClaim: {
      type: new Schema({ token: { type: String, required: true }, at: { type: Date, required: true } }, { _id: false }),
    },
    previousProviderOrderIds: { type: [String], default: undefined },
    refunds: {
      type: [
        new Schema(
          {
            refundId: { type: String, required: true },
            amountPaise: { type: Number, required: true, min: 0 },
            reason: { type: String, maxlength: 300 },
            byAdminUserId: { type: String },
            source: { type: String, enum: ['admin', 'webhook'], required: true },
            status: { type: String, enum: ['pending', 'processed', 'failed'] },
            processedAt: { type: Date },
            at: { type: Date, required: true },
          },
          { _id: false }
        ),
      ],
      default: undefined,
    },
    metadata: {
      type: Schema.Types.Mixed,
    },
  },
  {
    timestamps: true,
    collection: 'paymentorders',
  }
);

// QA-BL-121: a personal checkout key is unique among the buyer's PERSONAL
// orders only; organization orders are keyed by organization (index below),
// so the same person using one key for a personal and an organization
// checkout is two different operations. Replaces the legacy unscoped
// `userId_1_idempotencyKey_1` — see migrations/paymentOrderIdempotencyScope.ts.
paymentOrderSchema.index(
  { userId: 1, idempotencyKey: 1 },
  { unique: true, name: PERSONAL_IDEMPOTENCY_INDEX_NAME, partialFilterExpression: { buyerType: 'user' } }
);
// `sparse: true` on a COMPOUND index only skips a document when ALL of the
// index's fields are missing — since `provider` is `required` (always
// present), these two indexes were effectively NON-sparse in practice: every
// order created before a provider order/payment id is assigned (i.e. every
// single checkout attempt, and always when the payment provider is
// unconfigured) indexes as `providerOrderId: null`/`providerPaymentId:
// null`, so the second such order from ANY user collided with the first and
// crashed checkout with a raw E11000 500. A partial index (matching the
// `organizationId` index below) only indexes documents where the field
// genuinely exists, which is what was actually intended here.
paymentOrderSchema.index(
  { provider: 1, providerOrderId: 1 },
  { unique: true, partialFilterExpression: { providerOrderId: { $exists: true } } }
);
paymentOrderSchema.index(
  { provider: 1, providerPaymentId: 1 },
  { unique: true, partialFilterExpression: { providerPaymentId: { $exists: true } } }
);
paymentOrderSchema.index({ userId: 1, createdAt: -1 });
paymentOrderSchema.index({ status: 1 });
paymentOrderSchema.index({ provider: 1, previousProviderOrderIds: 1 }, { partialFilterExpression: { previousProviderOrderIds: { $exists: true } } });
// Recovery sweep for paid orders whose entitlement grant failed or was interrupted.
paymentOrderSchema.index({ fulfillmentStatus: 1, fulfillmentClaimedAt: 1 }, { partialFilterExpression: { fulfillmentStatus: { $in: ['in_progress', 'failed'] } } });
// Organization purchases are idempotency-scoped by organizationId, not
// userId — two different admins of the same org using the same key must
// collide with each other. This is additive/partial: it never touches the
// existing {userId, idempotencyKey} unique index above, and only applies to
// rows that actually have an organizationId (organization purchases).
paymentOrderSchema.index(
  { organizationId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { organizationId: { $exists: true } } }
);
paymentOrderSchema.index({ organizationId: 1, createdAt: -1 });

export const PaymentOrder = mongoose.model<IPaymentOrder>('PaymentOrder', paymentOrderSchema);
