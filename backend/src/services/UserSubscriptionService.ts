import { Types } from 'mongoose';
import {
  UserSubscription,
  IUserSubscription,
  UserSubscriptionSource,
  UserSubscriptionStatus,
} from '../models/UserSubscription.model';
import { UserSubscriptionHistory, UserSubscriptionHistoryAction } from '../models/UserSubscriptionHistory.model';
import { SubscriptionPlan, ISubscriptionPlan } from '../models/SubscriptionPlan.model';
import { subscriptionPlanService } from './SubscriptionPlanService';
import { interviewCreditService } from './InterviewCreditService';
import { ApiError } from '../utils/ApiError';
import { BillingErrorCode } from '../constants/billing';
import { PaymentOrder } from '../models/PaymentOrder.model';

// 'past_due' is treated as a "current" subscription — it is a degraded but
// still-ongoing paid state, not a terminal one.
const CURRENT_STATUSES = ['active', 'trial', 'past_due'] as const;

function addOneCalendarMonth(date: Date): Date {
  const result = new Date(date);
  result.setMonth(result.getMonth() + 1);
  return result;
}

function isPaidPlan(plan: Pick<ISubscriptionPlan, 'priceInrPaise'> | null | undefined): boolean {
  return !!plan && plan.priceInrPaise > 0;
}

interface AppendHistoryParams {
  userId: string | Types.ObjectId;
  subscriptionId?: Types.ObjectId;
  previousPlanCode?: string;
  nextPlanCode?: string;
  previousStatus?: UserSubscriptionStatus;
  nextStatus?: UserSubscriptionStatus;
  action: UserSubscriptionHistoryAction;
  source: UserSubscriptionSource;
  externalReference?: string;
  metadata?: Record<string, unknown>;
}

class UserSubscriptionService {
  /** The user's current (active/trial/past_due) subscription, if any — does not lazily create one. */
  async getCurrentSubscription(userId: string): Promise<IUserSubscription | null> {
    return UserSubscription.findOne({ userId, status: { $in: CURRENT_STATUSES } }).sort({ createdAt: -1 });
  }

  /**
   * Current subscription + its plan. Refreshes expiry state first (a paid
   * subscription whose currentPeriodEnd has passed transitions to
   * 'expired'), then lazily backfills a FREE subscription ONLY if there is
   * no current subscription at all (never re-grants the lifetime FREE
   * starter credit — see InterviewCreditService.grantPlanCredits).
   */
  async getSubscriptionDetails(userId: string): Promise<{ plan: ISubscriptionPlan; subscription: IUserSubscription }> {
    let subscription = await this.refreshSubscriptionStatus(userId);
    if (!subscription || subscription.status === 'expired') {
      subscription = await this.ensureFreeSubscription(userId);
    }

    const plan = await SubscriptionPlan.findById(subscription.planId);
    if (!plan) {
      throw new ApiError(500, 'Subscription plan not found for current subscription');
    }

    return { plan, subscription };
  }

  /**
   * Transitions a paid subscription whose currentPeriodEnd has passed to
   * 'expired'. Idempotent — a subscription already outside
   * active/trial/past_due is left untouched, so repeated calls never
   * duplicate history. Never touches the FREE plan, never deletes anything.
   */
  async refreshSubscriptionStatus(userId: string): Promise<IUserSubscription | null> {
    const current = await this.getCurrentSubscription(userId);
    if (!current) {
      return null;
    }

    const plan = await SubscriptionPlan.findById(current.planId);

    if (!current.currentPeriodEnd || current.currentPeriodEnd.getTime() > Date.now()) {
      // Lazy self-heal only — never a state transition, never appended to
      // history. Covers subscription documents created before `autoRenew`
      // existed, so a legacy paid subscriber isn't shown a stale "off".
      const expectedAutoRenew = isPaidPlan(plan) && !current.cancelAtPeriodEnd;
      if (current.autoRenew !== expectedAutoRenew) {
        current.autoRenew = expectedAutoRenew;
        await current.save();
      }
      return current;
    }

    if (!isPaidPlan(plan)) {
      return current;
    }

    // A scheduled downgrade to another PAID plan starts a new paid period at
    // the billing boundary ONLY when that plan was paid for (QA-BL-117): no
    // payment, no paid period and no plan credits. Without a confirmed payment
    // the subscription expires as usual and the user falls back to FREE
    // (ensureFreeSubscription), from where the cheaper plan can be bought. A
    // scheduled downgrade to FREE needs no payment and takes the same path.
    if (current.pendingPlanCode && current.pendingPlanPaymentOrderId) {
      const targetPlan = await subscriptionPlanService.getPlanByCode(current.pendingPlanCode);
      if (targetPlan && targetPlan.isActive && !targetPlan.isDefault) {
        return this.applyPaidScheduledPlanChange(userId, current, targetPlan);
      }
    }

    const previousStatus = current.status;
    current.status = 'expired';
    current.autoRenew = false;
    current.pendingPlanCode = undefined;
    current.pendingPlanEffectiveAt = undefined;
    await current.save();

    await this.appendHistory({
      userId,
      subscriptionId: current._id as Types.ObjectId,
      previousPlanCode: current.planCode,
      nextPlanCode: current.planCode,
      previousStatus,
      nextStatus: 'expired',
      action: 'expired',
      source: 'system',
    });

    return current;
  }

  /**
   * Starts the PAID scheduled plan at the billing boundary (QA-BL-117): the
   * ending subscription is closed as expired and the scheduled plan is
   * activated through the payment-keyed path, so its period credits are
   * granted exactly once for that payment and a concurrent or repeated
   * refresh never activates it twice.
   */
  private async applyPaidScheduledPlanChange(
    userId: string,
    current: IUserSubscription,
    targetPlan: ISubscriptionPlan
  ): Promise<IUserSubscription> {
    const paymentOrderId = String(current.pendingPlanPaymentOrderId);
    try {
      return await this.changePlan(userId, targetPlan.code, 'payment', 'downgrade_applied', undefined, {
        paymentOrderId,
        closeAs: 'expired',
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === BillingErrorCode.SUBSCRIPTION_CHANGE_CONFLICT) {
        // A concurrent refresh applied it first.
        return (await UserSubscription.findOne({ userId, paymentOrderId })) ?? (await this.getCurrentSubscription(userId)) ?? current;
      }
      // The subscription may exist with its credit grant failed: the next
      // payment-keyed call (or the reconciliation report) recovers it.
      console.error('[UserSubscriptionService] Failed to apply a paid scheduled plan change:', error);
      const activated = await UserSubscription.findOne({ userId, paymentOrderId });
      if (activated) return activated;
      throw error;
    }
  }

  /**
   * Idempotently ensures the user has a current subscription, defaulting to
   * the FREE plan. Safe to call repeatedly — never creates a duplicate
   * current subscription. The FREE starter credit is granted at most once
   * per user lifetime (see InterviewCreditService.grantPlanCredits), so
   * this is also safe to call again after a paid plan has expired.
   */
  async ensureFreeSubscription(userId: string): Promise<IUserSubscription> {
    const existing = await this.getCurrentSubscription(userId);
    if (existing) {
      return existing;
    }

    const freePlan = await subscriptionPlanService.getDefaultPlan();
    if (!freePlan) {
      throw new ApiError(500, 'Default subscription plan is not configured');
    }

    const now = new Date();

    let created: IUserSubscription;
    try {
      created = await UserSubscription.create({
        userId,
        planId: freePlan._id,
        planCode: freePlan.code,
        status: 'active',
        currentPeriodStart: now,
        startedAt: now,
        cancelAtPeriodEnd: false,
        autoRenew: false,
        source: 'system',
      });
    } catch (error) {
      // Benign race: two concurrent calls both found no existing
      // subscription. Re-check and return the winner instead of creating a
      // second current subscription or surfacing a spurious error.
      const raceWinner = await this.getCurrentSubscription(userId);
      if (raceWinner) {
        return raceWinner;
      }
      throw error;
    }

    await this.appendHistory({
      userId,
      subscriptionId: created._id as Types.ObjectId,
      nextPlanCode: created.planCode,
      nextStatus: created.status,
      action: 'created',
      source: 'system',
    });

    // Credit grant is best-effort here — a failure must not undo the
    // subscription that was just created; it's logged and left recoverable
    // via grantPlanCredits' idempotency key on any later retry.
    try {
      await interviewCreditService.grantPlanCredits(userId, created);
    } catch (error) {
      console.error('[UserSubscriptionService] Failed to grant FREE plan credits:', error);
    }

    return created;
  }

  /**
   * Assigns a new plan to the user, cleanly closing any current
   * subscription first. Reused by BOTH the admin plan-change action
   * (source='admin', default history action 'plan_changed') AND
   * BillingSettlementService's payment-verified subscription activation
   * (source='payment', historyAction='upgrade'/'created') — never
   * reachable directly through a public endpoint; a paid plan is only ever
   * activated after verified payment or by an admin.
   */
  async changePlan(
    userId: string,
    planCode: string,
    source: UserSubscriptionSource = 'system',
    historyAction?: UserSubscriptionHistoryAction,
    externalReference?: string,
    options: { paymentOrderId?: string; closeAs?: 'cancelled' | 'expired' } = {}
  ): Promise<IUserSubscription> {
    const plan = await subscriptionPlanService.getPlanByCode(planCode);
    if (!plan || !plan.isActive) {
      throw new ApiError(400, `Plan "${planCode}" is not available`);
    }

    // A payment activates exactly one subscription: a retried fulfillment of
    // the same order finds it, (re)grants its plan credits idempotently and
    // never creates a second subscription or a second grant.
    if (options.paymentOrderId) {
      const activated = await UserSubscription.findOne({ userId, paymentOrderId: options.paymentOrderId });
      if (activated) {
        await interviewCreditService.grantPlanCredits(userId, activated);
        return activated;
      }
    }

    const current = await this.getCurrentSubscription(userId);
    if (current) {
      // Atomic hand-over (QA-BL-056): only one concurrent plan change can
      // close the current subscription; the other gets a 409 instead of
      // also creating a subscription and granting the plan credits again.
      const closeAs = options.closeAs ?? 'cancelled';
      const closed = await UserSubscription.findOneAndUpdate(
        { _id: current._id, status: current.status },
        {
          $set: {
            status: closeAs,
            ...(closeAs === 'cancelled' ? { cancelledAt: new Date() } : {}),
            cancelAtPeriodEnd: false,
            autoRenew: false,
          },
          $unset: { pendingPlanCode: 1, pendingPlanEffectiveAt: 1, pendingPlanPaymentOrderId: 1 },
        },
        { new: true }
      );
      if (!closed) {
        throw this.concurrentChangeError();
      }
      if (current.pendingPlanPaymentOrderId && String(current.pendingPlanPaymentOrderId) !== options.paymentOrderId) {
        // A paid scheduled plan change is being replaced by another plan
        // change: its payment will never activate anything — surface it for a
        // refund (reconciliation report), never drop it silently.
        await PaymentOrder.updateOne(
          { _id: current.pendingPlanPaymentOrderId },
          { $set: { 'metadata.scheduledActivationVoided': true, 'metadata.scheduledActivationVoidedAt': new Date() } }
        );
        console.error('[UserSubscriptionService] A paid scheduled plan change was replaced — its payment needs a refund', {
          paymentOrderId: String(current.pendingPlanPaymentOrderId),
        });
      }
    }

    const now = new Date();
    const currentPeriodEnd = plan.billingInterval === 'month' ? addOneCalendarMonth(now) : undefined;

    let created: IUserSubscription;
    try {
      created = await UserSubscription.create({
        userId,
        planId: plan._id,
        planCode: plan.code,
        status: 'active',
        currentPeriodStart: now,
        currentPeriodEnd,
        startedAt: now,
        cancelAtPeriodEnd: false,
        autoRenew: isPaidPlan(plan),
        source,
        ...(options.paymentOrderId ? { paymentOrderId: options.paymentOrderId } : {}),
      });
    } catch (error) {
      if ((error as { code?: number })?.code === 11000) {
        // Another plan change created the user's current subscription first
        // (the unique current-subscription index), or this payment order's
        // subscription already exists.
        if (options.paymentOrderId) {
          const activated = await UserSubscription.findOne({ userId, paymentOrderId: options.paymentOrderId });
          if (activated) {
            await interviewCreditService.grantPlanCredits(userId, activated);
            return activated;
          }
        }
        throw this.concurrentChangeError();
      }
      // Any other failure: restore the subscription this call closed, so the
      // user is never left without a current plan (audit finding 2).
      if (current) {
        await UserSubscription.updateOne(
          { _id: current._id, status: options.closeAs ?? 'cancelled' },
          {
            $set: {
              status: current.status,
              cancelAtPeriodEnd: current.cancelAtPeriodEnd,
              autoRenew: current.autoRenew,
              ...(current.pendingPlanCode ? { pendingPlanCode: current.pendingPlanCode, pendingPlanEffectiveAt: current.pendingPlanEffectiveAt } : {}),
              ...(current.pendingPlanPaymentOrderId ? { pendingPlanPaymentOrderId: current.pendingPlanPaymentOrderId } : {}),
            },
            $unset: { cancelledAt: 1 },
          }
        ).catch((restoreError) => console.error('[UserSubscriptionService] Could not restore the previous subscription', restoreError));
      }
      throw error;
    }

    await this.appendHistory({
      userId,
      subscriptionId: created._id as Types.ObjectId,
      previousPlanCode: current?.planCode,
      nextPlanCode: created.planCode,
      previousStatus: current?.status,
      nextStatus: created.status,
      action: historyAction ?? (current ? 'plan_changed' : 'created'),
      source,
      externalReference,
    });

    // Grant the new plan's full included interviews — no proration, no
    // wiping the existing balance. For a PAYMENT the failure propagates, so
    // the paid order's fulfillment is recorded as failed and retried (the
    // retry finds this subscription via paymentOrderId and grants once). For
    // admin/system changes it stays best-effort and logged, as before.
    try {
      await interviewCreditService.grantPlanCredits(userId, created);
    } catch (error) {
      if (options.paymentOrderId) throw error;
      console.error('[UserSubscriptionService] Failed to grant plan credits on changePlan:', error);
    }

    return created;
  }

  /** Activates a paid plan for a captured payment, idempotently per payment order. */
  async activatePaidPlan(userId: string, planCode: string, paymentOrderId: string, providerPaymentId?: string): Promise<IUserSubscription> {
    // QA-BL-117: paying for the plan of a scheduled downgrade while the
    // current paid period is still running keeps that period: the payment is
    // attached to the schedule and the cheaper plan (with its credits) starts
    // at the boundary. Once the period has ended, the payment activates the
    // plan immediately like any purchase.
    const current = await this.getCurrentSubscription(userId);
    const code = planCode.toUpperCase();
    if (
      current &&
      current.pendingPlanCode === code &&
      current.currentPeriodEnd &&
      current.currentPeriodEnd.getTime() > Date.now() &&
      !(await UserSubscription.exists({ userId, paymentOrderId }))
    ) {
      const attached = await UserSubscription.findOneAndUpdate(
        {
          _id: current._id,
          status: current.status,
          pendingPlanCode: code,
          $or: [{ pendingPlanPaymentOrderId: { $exists: false } }, { pendingPlanPaymentOrderId: paymentOrderId }],
        },
        { $set: { pendingPlanPaymentOrderId: paymentOrderId } },
        { new: true }
      );
      if (attached) return attached;
      throw new ApiError(
        409,
        'The scheduled plan change was already paid for by another payment; this payment must be refunded',
        undefined,
        BillingErrorCode.SUBSCRIPTION_CHANGE_CONFLICT
      );
    }
    return this.changePlan(userId, planCode, 'payment', 'upgrade', providerPaymentId, { paymentOrderId });
  }

  private paidScheduleLockedError(): ApiError {
    return new ApiError(
      409,
      'The scheduled plan change has already been paid for and will start at the end of the current period. Contact support to change it.',
      undefined,
      BillingErrorCode.SUBSCRIPTION_CHANGE_CONFLICT
    );
  }

  private concurrentChangeError(): ApiError {
    return new ApiError(
      409,
      'The subscription was changed by another request at the same time. Refresh and try again.',
      undefined,
      BillingErrorCode.SUBSCRIPTION_CHANGE_CONFLICT
    );
  }

  /**
   * Schedules a downgrade (to a cheaper paid plan, or to FREE) that takes
   * effect at the CURRENT paid period's boundary — never immediately, so
   * already-paid entitlement for the current period is never destroyed. A
   * FREE target reuses the exact cancel-at-period-end mechanism (there is
   * no new paid plan to activate; the user simply falls back to FREE via
   * the existing ensureFreeSubscription path once the period lapses).
   * Idempotent — re-scheduling the same target plan is a no-op.
   */
  async scheduleDowngrade(userId: string, targetPlanCode: string): Promise<IUserSubscription> {
    const current = await this.getCurrentSubscription(userId);
    if (!current) {
      throw new ApiError(400, 'No active subscription to downgrade');
    }

    const currentPlan = await SubscriptionPlan.findById(current.planId);
    if (!isPaidPlan(currentPlan)) {
      throw new ApiError(400, 'The Free plan cannot be downgraded');
    }
    if (!current.currentPeriodEnd) {
      throw new ApiError(400, 'This subscription has no billing period to downgrade at');
    }

    const targetPlan = await subscriptionPlanService.getPlanByCode(targetPlanCode);
    if (!targetPlan || !targetPlan.isActive) {
      throw new ApiError(400, `Plan "${targetPlanCode}" is not available`);
    }
    if (!targetPlan.isDefault && targetPlan.priceInrPaise >= currentPlan!.priceInrPaise) {
      throw new ApiError(400, 'The selected plan is not a downgrade from your current plan');
    }

    if (current.pendingPlanCode === targetPlan.code) {
      return current;
    }
    if (current.pendingPlanPaymentOrderId) {
      throw this.paidScheduleLockedError();
    }

    const previousStatus = current.status;
    current.pendingPlanCode = targetPlan.code;
    current.pendingPlanEffectiveAt = current.currentPeriodEnd;
    if (targetPlan.isDefault) {
      current.cancelAtPeriodEnd = true;
      current.autoRenew = false;
    }
    await current.save();

    await this.appendHistory({
      userId,
      subscriptionId: current._id as Types.ObjectId,
      previousPlanCode: current.planCode,
      nextPlanCode: targetPlan.code,
      previousStatus,
      nextStatus: current.status,
      action: 'downgrade_scheduled',
      source: 'system',
    });

    return current;
  }

  /**
   * Cancels a previously-scheduled downgrade — the current plan simply
   * continues renewing as before. Idempotent — a no-op if nothing is
   * scheduled.
   */
  async cancelScheduledDowngrade(userId: string): Promise<IUserSubscription | null> {
    const current = await this.getCurrentSubscription(userId);
    if (!current || !current.pendingPlanCode) {
      return current;
    }
    if (current.pendingPlanPaymentOrderId) {
      throw this.paidScheduleLockedError();
    }

    const previousStatus = current.status;
    const previousPlanCode = current.planCode;
    const wasFreeTarget = current.pendingPlanCode !== current.planCode && current.cancelAtPeriodEnd;
    current.pendingPlanCode = undefined;
    current.pendingPlanEffectiveAt = undefined;
    if (wasFreeTarget) {
      current.cancelAtPeriodEnd = false;
      current.autoRenew = true;
    }
    await current.save();

    await this.appendHistory({
      userId,
      subscriptionId: current._id as Types.ObjectId,
      previousPlanCode,
      nextPlanCode: current.planCode,
      previousStatus,
      nextStatus: current.status,
      action: 'downgrade_cancelled',
      source: 'system',
    });

    return current;
  }

  /**
   * Cancels the user's current subscription. The FREE plan cannot be
   * cancelled. With cancelAtPeriodEnd, a paid billing period in progress
   * stays active (autoRenew turned off) until it ends; otherwise
   * cancellation is immediate. Idempotent — re-cancelling an
   * already-scheduled or already-cancelled subscription is a no-op with no
   * duplicate history.
   */
  async cancelSubscription(
    userId: string,
    cancelAtPeriodEnd = false,
    source: UserSubscriptionSource = 'system'
  ): Promise<IUserSubscription | null> {
    const current = await this.getCurrentSubscription(userId);
    if (!current) {
      return null;
    }

    const plan = await SubscriptionPlan.findById(current.planId);
    if (!isPaidPlan(plan)) {
      throw new ApiError(400, 'The Free plan cannot be cancelled');
    }

    if (cancelAtPeriodEnd) {
      if (current.currentPeriodEnd && !current.cancelAtPeriodEnd) {
        const previousStatus = current.status;
        current.cancelAtPeriodEnd = true;
        current.autoRenew = false;
        await current.save();
        await this.appendHistory({
          userId,
          subscriptionId: current._id as Types.ObjectId,
          previousPlanCode: current.planCode,
          nextPlanCode: current.planCode,
          previousStatus,
          nextStatus: current.status,
          action: 'cancel_scheduled',
          source,
        });
      }
      return current;
    }

    if (current.pendingPlanPaymentOrderId) {
      throw this.paidScheduleLockedError();
    }
    if (current.status !== 'cancelled') {
      const previousStatus = current.status;
      current.status = 'cancelled';
      current.cancelledAt = new Date();
      current.cancelAtPeriodEnd = false;
      current.autoRenew = false;
      current.pendingPlanCode = undefined;
      current.pendingPlanEffectiveAt = undefined;
      await current.save();
      await this.appendHistory({
        userId,
        subscriptionId: current._id as Types.ObjectId,
        previousPlanCode: current.planCode,
        nextPlanCode: current.planCode,
        previousStatus,
        nextStatus: 'cancelled',
        action: 'cancelled',
        source,
      });
    }
    return current;
  }

  /**
   * Resumes renewal on a paid subscription that was scheduled to cancel at
   * period end — only allowed while that period hasn't ended yet. No
   * payment provider call here; this only flips the stored intent.
   * Idempotent — a no-op (no duplicate history) if nothing is scheduled.
   */
  async resumeRenewal(userId: string): Promise<IUserSubscription> {
    const current = await this.getCurrentSubscription(userId);
    if (!current) {
      throw new ApiError(400, 'No active subscription to resume');
    }

    const plan = await SubscriptionPlan.findById(current.planId);
    if (!isPaidPlan(plan)) {
      throw new ApiError(400, 'The Free plan does not support renewal');
    }

    if (!current.currentPeriodEnd || current.currentPeriodEnd.getTime() <= Date.now()) {
      throw new ApiError(400, 'This subscription has already ended and cannot be resumed');
    }

    if (current.cancelAtPeriodEnd) {
      const previousStatus = current.status;
      current.cancelAtPeriodEnd = false;
      current.autoRenew = true;
      // A FREE-target scheduled downgrade is implemented via
      // cancelAtPeriodEnd — resuming renewal also cancels that schedule. A
      // PAID scheduled plan change (QA-BL-117) is kept: it was paid for.
      if (!current.pendingPlanPaymentOrderId) {
        current.pendingPlanCode = undefined;
        current.pendingPlanEffectiveAt = undefined;
      }
      await current.save();
      await this.appendHistory({
        userId,
        subscriptionId: current._id as Types.ObjectId,
        previousPlanCode: current.planCode,
        nextPlanCode: current.planCode,
        previousStatus,
        nextStatus: current.status,
        action: 'cancellation_resumed',
        source: 'system',
      });
    }

    return current;
  }

  /**
   * Marks a paid subscription past_due — foundation for future payment
   * webhook handling. No public client endpoint calls this. Credits are
   * never immediately touched. Idempotent.
   */
  async markPastDue(userId: string, externalReference?: string): Promise<IUserSubscription | null> {
    const current = await this.getCurrentSubscription(userId);
    if (!current) {
      return null;
    }

    const plan = await SubscriptionPlan.findById(current.planId);
    if (!isPaidPlan(plan)) {
      return current;
    }

    if (current.status === 'past_due') {
      return current;
    }

    const previousStatus = current.status;
    current.status = 'past_due';
    await current.save();

    await this.appendHistory({
      userId,
      subscriptionId: current._id as Types.ObjectId,
      previousPlanCode: current.planCode,
      nextPlanCode: current.planCode,
      previousStatus,
      nextStatus: 'past_due',
      action: 'past_due',
      source: 'payment',
      externalReference,
    });

    return current;
  }

  /**
   * Server-controlled renewal — foundation for future payment webhook
   * handling. No public client endpoint calls this. Extends the billing
   * period, reactivates the subscription, and grants that new period's plan
   * credits exactly once (via InterviewCreditService's existing
   * subscriptionId+currentPeriodStart idempotency key).
   */
  async renewSubscription(params: {
    userId: string;
    externalReference?: string;
    newPeriodStart?: Date;
    newPeriodEnd?: Date;
  }): Promise<IUserSubscription> {
    const { userId, externalReference, newPeriodStart, newPeriodEnd } = params;

    let current = await this.getCurrentSubscription(userId);
    if (!current) {
      // Allow renewing a subscription that already lapsed into 'expired'
      // (e.g. a payment confirmation arriving after the grace period) —
      // never renews one the user explicitly cancelled.
      current = await UserSubscription.findOne({ userId, status: 'expired' }).sort({ createdAt: -1 });
    }
    if (!current) {
      throw new ApiError(400, 'No subscription to renew');
    }

    const plan = await SubscriptionPlan.findById(current.planId);
    if (!isPaidPlan(plan)) {
      throw new ApiError(400, 'Only a paid subscription can be renewed');
    }

    const periodStart = newPeriodStart ?? current.currentPeriodEnd ?? new Date();
    const periodEnd = newPeriodEnd ?? (plan!.billingInterval === 'month' ? addOneCalendarMonth(periodStart) : undefined);

    const previousStatus = current.status;
    current.status = 'active';
    current.currentPeriodStart = periodStart;
    current.currentPeriodEnd = periodEnd;
    current.autoRenew = !current.cancelAtPeriodEnd;
    await current.save();

    // Grant this billing period's plan credits exactly once — idempotency
    // key is derived from subscriptionId + the new currentPeriodStart.
    try {
      await interviewCreditService.grantPlanCredits(userId, current);
    } catch (error) {
      console.error('[UserSubscriptionService] Failed to grant plan credits on renewSubscription:', error);
    }

    await this.appendHistory({
      userId,
      subscriptionId: current._id as Types.ObjectId,
      previousPlanCode: current.planCode,
      nextPlanCode: current.planCode,
      previousStatus,
      nextStatus: 'active',
      action: 'renewed',
      source: 'payment',
      externalReference,
    });

    return current;
  }

  /** Best-effort audit write — never allowed to fail the state transition it's recording. */
  private async appendHistory(params: AppendHistoryParams): Promise<void> {
    try {
      await UserSubscriptionHistory.create({
        userId: params.userId,
        subscriptionId: params.subscriptionId,
        previousPlanCode: params.previousPlanCode,
        nextPlanCode: params.nextPlanCode,
        previousStatus: params.previousStatus,
        nextStatus: params.nextStatus,
        action: params.action,
        source: params.source,
        externalReference: params.externalReference,
        changedAt: new Date(),
        metadata: params.metadata,
      });
    } catch (error) {
      console.error('[UserSubscriptionService] Failed to append subscription history:', error);
    }
  }
}

export const userSubscriptionService = new UserSubscriptionService();
