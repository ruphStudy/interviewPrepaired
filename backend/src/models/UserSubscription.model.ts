import mongoose, { Schema, Document, Types } from 'mongoose';

// 'past_due' added for payment-retry foundation (PR-BILL-1) — existing
// stored values ('active' | 'expired' | 'cancelled' | 'trial') are
// preserved as-is, this only widens the allowed set.
export type UserSubscriptionStatus = 'active' | 'expired' | 'cancelled' | 'trial' | 'past_due';
export type UserSubscriptionSource = 'system' | 'admin' | 'payment';

export interface IUserSubscription extends Document {
  userId: Types.ObjectId;
  planId: Types.ObjectId;
  planCode: string;
  status: UserSubscriptionStatus;
  currentPeriodStart: Date;
  currentPeriodEnd?: Date;
  startedAt: Date;
  cancelledAt?: Date;
  cancelAtPeriodEnd: boolean;
  /** FREE is always false. Paid is true unless cancelAtPeriodEnd is set. True only reflects intent — actual renewal still requires a real payment (manual checkout or provider-confirmed recurring charge). */
  autoRenew: boolean;
  /** A scheduled plan change (PR-BILL-4 downgrade) — never applied immediately, only at pendingPlanEffectiveAt (the current billing boundary). */
  pendingPlanCode?: string;
  pendingPlanEffectiveAt?: Date;
  /**
   * QA-BL-117: the confirmed payment for a scheduled downgrade to a cheaper
   * PAID plan. Without it the scheduled plan is never activated (the period
   * simply expires to FREE); with it the paid plan starts at the boundary.
   */
  pendingPlanPaymentOrderId?: Types.ObjectId;
  source: UserSubscriptionSource;
  /** The payment order that activated this subscription (source 'payment'): makes a retried payment fulfillment find it instead of creating another. */
  paymentOrderId?: Types.ObjectId;
  metadata?: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

const userSubscriptionSchema = new Schema<IUserSubscription>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    planId: {
      type: Schema.Types.ObjectId,
      ref: 'SubscriptionPlan',
      required: true,
    },
    // Stable snapshot of the plan's code at assignment time — the plan
    // definition itself is only ever read via planId/SubscriptionPlan.
    planCode: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
    },
    status: {
      type: String,
      enum: ['active', 'expired', 'cancelled', 'trial', 'past_due'],
      required: true,
      default: 'active',
    },
    currentPeriodStart: {
      type: Date,
      required: true,
    },
    currentPeriodEnd: {
      type: Date,
    },
    startedAt: {
      type: Date,
      required: true,
    },
    cancelledAt: {
      type: Date,
    },
    cancelAtPeriodEnd: {
      type: Boolean,
      default: false,
    },
    autoRenew: {
      type: Boolean,
      default: false,
    },
    pendingPlanCode: {
      type: String,
      trim: true,
      uppercase: true,
    },
    pendingPlanEffectiveAt: {
      type: Date,
    },
    pendingPlanPaymentOrderId: {
      type: Schema.Types.ObjectId,
      ref: 'PaymentOrder',
    },
    source: {
      type: String,
      enum: ['system', 'admin', 'payment'],
      required: true,
    },
    paymentOrderId: {
      type: Schema.Types.ObjectId,
      ref: 'PaymentOrder',
    },
    metadata: {
      type: Schema.Types.Mixed,
    },
  },
  {
    timestamps: true,
    collection: 'usersubscriptions',
  }
);

/** Statuses that make a subscription the user's CURRENT one; at most one per user. */
export const CURRENT_SUBSCRIPTION_STATUSES: UserSubscriptionStatus[] = ['active', 'trial', 'past_due'];
export const CURRENT_SUBSCRIPTION_INDEX_NAME = 'userId_current_subscription_unique';

// At most one current (active/trial/past_due) subscription per user, enforced
// by the database (QA-BL-056): two simultaneous plan changes can no longer
// both create one. Existing databases must be checked for duplicates before
// this index can build — see migrations/userSubscriptionCurrentIndex.ts.
userSubscriptionSchema.index(
  { userId: 1 },
  {
    unique: true,
    name: CURRENT_SUBSCRIPTION_INDEX_NAME,
    partialFilterExpression: { status: { $in: CURRENT_SUBSCRIPTION_STATUSES } },
  }
);
// One subscription per activating payment order.
userSubscriptionSchema.index({ paymentOrderId: 1 }, { unique: true, partialFilterExpression: { paymentOrderId: { $exists: true } } });
userSubscriptionSchema.index({ userId: 1, createdAt: -1 });
userSubscriptionSchema.index({ userId: 1, status: 1 });
userSubscriptionSchema.index({ planCode: 1 });
userSubscriptionSchema.index({ status: 1, currentPeriodEnd: 1 });

export const UserSubscription = mongoose.model<IUserSubscription>(
  'UserSubscription',
  userSubscriptionSchema
);
