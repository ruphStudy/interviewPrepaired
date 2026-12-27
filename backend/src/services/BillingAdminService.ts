import crypto from 'crypto';
import { Types } from 'mongoose';
import { PaymentOrder, IPaymentOrder, PaymentPurchaseType } from '../models/PaymentOrder.model';
import { User } from '../models/user.model';
import Organization from '../models/Organization.model';
import { OrganizationStatus } from '../constants/organization';
import { getPaymentProvider } from '../payments';
import { interviewCreditService } from './InterviewCreditService';
import { resolvePlanDisplayNames } from './planDisplayName';
import { creditPackService } from './CreditPackService';
import { organizationInterviewCreditService } from './OrganizationInterviewCreditService';
import { ApiError, INSUFFICIENT_CREDITS_CODE, OrganizationInsufficientCreditsError } from '../utils/ApiError';
import { InterviewCreditLedger } from '../models/InterviewCreditLedger.model';
import { OrganizationInterviewCreditLedger } from '../models/OrganizationInterviewCreditLedger.model';
import {
  BillingErrorCode,
  REFUND_LOCK_TTL_MS,
  CREDIT_REVIEW_CLAIM_STALE_MS,
  OPEN_CREDIT_REVIEW_STATUSES,
} from '../constants/billing';
import {
  recordFinancialAdjustment,
  completeFinancialAdjustment,
  abandonFinancialAdjustment,
  claimFinancialAdjustment,
  FinancialAdjustmentAudit,
} from '../models/FinancialAdjustmentAudit.model';
import { toProviderError } from './providerErrors';

/** Ledger-key prefix of Super Admin organization adjustments (unchanged since Phase 2D). */
const ORG_ADJUST_LEDGER_PREFIX = 'admin-org-adjust:';

/** Target of a Super Admin credit adjustment (QA-BL-318: one idempotency scope for both kinds). */
type AdjustmentTarget = { kind: 'user'; id: string } | { kind: 'organization'; id: string; organizationStatus: string };

export interface AdminSafeOrder {
  id: string;
  userId: string;
  userEmail?: string;
  purchaseType: PaymentPurchaseType;
  buyerType?: string;
  organizationId?: string;
  planCode?: string;
  creditPackCode?: string;
  /** QA-BL-238: catalog display name of planCode / creditPackCode (list endpoint), when the catalog has one. */
  planName?: string;
  creditPackName?: string;
  amountPaise: number;
  currency: string;
  provider: string;
  providerOrderId?: string;
  providerPaymentId?: string;
  status: string;
  failureCode?: string;
  failureMessage?: string;
  createdAt: Date;
  paidAt?: Date;
  refundedAt?: Date;
  refundedAmountPaise?: number;
  /** QA-BL-119: amount of refunds the provider accepted but has not completed yet. */
  pendingRefundPaise?: number;
}

/**
 * Minimal admin-safe billing visibility + admin-only refund action
 * (PR-BILL-8). Reuses the existing admin RBAC (`authorize('admin')` on
 * `/api/v1/admin`) — no new admin framework. Every mapper is an explicit
 * allow-list; no provider secret/signature/raw webhook payload is ever
 * included.
 */
class BillingAdminService {
  private toAdminSafeOrder(order: IPaymentOrder, userEmail?: string): AdminSafeOrder {
    return {
      id: (order._id as Types.ObjectId).toString(),
      userId: order.userId.toString(),
      userEmail,
      buyerType: order.buyerType,
      organizationId: order.organizationId ? order.organizationId.toString() : undefined,
      purchaseType: order.purchaseType,
      planCode: order.planCode,
      creditPackCode: order.creditPackCode,
      amountPaise: order.amountPaise,
      currency: order.currency,
      provider: order.provider,
      providerOrderId: order.providerOrderId,
      providerPaymentId: order.providerPaymentId,
      status: order.status,
      failureCode: order.failureCode,
      failureMessage: order.failureMessage,
      createdAt: order.createdAt,
      paidAt: order.paidAt,
      refundedAt: order.refundedAt,
      refundedAmountPaise: order.refundedAmountPaise,
      pendingRefundPaise: pendingRefundTotal(order) || undefined,
    };
  }

  async listOrders(options: {
    userId?: string;
    status?: string;
    page?: number;
    limit?: number;
  }): Promise<{ orders: AdminSafeOrder[]; page: number; limit: number; total: number }> {
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
    const page = Math.max(options.page ?? 1, 1);
    const filter: Record<string, unknown> = {};
    if (options.userId) filter.userId = options.userId;
    if (options.status) filter.status = options.status;

    const [orders, total] = await Promise.all([
      PaymentOrder.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      PaymentOrder.countDocuments(filter),
    ]);

    const userIds = [...new Set(orders.map((o) => o.userId.toString()))];
    const users = userIds.length > 0 ? await User.find({ _id: { $in: userIds } }).select('_id email') : [];
    const emailByUserId = new Map(users.map((u) => [u._id.toString(), u.email]));
    // QA-BL-238: the catalog display name of each order's plan / credit pack (codes stay for support lookups).
    const names = await resolvePlanDisplayNames({ planCodes: orders.map((o) => o.planCode), creditPackCodes: orders.map((o) => o.creditPackCode) });

    return {
      orders: orders.map((o) => ({
        ...this.toAdminSafeOrder(o, emailByUserId.get(o.userId.toString())),
        planName: o.planCode ? names.planNames.get(o.planCode) : undefined,
        creditPackName: o.creditPackCode ? names.creditPackNames.get(o.creditPackCode) : undefined,
      })),
      page,
      limit,
      total,
    };
  }

  async getOrder(orderId: string): Promise<AdminSafeOrder> {
    const order = await PaymentOrder.findById(orderId);
    if (!order) {
      throw new ApiError(404, 'Payment order not found', undefined, BillingErrorCode.PAYMENT_ORDER_NOT_FOUND);
    }
    const user = await User.findById(order.userId).select('email');
    return this.toAdminSafeOrder(order, user?.email);
  }

  /**
   * Read-only reconciliation against the provider's own record — NEVER
   * alters local entitlement/status. Surfaces a local-vs-provider
   * inconsistency for a human to act on (e.g. via a separate, explicit
   * admin action), never auto-corrects it.
   */
  async reconcileOrder(orderId: string): Promise<Record<string, unknown>> {
    const order = await PaymentOrder.findById(orderId);
    if (!order) {
      throw new ApiError(404, 'Payment order not found', undefined, BillingErrorCode.PAYMENT_ORDER_NOT_FOUND);
    }
    const provider = getPaymentProvider();
    if (!provider) {
      throw new ApiError(503, 'Payment provider is not configured', undefined, BillingErrorCode.PAYMENT_PROVIDER_UNAVAILABLE);
    }

    const [providerOrder, providerPayment] = await Promise.all([
      order.providerOrderId ? provider.fetchOrder(order.providerOrderId).catch(() => null) : Promise.resolve(null),
      order.providerPaymentId ? provider.fetchPayment(order.providerPaymentId).catch(() => null) : Promise.resolve(null),
    ]);

    const providerPaid = providerPayment?.status === 'captured' || providerOrder?.status === 'paid';
    const locallyPaid = order.status === 'paid' || order.status === 'refunded' || order.status === 'partially_refunded';

    // An interrupted refund (lock older than REFUND_LOCK_TTL_MS) is released
    // here, after the operator has looked at the provider state: the
    // refund.processed webhook records any refund the provider did make.
    let refundLockReleased = false;
    if (order.refundLock && Date.now() - new Date(order.refundLock.acquiredAt).getTime() > REFUND_LOCK_TTL_MS) {
      const released = await PaymentOrder.updateOne(
        { _id: order._id, 'refundLock.token': order.refundLock.token },
        { $unset: { refundLock: 1 } }
      );
      refundLockReleased = released.modifiedCount === 1;
    }

    return {
      refundLockReleased,
      fulfillmentStatus: order.fulfillmentStatus,
      local: { status: order.status, amountPaise: order.amountPaise, providerOrderId: order.providerOrderId, providerPaymentId: order.providerPaymentId },
      provider: {
        orderStatus: providerOrder?.status,
        paymentStatus: providerPayment?.status,
        amountPaise: providerPayment?.amountPaise ?? providerOrder?.amountPaise,
      },
      consistent: providerPaid === locallyPaid,
    };
  }

  /**
   * Admin/server-only refund action. The provider refund must succeed
   * before anything local is marked final. A refund the provider reports as
   * still pending (QA-BL-119) is recorded as pending: it reserves its amount
   * but the order status and credits change only when the provider confirms it
   * (refund.processed). A refund the provider rejects changes nothing.
   * Credit reconciliation for a confirmed refund is in reconcileRefundCredits.
   */
  async refundOrder(
    orderId: string,
    adminUserId: string,
    input: { amountPaise?: number; reason: string }
  ): Promise<AdminSafeOrder> {
    const order = await PaymentOrder.findById(orderId);
    if (!order) {
      throw new ApiError(404, 'Payment order not found', undefined, BillingErrorCode.PAYMENT_ORDER_NOT_FOUND);
    }
    if (order.status !== 'paid' && order.status !== 'partially_refunded') {
      throw new ApiError(400, 'Only a paid order can be refunded', undefined, BillingErrorCode.REFUND_NOT_ALLOWED);
    }
    if (!order.providerPaymentId) {
      throw new ApiError(400, 'This order has no provider payment to refund', undefined, BillingErrorCode.REFUND_NOT_ALLOWED);
    }

    const provider = getPaymentProvider();
    if (!provider) {
      throw new ApiError(503, 'Payment provider is not configured', undefined, BillingErrorCode.PAYMENT_PROVIDER_UNAVAILABLE);
    }

    // Per-order refund lock (QA-BL-054), taken BEFORE the provider call: a
    // second refund of the same order while one is in progress is refused,
    // so the provider and local totals can never diverge through a race. A
    // lock older than REFUND_LOCK_TTL_MS belongs to an interrupted refund
    // whose provider outcome is unknown: it is NOT silently retried (that
    // could refund twice) — reconcile first, then release it.
    const token = crypto.randomBytes(12).toString('hex');
    const locked = await PaymentOrder.findOneAndUpdate(
      { _id: order._id, status: { $in: ['paid', 'partially_refunded'] }, refundLock: { $exists: false } },
      { $set: { refundLock: { token, adminUserId, acquiredAt: new Date() } } },
      { new: true }
    );
    if (!locked) {
      const current = await PaymentOrder.findById(order._id).select('status refundLock');
      if (current?.refundLock) {
        const stale = Date.now() - new Date(current.refundLock.acquiredAt).getTime() > REFUND_LOCK_TTL_MS;
        throw new ApiError(
          409,
          stale
            ? 'A previous refund of this order was interrupted. Reconcile the order with the payment provider before refunding again.'
            : 'Another refund of this order is in progress',
          undefined,
          BillingErrorCode.REFUND_IN_PROGRESS
        );
      }
      throw new ApiError(400, 'Only a paid order can be refunded', undefined, BillingErrorCode.REFUND_NOT_ALLOWED);
    }

    const releaseLock = () => PaymentOrder.updateOne({ _id: locked._id, 'refundLock.token': token }, { $unset: { refundLock: 1 } });

    // Pending refunds already reserve part of the payment (QA-BL-119).
    const refundable = locked.amountPaise - (locked.refundedAmountPaise ?? 0) - pendingRefundTotal(locked);
    if (refundable <= 0 || (input.amountPaise !== undefined && input.amountPaise > refundable)) {
      await releaseLock();
      throw new ApiError(
        400,
        `The refund exceeds the refundable amount (${Math.max(refundable, 0)} paise)`,
        undefined,
        BillingErrorCode.REFUND_NOT_ALLOWED
      );
    }

    let refund: { id: string; amountPaise: number; status: string };
    try {
      // Provider refund must succeed/confirm BEFORE anything local is marked final.
      // Always send the amount: with pending refunds outstanding, "the rest of
      // the payment" at the provider is not what is refundable here.
      refund = await provider.refundPayment({
        paymentId: locked.providerPaymentId!,
        amountPaise: input.amountPaise ?? (pendingRefundTotal(locked) > 0 ? refundable : undefined),
      });
    } catch (error) {
      await releaseLock();
      throw toProviderError(error, 'refundPayment');
    }

    const reason = input.reason.slice(0, 300);
    const lastRefund = { refundId: refund.id, amountPaise: refund.amountPaise, reason, byAdminUserId: adminUserId, status: normalizeRefundStatus(refund.status) };
    const record = { refundId: refund.id, amountPaise: refund.amountPaise, reason, byAdminUserId: adminUserId, source: 'admin' as const };

    try {
      if (lastRefund.status === 'failed') {
        await this.markRefundFailed(String(locked._id), record);
        await PaymentOrder.updateOne({ _id: locked._id }, { $set: { 'metadata.lastRefund': lastRefund } });
        throw new ApiError(502, 'The payment provider rejected the refund; nothing was refunded', undefined, BillingErrorCode.REFUND_FAILED);
      }
      if (lastRefund.status === 'pending') {
        await this.recordPendingRefund(String(locked._id), record);
      } else {
        await this.finalizeRefund(String(locked._id), record, { adminUserId });
      }
      await PaymentOrder.updateOne({ _id: locked._id }, { $set: { 'metadata.lastRefund': lastRefund } });
    } finally {
      await releaseLock();
    }

    const final = await PaymentOrder.findById(locked._id);
    if (!final) {
      throw new ApiError(404, 'Payment order not found', undefined, BillingErrorCode.PAYMENT_ORDER_NOT_FOUND);
    }
    const user = await User.findById(final.userId).select('email');
    return this.toAdminSafeOrder(final, user?.email);
  }

  /**
   * Records a refund the provider accepted but has not completed. It reserves
   * its amount; the order status and credits are untouched. Recorded once per
   * refund id; a refund already processed or failed is never moved back.
   */
  async recordPendingRefund(
    orderId: string,
    record: { refundId: string; amountPaise: number; reason?: string; byAdminUserId?: string; source: 'admin' | 'webhook' }
  ): Promise<IPaymentOrder | null> {
    return PaymentOrder.findOneAndUpdate(
      { _id: orderId, status: { $in: ['paid', 'partially_refunded', 'refunded'] }, 'refunds.refundId': { $ne: record.refundId } },
      { $push: { refunds: { ...record, status: 'pending', at: new Date() } } },
      { new: true }
    );
  }

  /**
   * A refund the provider reports as failed: a pending entry becomes failed
   * (releasing its reserved amount); an unknown refund is recorded as failed for
   * audit. A refund already processed is never reverted. No total, status or
   * credit changes.
   */
  async markRefundFailed(
    orderId: string,
    record: { refundId: string; amountPaise: number; reason?: string; byAdminUserId?: string; source: 'admin' | 'webhook' }
  ): Promise<void> {
    const moved = await PaymentOrder.updateOne(
      { _id: orderId, refunds: { $elemMatch: { refundId: record.refundId, status: 'pending' } } },
      { $set: { 'refunds.$.status': 'failed', 'refunds.$.processedAt': new Date() } }
    );
    if (moved.modifiedCount === 1) return;
    await PaymentOrder.updateOne(
      { _id: orderId, 'refunds.refundId': { $ne: record.refundId } },
      { $push: { refunds: { ...record, status: 'failed', at: new Date(), processedAt: new Date() } } }
    );
  }

  /**
   * A refund the provider confirmed (admin refund answered 'processed', or the
   * refund.processed webhook): records it as processed, recomputes the refunded
   * total, then reconciles the purchased credits (QA-BL-072). Safe to repeat
   * for the same refund (duplicate or out-of-order events).
   */
  async finalizeRefund(
    orderId: string,
    record: { refundId: string; amountPaise: number; reason?: string; byAdminUserId?: string; source: 'admin' | 'webhook' },
    options: { adminUserId?: string; cumulativeRefundedPaise?: number } = {}
  ): Promise<IPaymentOrder | null> {
    const updated = await this.applyRefundedTotal(orderId, options.cumulativeRefundedPaise ?? 0, record);
    if (!updated) return null;
    await this.reconcileRefundCredits(updated, options.adminUserId);
    return PaymentOrder.findById(orderId);
  }

  /**
   * Records a processed refund and recomputes the order's refunded total as the
   * sum of its processed refunds (each refund id counted once, whatever order
   * the events arrive in). The total never decreases ($max with the stored
   * total and with the provider's cumulative figure when given), the status
   * follows it, and a pending entry for the same refund id becomes processed.
   * Returns the updated order, or null when the order is not refundable.
   */
  async applyRefundedTotal(
    orderId: string,
    cumulativeRefundedPaise: number,
    record: { refundId: string; amountPaise: number; reason?: string; byAdminUserId?: string; source: 'admin' | 'webhook' }
  ): Promise<IPaymentOrder | null> {
    const now = new Date();
    const entry = { ...record, status: 'processed', at: now, processedAt: now };
    const isFinal = { $in: [{ $ifNull: ['$$r.status', 'processed'] }, ['processed']] };
    return PaymentOrder.findOneAndUpdate(
      { _id: orderId, status: { $in: ['paid', 'partially_refunded', 'refunded'] } },
      [
        {
          $set: {
            _refundWasFinal: {
              $gt: [
                {
                  $size: {
                    $filter: {
                      input: { $ifNull: ['$refunds', []] },
                      as: 'r',
                      cond: { $and: [{ $eq: ['$$r.refundId', record.refundId] }, isFinal] },
                    },
                  },
                },
                0,
              ],
            },
            refunds: {
              $cond: [
                { $in: [record.refundId, { $ifNull: ['$refunds.refundId', []] }] },
                {
                  $map: {
                    input: '$refunds',
                    as: 'r',
                    in: {
                      $cond: [
                        { $and: [{ $eq: ['$$r.refundId', record.refundId] }, { $not: [isFinal] }] },
                        { $mergeObjects: ['$$r', { status: 'processed', processedAt: now }] },
                        '$$r',
                      ],
                    },
                  },
                },
                { $concatArrays: [{ $ifNull: ['$refunds', []] }, [entry]] },
              ],
            },
          },
        },
        {
          $set: {
            refundedAmountPaise: {
              $max: [
                { $ifNull: ['$refundedAmountPaise', 0] },
                cumulativeRefundedPaise,
                { $sum: { $map: { input: { $filter: { input: '$refunds', as: 'r', cond: isFinal } }, as: 'r', in: '$$r.amountPaise' } } },
              ],
            },
          },
        },
        {
          $set: {
            status: { $cond: [{ $gte: ['$refundedAmountPaise', '$amountPaise'] }, 'refunded', 'partially_refunded'] },
            refundedAt: { $cond: ['$_refundWasFinal', { $ifNull: ['$refundedAt', now] }, now] },
          },
        },
        { $unset: '_refundWasFinal' },
      ],
      // Mongoose 9 refuses update pipelines unless explicitly allowed per query.
      { new: true, updatePipeline: true }
    );
  }

  /**
   * QA-BL-072: reconciles a confirmed refund with the credits the order bought.
   * Idempotent — every path (admin refund, refund.processed webhook, duplicate
   * events) may call it:
   *  - full refund of a credit pack whose credits were granted: removes exactly
   *    the granted credits once (fixed idempotency key per order); if the
   *    balance no longer covers them (already consumed) nothing is removed and
   *    the order is flagged manual_review_required with the shortfall — never a
   *    negative balance, never other credits;
   *  - full refund of an order whose credits were never granted: nothing to remove;
   *  - partial refund: no automatic removal (no approved proportional policy) —
   *    flagged manual_review_required (reason partial_refund);
   *  - subscription refunds: unchanged (no automatic subscription rollback).
   * A transient failure is flagged removal_failed and rethrown so the event is
   * retried.
   * QA-BL-133: once a Super Admin decision exists (a review entry, credits
   * removed, or a review removal in the ledger) automation never removes
   * credits again — the order stays in, or returns to, manual review; an
   * automatic removal already in the ledger is recorded, never repeated.
   */
  async reconcileRefundCredits(order: IPaymentOrder, adminUserId?: string): Promise<void> {
    const orderId = (order._id as Types.ObjectId).toString();
    const isUserPack = order.purchaseType === 'credit_pack';
    const isOrgPack = order.buyerType === 'organization' && order.purchaseType === 'organization_credit_pack' && !!order.organizationId;
    if (!isUserPack && !isOrgPack) return;

    const meta = (order.metadata || {}) as Record<string, unknown>;
    // A Super Admin is deciding this order's credits: the resolution re-checks the refunded total when it finishes.
    if (meta.creditRefundStatus === 'review_in_progress') return;
    if (meta.creditRefundStatus === 'manually_resolved') {
      // Reopen only when money was refunded after the decision; duplicate events change nothing.
      const reviewed = Number(meta.creditRefundReviewedRefundedPaise ?? 0);
      if ((order.refundedAmountPaise ?? 0) > reviewed) await this.reopenCreditReview(order._id as Types.ObjectId, reviewed);
      return;
    }
    if (meta.creditRefundStatus === 'removed' || meta.creditRefundStatus === 'not_granted') return;
    // QA-BL-133: an open review (credits consumed, reopened after a decision, …) is a Super Admin's to decide;
    // only a review opened for a partial refund may still turn into the automatic full-refund removal.
    if (meta.creditRefundStatus === 'manual_review_required' && meta.creditRefundReason !== 'partial_refund') return;

    const flag = (fields: Record<string, unknown>) =>
      PaymentOrder.updateOne(
        { _id: order._id },
        { $set: Object.fromEntries(Object.entries(fields).map(([k, v]) => [`metadata.${k}`, v])) }
      );

    // QA-BL-133: once a Super Admin has decided anything about this order's credits, automation never removes
    // credits again — it leaves (or puts) the order in manual review. Idempotent for duplicate events.
    const hasManualDecision =
      (Array.isArray(meta.creditRefundReviews) && meta.creditRefundReviews.length > 0) || Number(meta.creditsRemoved ?? 0) > 0;
    const ledgerRemoved = await this.ledgerRemovedCredits(order);
    if (hasManualDecision || ledgerRemoved.review > 0) {
      await PaymentOrder.updateOne(
        { _id: order._id, 'metadata.creditRefundStatus': { $nin: ['review_in_progress', 'manually_resolved', 'removed'] } },
        { $set: { 'metadata.creditRefundStatus': 'manual_review_required', 'metadata.creditRefundReason': 'refund_after_manual_review' } }
      );
      return;
    }
    if (ledgerRemoved.automatic > 0) {
      // The automatic removal reached the ledger but the order update did not (removal_failed): record it, never remove again.
      await PaymentOrder.updateOne(
        { _id: order._id, 'metadata.creditRefundStatus': { $nin: ['review_in_progress', 'manually_resolved'] } },
        { $set: { 'metadata.creditRefundStatus': 'removed', 'metadata.creditsRemoved': ledgerRemoved.automatic }, $unset: { 'metadata.creditRefundReason': 1, 'metadata.creditShortfall': 1 } }
      );
      return;
    }

    if (order.status !== 'refunded') {
      await flag({ creditRefundStatus: 'manual_review_required', creditRefundReason: 'partial_refund' });
      return;
    }

    const granted = await this.grantedCredits(order);
    if (granted === 0) {
      await flag({ creditRefundStatus: 'not_granted', creditRefundReason: 'credits_never_granted' });
      return;
    }

    try {
      if (isUserPack) {
        await interviewCreditService.adjustCredits({
          userId: order.userId.toString(),
          amount: -granted,
          reason: `Refund for credit pack purchase (order ${orderId})`,
          adminUserId,
          idempotencyKey: `refund-credit-removal:${orderId}`,
        });
      } else {
        await organizationInterviewCreditService.adjustCredits({
          organizationId: order.organizationId!.toString(),
          amount: -granted,
          reason: `Refund for organization credit purchase (order ${orderId})`,
          adminUserId,
          idempotencyKey: `org-refund-credit-removal:${orderId}`,
        });
      }
      await PaymentOrder.updateOne(
        { _id: order._id },
        { $set: { 'metadata.creditRefundStatus': 'removed', 'metadata.creditsRemoved': granted }, $unset: { 'metadata.creditRefundReason': 1, 'metadata.creditShortfall': 1 } }
      );
    } catch (error) {
      if (isInsufficientCredits(error)) {
        // Already (partly) consumed: never go negative, never take other credits.
        const balance = isUserPack
          ? await interviewCreditService.getBalance(order.userId.toString())
          : await organizationInterviewCreditService.getBalance(order.organizationId!.toString());
        await flag({ creditRefundStatus: 'manual_review_required', creditRefundReason: 'insufficient_balance', creditShortfall: Math.max(granted - balance, 0) });
        console.error('[BillingAdminService] Refunded credits already consumed — flagged for manual review', { orderId });
        return;
      }
      await flag({ creditRefundStatus: 'removal_failed', creditRefundReason: 'transient_error' });
      throw error;
    }
  }

  /**
   * Phase 2D (QA-BL-018 policy): organization credits come only from purchases,
   * approved contracts or an audited Super Admin adjustment. This is that
   * adjustment: any organization (no membership needed), a mandatory reason,
   * a mandatory idempotency key (a retried request never applies twice), never
   * below zero, and an append-only audit row.
   */
  async adjustOrganizationCredits(
    organizationId: string,
    adminUserId: string,
    input: { amount: number; reason: string; idempotencyKey: string }
  ) {
    const organization = await Organization.findById(organizationId).select('status');
    if (!organization) throw new ApiError(404, 'Organization not found');
    if (organization.status === OrganizationStatus.ARCHIVED) throw new ApiError(409, 'Organization is archived');
    // QA-BL-316 (QA-5B, approved): a SUSPENDED organization may still be corrected by a Super Admin. The status at the
    // time is recorded in the audit row; suspension still blocks every consumption and member write (QA-BL-007/138).
    return this.applyAuditedAdjustment(
      { kind: 'organization', id: organizationId, organizationStatus: organization.status },
      adminUserId,
      input
    );
  }

  /**
   * QA-BL-318 (QA-5B, approved): ONE idempotency rule for both Super Admin adjustment routes. A client key identifies
   * exactly one adjustment: one kind (user or organization), one target, one amount, one reason. Reusing it for any
   * other target (another user, another organization, or the other kind) is 409 IDEMPOTENCY_KEY_CONFLICT. The scope
   * is enforced through the FinancialAdjustmentAudit rows (no new index, no data migration): a pre-check, and a
   * re-check after this request's pending row exists, so two concurrent requests for different targets can never
   * both apply (each sees the other's row and at least one is refused).
   */
  private async adjustmentKeyUsedElsewhere(target: AdjustmentTarget, clientKey: string): Promise<boolean> {
    const targetId = new Types.ObjectId(target.id);
    const userClause: Record<string, unknown> = { action: 'user_credit_adjustment', 'metadata.ledgerIdempotencyKey': clientKey };
    const orgClause: Record<string, unknown> = {
      action: 'organization_credit_adjustment',
      'metadata.ledgerIdempotencyKey': `${ORG_ADJUST_LEDGER_PREFIX}${clientKey}`,
    };
    if (target.kind === 'user') userClause.userId = { $ne: targetId };
    else orgClause.organizationId = { $ne: targetId };
    return Boolean(await FinancialAdjustmentAudit.exists({ $or: [userClause, orgClause] }));
  }

  /**
   * Shared Super Admin adjustment (QA-BL-134 pending-first audit row, QA-BL-295 audit content) with the QA-5B rules:
   *  - QA-BL-315: a replay is recognised by the NORMALIZED payload (same target, same kind, same integer amount, same
   *    trimmed reason) and returns the original result with no new ledger or audit row; any other payload under the
   *    same key is 409 IDEMPOTENCY_KEY_CONFLICT and changes nothing;
   *  - QA-BL-318: the key scope above (one key = one target), identical for users and organizations.
   * Ledger idempotency itself is unchanged: user ledger keys stay scoped per user (QA-BL-051), organization keys per
   * organization, so a key can never return or touch another account's ledger row.
   */
  private async applyAuditedAdjustment(
    target: AdjustmentTarget,
    adminUserId: string,
    input: { amount: number; reason: string; idempotencyKey: string }
  ) {
    const isOrg = target.kind === 'organization';
    const amount = input.amount;
    const reason = String(input.reason ?? '').trim();
    const ledgerKey = isOrg ? `${ORG_ADJUST_LEDGER_PREFIX}${input.idempotencyKey}` : input.idempotencyKey;
    const action = isOrg ? ('organization_credit_adjustment' as const) : ('user_credit_adjustment' as const);
    const auditKey = `${target.id}:${ledgerKey}`;
    const keyReused = () =>
      new ApiError(
        409,
        `This idempotency key was already used for a different ${isOrg ? 'organization' : 'user'} credit adjustment`,
        undefined,
        BillingErrorCode.IDEMPOTENCY_KEY_CONFLICT
      );
    const ledgerRowExists = () =>
      isOrg
        ? OrganizationInterviewCreditLedger.exists({ organizationId: target.id, idempotencyKey: ledgerKey })
        : InterviewCreditLedger.exists({ userId: target.id, idempotencyKey: ledgerKey, type: 'ADMIN_ADJUSTMENT' });

    if (await this.adjustmentKeyUsedElsewhere(target, input.idempotencyKey)) throw keyReused();
    // A key already used by another kind of credit operation for this user is never an adjustment retry.
    if (!isOrg && (await InterviewCreditLedger.exists({ userId: target.id, idempotencyKey: ledgerKey, type: { $ne: 'ADMIN_ADJUSTMENT' } }))) {
      throw keyReused();
    }

    // Pending audit row BEFORE the ledger change: no credit change can exist without one (QA-BL-134).
    const actorUserId = new Types.ObjectId(adminUserId);
    const metadata: Record<string, unknown> = { ledgerIdempotencyKey: ledgerKey };
    if (target.kind === 'organization') metadata.organizationStatus = target.organizationStatus;
    const auditRow = {
      action,
      auditKey,
      actorUserId,
      ...(isOrg ? { organizationId: new Types.ObjectId(target.id) } : { userId: new Types.ObjectId(target.id) }),
      reason,
      metadata,
    };
    const { stored, inserted } = await claimFinancialAdjustment({ ...auditRow, requestedCreditChange: amount });
    const storedAmount = stored.requestedCreditChange ?? stored.creditChange;
    const storedReason = typeof stored.reason === 'string' ? stored.reason.trim() : undefined;
    // QA-BL-315: amount AND reason must match the stored request (rows written before reasons were stored still compare by amount).
    if (storedAmount !== amount || (storedReason !== undefined && storedReason !== reason)) throw keyReused();

    // QA-BL-318 race re-check: another target claimed the same key while this row was being written.
    if (stored.status === 'pending' && (await this.adjustmentKeyUsedElsewhere(target, input.idempotencyKey))) {
      if (!(await ledgerRowExists())) {
        if (inserted) await abandonFinancialAdjustment(action, auditKey);
        throw keyReused();
      }
    }

    let tx;
    try {
      tx = isOrg
        ? await organizationInterviewCreditService.adjustCredits({ organizationId: target.id, amount, reason, adminUserId, idempotencyKey: ledgerKey })
        : await interviewCreditService.adjustCredits({ userId: target.id, amount, reason, adminUserId, idempotencyKey: ledgerKey });
    } catch (error) {
      // No ledger row for the key: no credit moved, so the pending intent is withdrawn.
      if (!(await ledgerRowExists())) await abandonFinancialAdjustment(action, auditKey);
      throw error;
    }
    // Record what the ledger actually holds for this key, even if it differs from this request.
    await completeFinancialAdjustment({
      ...auditRow,
      actorUserId: stored.actorUserId ?? actorUserId,
      reason: stored.reason ?? reason,
      creditChange: tx.amount,
      balanceAfter: tx.balanceAfter,
    });
    if (tx.amount !== amount) throw keyReused();
    return { type: tx.type, amount: tx.amount, balanceAfter: tx.balanceAfter, description: tx.description, createdAt: tx.createdAt };
  }

  /** Organization credit balance and ledger for the Super Admin (no membership needed). */
  async getOrganizationCredits(organizationId: string, options: { page?: number; limit?: number } = {}) {
    const exists = await Organization.exists({ _id: organizationId });
    if (!exists) throw new ApiError(404, 'Organization not found');
    const [balance, ledger] = await Promise.all([
      organizationInterviewCreditService.getBalance(organizationId),
      organizationInterviewCreditService.getLedger(organizationId, options),
    ]);
    const actors = await this.resolveAdjustmentActors(ledger.transactions, {
      action: { $in: ['organization_credit_adjustment', 'organization_credit_grant'] },
      organizationId: new Types.ObjectId(organizationId),
    });
    return {
      balance,
      page: ledger.page,
      limit: ledger.limit,
      total: ledger.total,
      transactions: ledger.transactions.map((tx) => ({
        type: tx.type,
        amount: tx.amount,
        balanceAfter: tx.balanceAfter,
        description: tx.description,
        referenceType: tx.referenceType,
        createdAt: tx.createdAt,
        actor: actors(tx),
      })),
    };
  }

  /**
   * QA-BL-295 + QA-BL-296 (QA-5, approved): audited Super Admin adjustment of a
   * user's personal interview credits, with exactly the organization rules
   * (route validation: non-zero integer within +/-1,000,000, reason 5-300,
   * idempotency key 8-200) and the same pending-first audit row. QA-5B
   * (QA-BL-315/318): the same replay/conflict rule and key scope as the
   * organization route (applyAuditedAdjustment). The ledger key is the client
   * key itself (unchanged, so retries of requests made before this change
   * still replay).
   */
  async adjustUserCredits(
    userId: string,
    adminUserId: string,
    input: { amount: number; reason: string; idempotencyKey: string }
  ) {
    const userExists = await User.exists({ _id: userId });
    if (!userExists) throw new ApiError(404, 'User not found');
    return this.applyAuditedAdjustment({ kind: 'user', id: userId }, adminUserId, input);
  }

  /** A user's credit balance and ledger for the Super Admin, with the acting administrator of each adjustment (QA-BL-295). */
  async getUserCredits(userId: string, options: { page?: number; limit?: number } = {}) {
    const userExists = await User.exists({ _id: userId });
    if (!userExists) throw new ApiError(404, 'User not found');
    const [balance, ledger] = await Promise.all([
      interviewCreditService.getBalance(userId),
      interviewCreditService.getLedger(userId, options),
    ]);
    const actors = await this.resolveAdjustmentActors(ledger.transactions, {
      action: 'user_credit_adjustment',
      userId: new Types.ObjectId(userId),
    });
    return {
      balance,
      page: ledger.page,
      limit: ledger.limit,
      total: ledger.total,
      transactions: ledger.transactions.map((tx) => ({
        type: tx.type,
        amount: tx.amount,
        balanceAfter: tx.balanceAfter,
        description: tx.description,
        referenceType: tx.referenceType,
        createdAt: tx.createdAt,
        actor: actors(tx),
      })),
    };
  }

  /**
   * QA-BL-295: the Super Admin who made each admin-recorded ledger row. The
   * audit row (matched on the target and the ledger key) is authoritative; a
   * row written before audits existed falls back to the admin id the ledger
   * row itself records (referenceType 'admin'). Only the actor's id, name and
   * email are returned, and only on these Super Admin endpoints.
   */
  private async resolveAdjustmentActors(
    transactions: Array<{ idempotencyKey?: string; referenceType?: string; referenceId?: string }>,
    auditFilter: Record<string, unknown>
  ): Promise<(tx: { idempotencyKey?: string; referenceType?: string; referenceId?: string }) => { id: string; name?: string; email?: string } | null> {
    const keys = transactions.map((tx) => tx.idempotencyKey).filter((k): k is string => typeof k === 'string');
    const audits = keys.length
      ? await FinancialAdjustmentAudit.find({
          ...auditFilter,
          $or: [{ 'metadata.ledgerIdempotencyKey': { $in: keys } }, { 'metadata.idempotencyKey': { $in: keys } }],
        })
          .select('actorUserId metadata')
          .lean()
      : [];
    const actorByKey = new Map<string, string>();
    for (const a of audits) {
      const meta = (a.metadata ?? {}) as Record<string, unknown>;
      for (const k of [meta.ledgerIdempotencyKey, meta.idempotencyKey]) {
        if (typeof k === 'string' && !actorByKey.has(k)) actorByKey.set(k, a.actorUserId.toString());
      }
    }
    const actorIdOf = (tx: { idempotencyKey?: string; referenceType?: string; referenceId?: string }) =>
      (tx.idempotencyKey && actorByKey.get(tx.idempotencyKey)) ||
      (tx.referenceType === 'admin' && tx.referenceId && Types.ObjectId.isValid(tx.referenceId) ? tx.referenceId : undefined);
    const ids = [...new Set(transactions.map(actorIdOf).filter((v): v is string => !!v))];
    const users = ids.length ? await User.find({ _id: { $in: ids } }).select('name email').lean() : [];
    const byId = new Map(users.map((u) => [u._id.toString(), u]));
    return (tx) => {
      const id = actorIdOf(tx);
      if (!id) return null;
      const u = byId.get(id);
      return { id, name: u?.name, email: u?.email };
    };
  }

  /**
   * Phase 2D (QA-BL-072 policy): refunds whose credits could not be reconciled
   * automatically (partial refund, credits already consumed, removal failure)
   * wait for an auditable Super Admin decision. Lists them, open or resolved.
   */
  async listRefundCreditReviews(options: { state?: 'open' | 'resolved'; page?: number; limit?: number } = {}) {
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
    const page = Math.max(options.page ?? 1, 1);
    const statuses = options.state === 'resolved' ? ['manually_resolved'] : [...OPEN_CREDIT_REVIEW_STATUSES, 'review_in_progress'];
    const filter = { 'metadata.creditRefundStatus': { $in: statuses } };
    const [orders, total] = await Promise.all([
      PaymentOrder.find(filter).sort({ updatedAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit),
      PaymentOrder.countDocuments(filter),
    ]);
    const reviews = await Promise.all(orders.map((order) => this.toCreditReviewView(order)));
    return { reviews, page, limit, total };
  }

  /**
   * Resolves one refund credit review. `remove_credits` removes up to the credits
   * this order granted and has not already had removed, never more than the
   * current balance (no negative balance, no unrelated credits);
   * `no_credit_change` records the decision without touching any balance. Both
   * need a reason and leave an append-only audit row plus a review entry on the
   * order. Concurrent resolutions: exactly one claims the review (409 for the
   * other); a retry after a crash reuses the same ledger key, so credits are
   * never removed twice. QA-BL-133: the bound counts removals found in the
   * ledger, and a re-claim whose decision differs from what an interrupted
   * attempt already removed under its key is refused (409
   * CREDIT_REVIEW_LEDGER_CONFLICT) rather than recorded inconsistently.
   */
  async resolveRefundCreditReview(
    orderId: string,
    adminUserId: string,
    input: { resolution: 'remove_credits' | 'no_credit_change'; credits?: number; reason: string }
  ) {
    const order = await PaymentOrder.findById(orderId);
    if (!order) {
      throw new ApiError(404, 'Payment order not found', undefined, BillingErrorCode.PAYMENT_ORDER_NOT_FOUND);
    }
    const meta = (order.metadata || {}) as Record<string, any>;
    const status = meta.creditRefundStatus as string | undefined;
    const now = new Date();
    const claim = meta.creditRefundReviewClaim as { claimedAt?: Date; previousStatus?: string } | undefined;
    const staleClaim =
      status === 'review_in_progress' &&
      !!claim?.claimedAt &&
      new Date(claim.claimedAt).getTime() < now.getTime() - CREDIT_REVIEW_CLAIM_STALE_MS;
    if (!(OPEN_CREDIT_REVIEW_STATUSES as readonly string[]).includes(status ?? '') && !staleClaim) {
      throw new ApiError(
        409,
        status === 'review_in_progress' ? 'This refund credit review is being resolved by another request' : 'This order has no open refund credit review',
        undefined,
        BillingErrorCode.CREDIT_REVIEW_NOT_OPEN
      );
    }

    const owner = this.creditOwner(order);
    const granted = await this.grantedCredits(order);
    const reviewNumber = (Array.isArray(meta.creditRefundReviews) ? meta.creditRefundReviews.length : 0) + 1;
    // Same key for the same review number: a retry or a stale re-claim can never remove twice.
    const ledgerKey = `refund-credit-review:${orderId}:${reviewNumber}`;
    // QA-BL-133: what already left the balance comes from the ledger as well as the order (an automatic removal
    // whose order update failed is in the ledger only); this decision's own key is excluded (a stale re-claim).
    const ledgerRemoved = await this.ledgerRemovedCredits(order, ledgerKey);
    const alreadyRemoved = Math.max(Number(meta.creditsRemoved ?? 0), ledgerRemoved.total);
    const maxRemovable = Math.max(granted - alreadyRemoved, 0);
    const credits = input.resolution === 'remove_credits' ? Number(input.credits) : 0;
    if (input.resolution === 'remove_credits' && (!Number.isInteger(credits) || credits < 1 || credits > maxRemovable)) {
      throw new ApiError(
        400,
        `credits must be a whole number between 1 and ${maxRemovable} (credits this order granted and that were not already removed)`,
        undefined,
        BillingErrorCode.CREDIT_REVIEW_INVALID
      );
    }

    const previousStatus = staleClaim ? claim?.previousStatus ?? 'manual_review_required' : status!;
    const claimFilter: Record<string, unknown> = { _id: order._id, 'metadata.creditRefundStatus': status };
    if (staleClaim) claimFilter['metadata.creditRefundReviewClaim.claimedAt'] = claim!.claimedAt;
    const claimed = await PaymentOrder.findOneAndUpdate(
      claimFilter,
      {
        $set: {
          'metadata.creditRefundStatus': 'review_in_progress',
          'metadata.creditRefundReviewClaim': { adminUserId, claimedAt: now, previousStatus, reviewNumber },
        },
      },
      { new: true }
    );
    if (!claimed) {
      throw new ApiError(409, 'This refund credit review is being resolved by another request', undefined, BillingErrorCode.CREDIT_REVIEW_NOT_OPEN);
    }
    const releaseClaim = () =>
      PaymentOrder.updateOne(
        { _id: order._id, 'metadata.creditRefundStatus': 'review_in_progress', 'metadata.creditRefundReviewClaim.claimedAt': now },
        { $set: { 'metadata.creditRefundStatus': previousStatus }, $unset: { 'metadata.creditRefundReviewClaim': 1 } }
      );

    // QA-BL-133: an interrupted earlier attempt at this review may already have removed credits under this key.
    // The decision must match what the ledger holds; otherwise ledger, audit and order would disagree.
    const ledgerConflict = (removed: number) =>
      new ApiError(
        409,
        `An interrupted decision on this review already removed ${removed} credit(s); resolve it with remove_credits and credits ${removed} to record it`,
        { alreadyRemovedByThisReview: removed },
        BillingErrorCode.CREDIT_REVIEW_LEDGER_CONFLICT
      );
    const existingRow = await this.reviewLedgerRow(owner, ledgerKey);
    if (existingRow && -existingRow.amount !== credits) {
      await releaseClaim();
      throw ledgerConflict(-existingRow.amount);
    }

    let balanceAfter: number;
    try {
      if (credits > 0) {
        const description = `Refund credit review for order ${orderId}: ${input.reason}`.slice(0, 500);
        const tx = owner.kind === 'user'
          ? await interviewCreditService.adjustCredits({ userId: owner.id, amount: -credits, reason: description, adminUserId, idempotencyKey: ledgerKey })
          : await organizationInterviewCreditService.adjustCredits({ organizationId: owner.id, amount: -credits, reason: description, adminUserId, idempotencyKey: ledgerKey });
        if (tx.amount !== -credits) {
          // A concurrent (stale) holder wrote this key first with another amount: its removal stands, this decision does not.
          await releaseClaim();
          throw ledgerConflict(-tx.amount);
        }
        balanceAfter = tx.balanceAfter;
      } else {
        balanceAfter = await this.ownerBalance(owner);
      }
    } catch (error) {
      if (error instanceof ApiError && error.code === BillingErrorCode.CREDIT_REVIEW_LEDGER_CONFLICT) throw error;
      await releaseClaim();
      if (isInsufficientCredits(error)) {
        const balance = await this.ownerBalance(owner);
        throw new ApiError(
          409,
          `Only ${balance} credit(s) remain on this account; removing ${credits} would make the balance negative`,
          undefined,
          BillingErrorCode.CREDIT_REVIEW_INSUFFICIENT_BALANCE
        );
      }
      throw error;
    }

    const reviewedRefundedPaise = claimed.refundedAmountPaise ?? 0;
    const review = {
      reviewNumber,
      resolution: input.resolution,
      creditsRemoved: credits,
      reason: input.reason,
      adminUserId,
      resolvedAt: new Date(),
      previousStatus,
      previousReason: meta.creditRefundReason,
      creditShortfall: meta.creditShortfall,
      grantedCredits: granted,
      refundedAmountPaise: reviewedRefundedPaise,
      balanceAfter,
      ledgerIdempotencyKey: credits > 0 ? ledgerKey : undefined,
    };
    await recordFinancialAdjustment({
      action: 'refund_credit_review_resolved',
      auditKey: `${orderId}:${reviewNumber}`,
      actorUserId: new Types.ObjectId(adminUserId),
      userId: order.userId,
      organizationId: order.organizationId,
      paymentOrderId: order._id as Types.ObjectId,
      creditChange: credits > 0 ? -credits : 0,
      balanceAfter,
      resolution: input.resolution,
      reason: input.reason,
      metadata: { previousStatus, previousReason: meta.creditRefundReason, grantedCredits: granted, alreadyRemoved, refundedAmountPaise: reviewedRefundedPaise },
    });
    const resolved = await PaymentOrder.findOneAndUpdate(
      { _id: order._id, 'metadata.creditRefundStatus': 'review_in_progress', 'metadata.creditRefundReviewClaim.claimedAt': now },
      {
        $set: {
          'metadata.creditRefundStatus': 'manually_resolved',
          'metadata.creditRefundReviewedRefundedPaise': reviewedRefundedPaise,
          // QA-BL-133: the claim is exclusive, so the total is set from the ledger-aware figure (an automatic removal
          // recorded only in the ledger is counted).
          'metadata.creditsRemoved': alreadyRemoved + credits,
        },
        $push: { 'metadata.creditRefundReviews': review },
        $unset: { 'metadata.creditRefundReviewClaim': 1, 'metadata.creditRefundReason': 1, 'metadata.creditShortfall': 1 },
      },
      { new: true }
    );
    if (!resolved) {
      // Our claim went stale and another request took it over; it reuses the same ledger key, so nothing is applied twice.
      console.error('[BillingAdminService] Refund credit review claim lost before completion', { orderId, reviewNumber });
      throw new ApiError(409, 'This refund credit review was taken over by another request', undefined, BillingErrorCode.CREDIT_REVIEW_NOT_OPEN);
    }
    // A refund finalized while the decision was being made reopens the review.
    if ((resolved.refundedAmountPaise ?? 0) > reviewedRefundedPaise) {
      await this.reopenCreditReview(resolved._id as Types.ObjectId, reviewedRefundedPaise);
      const reopened = await PaymentOrder.findById(resolved._id);
      return this.toCreditReviewView(reopened ?? resolved);
    }
    return this.toCreditReviewView(resolved);
  }

  private async reopenCreditReview(orderId: Types.ObjectId, reviewedRefundedPaise: number): Promise<void> {
    await PaymentOrder.updateOne(
      {
        _id: orderId,
        'metadata.creditRefundStatus': 'manually_resolved',
        refundedAmountPaise: { $gt: reviewedRefundedPaise },
      },
      { $set: { 'metadata.creditRefundStatus': 'manual_review_required', 'metadata.creditRefundReason': 'refund_after_manual_review' } }
    );
  }

  private creditOwner(order: IPaymentOrder): { kind: 'user' | 'organization'; id: string } {
    if (order.purchaseType === 'credit_pack') return { kind: 'user', id: order.userId.toString() };
    if (order.buyerType === 'organization' && order.purchaseType === 'organization_credit_pack' && order.organizationId) {
      return { kind: 'organization', id: order.organizationId.toString() };
    }
    throw new ApiError(400, 'This order did not buy credits', undefined, BillingErrorCode.CREDIT_REVIEW_INVALID);
  }

  private ownerBalance(owner: { kind: 'user' | 'organization'; id: string }): Promise<number> {
    return owner.kind === 'user' ? interviewCreditService.getBalance(owner.id) : organizationInterviewCreditService.getBalance(owner.id);
  }

  private async toCreditReviewView(order: IPaymentOrder) {
    const meta = (order.metadata || {}) as Record<string, any>;
    const owner = this.creditOwner(order);
    const [grantedCredits, currentBalance] = await Promise.all([this.grantedCredits(order), this.ownerBalance(owner)]);
    const creditsRemoved = Number(meta.creditsRemoved ?? 0);
    // QA-BL-133: the bound also counts removals present only in the ledger.
    const removedSoFar = Math.max(creditsRemoved, (await this.ledgerRemovedCredits(order)).total);
    return {
      order: this.toAdminSafeOrder(order),
      creditOwner: owner,
      creditRefundStatus: meta.creditRefundStatus as string,
      creditRefundReason: meta.creditRefundReason as string | undefined,
      creditShortfall: meta.creditShortfall as number | undefined,
      grantedCredits,
      creditsRemoved,
      maxRemovableCredits: Math.max(grantedCredits - removedSoFar, 0),
      currentBalance,
      reviews: (Array.isArray(meta.creditRefundReviews) ? meta.creditRefundReviews : []).map((r: Record<string, unknown>) => ({
        reviewNumber: r.reviewNumber,
        resolution: r.resolution,
        creditsRemoved: r.creditsRemoved,
        reason: r.reason,
        adminUserId: r.adminUserId,
        resolvedAt: r.resolvedAt,
        previousReason: r.previousReason,
        balanceAfter: r.balanceAfter,
      })),
    };
  }

  /**
   * QA-BL-133: credits the ledger shows were already removed because of this
   * order's refund — the automatic removal (`refund-credit-removal:` /
   * `org-refund-credit-removal:`) plus every review decision
   * (`refund-credit-review:<id>:*`). The ledger, not the order metadata, is the
   * record of what left the balance (an order update can fail after the ledger
   * write). `excludeKey` leaves out the row of the decision being completed.
   */
  private async ledgerRemovedCredits(
    order: IPaymentOrder,
    excludeKey?: string
  ): Promise<{ automatic: number; review: number; total: number }> {
    const orderId = (order._id as Types.ObjectId).toString();
    const escaped = orderId.replace(/[^0-9a-f]/gi, '');
    const isUser = order.purchaseType === 'credit_pack';
    const automaticKey = isUser ? `refund-credit-removal:${orderId}` : `org-refund-credit-removal:${orderId}`;
    const keyFilter = { $in: [automaticKey, new RegExp(`^refund-credit-review:${escaped}:`)] };
    const rows: Array<{ amount: number; idempotencyKey?: string }> = isUser
      ? await InterviewCreditLedger.find({ userId: order.userId, idempotencyKey: keyFilter }).select('amount idempotencyKey').lean()
      : await OrganizationInterviewCreditLedger.find({ organizationId: order.organizationId, idempotencyKey: keyFilter }).select('amount idempotencyKey').lean();
    let automatic = 0;
    let review = 0;
    for (const row of rows) {
      if (row.idempotencyKey === excludeKey) continue;
      const removed = Math.max(-row.amount, 0);
      if (row.idempotencyKey === automaticKey) automatic += removed;
      else review += removed;
    }
    return { automatic, review, total: automatic + review };
  }

  /** The ledger row already written under a review decision's key, if any (QA-BL-133). */
  private async reviewLedgerRow(owner: { kind: 'user' | 'organization'; id: string }, key: string): Promise<{ amount: number } | null> {
    return owner.kind === 'user'
      ? InterviewCreditLedger.findOne({ userId: owner.id, idempotencyKey: key }).select('amount').lean()
      : OrganizationInterviewCreditLedger.findOne({ organizationId: owner.id, idempotencyKey: key }).select('amount').lean();
  }

  /** Credits this order actually granted: the grant's own ledger row, or (orders settled before fulfillment tracking) the purchase definition. */
  private async grantedCredits(order: IPaymentOrder): Promise<number> {
    const orderId = (order._id as Types.ObjectId).toString();
    const tracked = order.fulfillmentStatus !== undefined;
    if (order.purchaseType === 'credit_pack') {
      const row = await InterviewCreditLedger.findOne({ userId: order.userId, idempotencyKey: `pack-grant:${orderId}` }).select('amount');
      if (row) return row.amount;
      if (tracked) return 0;
      const pack = order.creditPackCode ? await creditPackService.getPackByCode(order.creditPackCode) : null;
      return pack?.credits ?? 0;
    }
    const row = await OrganizationInterviewCreditLedger.findOne({ organizationId: order.organizationId, idempotencyKey: `org-credit-grant:${orderId}` }).select('amount');
    if (row) return row.amount;
    if (tracked) return 0;
    const creditsGranted = order.metadata?.creditsGranted;
    return typeof creditsGranted === 'number' && creditsGranted > 0 ? creditsGranted : 0;
  }
}

/** Amount reserved by refunds the provider has accepted but not completed. */
export function pendingRefundTotal(order: Pick<IPaymentOrder, 'refunds'>): number {
  return (order.refunds || []).filter((r) => r.status === 'pending').reduce((sum, r) => sum + (r.amountPaise || 0), 0);
}

/** Razorpay refund statuses: 'processed' is final; 'failed' never happened; anything else ('pending', 'created') is not final yet. */
export function normalizeRefundStatus(status: string | undefined): 'pending' | 'processed' | 'failed' {
  if (status === 'processed') return 'processed';
  if (status === 'failed') return 'failed';
  return 'pending';
}

/** QA-BL-317: every insufficient-credit refusal is 402 with the one shared code (personal or organization). */
function isInsufficientCredits(error: unknown): boolean {
  if (error instanceof OrganizationInsufficientCreditsError) return true;
  return error instanceof ApiError && error.statusCode === 402 && error.code === INSUFFICIENT_CREDITS_CODE;
}

export const billingAdminService = new BillingAdminService();
