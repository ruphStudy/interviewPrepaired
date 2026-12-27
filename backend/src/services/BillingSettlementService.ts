import { Types } from 'mongoose';
import { PaymentOrder, IPaymentOrder, PaymentOrderStatus, PaymentPurchaseType } from '../models/PaymentOrder.model';
import { userSubscriptionService } from './UserSubscriptionService';
import { interviewCreditService } from './InterviewCreditService';
import { creditPackService } from './CreditPackService';
import { organizationInterviewCreditService } from './OrganizationInterviewCreditService';
import { organizationSubscriptionService } from './OrganizationSubscriptionService';
import { ApiError } from '../utils/ApiError';
import { BillingErrorCode, FULFILLMENT_LEASE_MS } from '../constants/billing';
import { logError } from '../middleware/logger';
import { captureException } from '../config/monitoring';
import { getAllOrgBillingPlans } from '../constants/organizationBillingPlan';
import { systemCreditGrantMetadata } from '../constants/creditGrantAudit';

/** QA-BL-284: readable plan label for an organization credit ledger line; the catalog name, else a neutral label. */
function orgPlanLedgerLabel(planCode: string | undefined): string {
  const name = planCode ? getAllOrgBillingPlans().find((plan) => plan.code === planCode)?.name : undefined;
  return name ? `${name} plan` : 'credit plan';
}

/**
 * Statuses from which a provider-confirmed captured payment may still settle the order.
 * 'failed' is included (QA-BL-048): a Razorpay order stays payable after a declined attempt
 * (or a garbled callback), so the customer's successful retry on the SAME order must settle it.
 * Terminal outcomes (paid, refunded, partially_refunded, cancelled, expired) never settle.
 */
export const SETTLEABLE_STATUSES: PaymentOrderStatus[] = ['created', 'provider_created', 'payment_pending', 'failed'];

export interface SettlementReference {
  providerPaymentId: string;
  source: 'verify' | 'webhook';
}

export interface SettlementResult {
  paymentOrderId: string;
  purchaseType: PaymentPurchaseType;
  status: PaymentOrderStatus;
  planCode?: string;
  creditPackCode?: string;
  organizationId?: string;
  plan?: { code: string; name: string };
  subscription?: { status: string; currentPeriodEnd?: Date };
  credits: { balance: number };
  /** 'fulfilled' once the subscription/credits were granted; 'in_progress' while another request is granting them. */
  fulfillmentStatus?: 'in_progress' | 'fulfilled' | 'failed';
}

/** Thrown when the payment is captured and recorded but the entitlement grant failed; the grant is retried. */
export class FulfillmentPendingError extends ApiError {
  constructor(paymentOrderId: string) {
    super(
      503,
      'Your payment was received. Your purchase is still being activated; please retry in a moment.',
      { paymentOrderId },
      BillingErrorCode.PAYMENT_FULFILLMENT_PENDING
    );
  }
}

/**
 * THE single business-level path that turns a verified payment into
 * subscription entitlement or purchased credits (PR-BILL-3/4/5). Called
 * from BOTH the frontend verify endpoint and webhook processing — never
 * duplicated between the two. Idempotent and concurrency-safe: the atomic
 * `findOneAndUpdate` CAS below ensures that if a verify call and a webhook
 * delivery race for the SAME order, only one of them ever performs the
 * entitlement grant; the loser sees the order already 'paid' and returns
 * the same cached result without granting anything twice.
 */
class BillingSettlementService {
  async settleSuccessfulPayment(paymentOrderId: string, reference: SettlementReference): Promise<SettlementResult> {
    const now = new Date();
    const claimed = await PaymentOrder.findOneAndUpdate(
      { _id: paymentOrderId, status: { $in: SETTLEABLE_STATUSES } },
      {
        $set: {
          status: 'paid',
          providerPaymentId: reference.providerPaymentId,
          paidAt: now,
          fulfillmentStatus: 'in_progress',
          fulfillmentClaimedAt: now,
        },
        $inc: { fulfillmentAttempts: 1 },
        $unset: { failureCode: 1, failureMessage: 1, fulfillmentError: 1 },
      },
      { new: true }
    );

    if (claimed) {
      // We won the settlement race — perform the one-time entitlement grant.
      await this.fulfill(claimed, reference.source);
      return this.buildResult(claimed);
    }

    const order = await PaymentOrder.findById(paymentOrderId);
    if (!order) {
      throw new ApiError(404, 'Payment order not found', undefined, BillingErrorCode.PAYMENT_ORDER_NOT_FOUND);
    }
    if (order.status === 'paid') {
      // Idempotent replay (duplicate callback, or callback+webhook race
      // where this call lost) — return the same result, never re-grant.
      if (order.providerPaymentId && order.providerPaymentId !== reference.providerPaymentId) {
        // A second captured payment on an already-settled order: the customer was charged twice.
        // Never grant twice; surface it for refund reconciliation.
        console.error('[BillingSettlementService] Second captured payment on an already-paid order; refund needed', {
          paymentOrderId,
          settledPaymentId: order.providerPaymentId,
          duplicatePaymentId: reference.providerPaymentId,
          source: reference.source,
        });
      }
      // A paid order whose grant failed or was interrupted is re-attempted
      // here, so any later callback or webhook retry completes it.
      const retried = await this.retryFulfillment(paymentOrderId, reference.source);
      return this.buildResult(retried ?? order);
    }
    throw new ApiError(
      400,
      `Payment order cannot be settled from status "${order.status}"`,
      undefined,
      BillingErrorCode.PAYMENT_VERIFICATION_FAILED
    );
  }

  /**
   * Re-claims a paid order whose entitlement grant failed, or has been
   * 'in_progress' longer than FULFILLMENT_LEASE_MS (a crash between the paid
   * claim and the grant), and runs the grant again. The claim is atomic, so
   * concurrent retries run it once; every grant path is keyed to the order,
   * so a grant that had partly succeeded is never applied twice. Returns the
   * re-claimed order (after the attempt), or null when nothing was due.
   */
  async retryFulfillment(paymentOrderId: string, source: SettlementReference['source'] | 'sweep'): Promise<IPaymentOrder | null> {
    const now = new Date();
    const reclaimed = await PaymentOrder.findOneAndUpdate(
      {
        _id: paymentOrderId,
        status: 'paid',
        $or: [
          { fulfillmentStatus: 'failed' },
          { fulfillmentStatus: 'in_progress', fulfillmentClaimedAt: { $lt: new Date(now.getTime() - FULFILLMENT_LEASE_MS) } },
        ],
      },
      { $set: { fulfillmentStatus: 'in_progress', fulfillmentClaimedAt: now }, $inc: { fulfillmentAttempts: 1 } },
      { new: true }
    );
    if (!reclaimed) return null;
    await this.fulfill(reclaimed, source);
    return reclaimed;
  }

  /** Recovery sweep (job poller): retries every paid order whose grant failed or was interrupted. */
  async retryStalledFulfillments(limit = 20): Promise<{ attempted: number; fulfilled: number }> {
    const cutoff = new Date(Date.now() - FULFILLMENT_LEASE_MS);
    const due = await PaymentOrder.find({
      status: 'paid',
      $or: [{ fulfillmentStatus: 'failed' }, { fulfillmentStatus: 'in_progress', fulfillmentClaimedAt: { $lt: cutoff } }],
    })
      .sort({ fulfillmentClaimedAt: 1 })
      .limit(limit)
      .select('_id');
    let fulfilled = 0;
    for (const { _id } of due) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const order = await this.retryFulfillment(String(_id), 'sweep');
        if (order?.fulfillmentStatus === 'fulfilled') fulfilled += 1;
      } catch {
        // Already recorded on the order by fulfill(); the next sweep retries it.
      }
    }
    return { attempted: due.length, fulfilled };
  }

  /**
   * Runs the entitlement grant for an order this call has claimed, and
   * records the outcome on the order. A failure leaves the order 'paid'
   * (the payment WAS captured) with fulfillmentStatus 'failed' — never paid
   * with nothing granted and nothing to retry — and is surfaced as a
   * retryable FulfillmentPendingError.
   */
  private async fulfill(order: IPaymentOrder, source: SettlementReference['source'] | 'sweep'): Promise<void> {
    const orderId = (order._id as Types.ObjectId).toString();
    const claimedAt = order.fulfillmentClaimedAt;
    try {
      await this.grantEntitlement(order);
    } catch (error) {
      const message = String((error as Error)?.message || error).slice(0, 500);
      await PaymentOrder.updateOne(
        { _id: order._id, fulfillmentStatus: 'in_progress', fulfillmentClaimedAt: claimedAt },
        { $set: { fulfillmentStatus: 'failed', fulfillmentError: message } }
      );
      order.fulfillmentStatus = 'failed';
      order.fulfillmentError = message;
      const normalized = error instanceof Error ? error : new Error(message);
      logError('[BillingSettlementService] Entitlement grant failed after payment capture; will be retried', {
        paymentOrderId: orderId,
        source,
        attempts: order.fulfillmentAttempts,
        error: message,
      });
      captureException(normalized, { paymentOrderId: orderId, source });
      throw new FulfillmentPendingError(orderId);
    }
    const fulfilledAt = new Date();
    await PaymentOrder.updateOne(
      { _id: order._id, fulfillmentStatus: 'in_progress', fulfillmentClaimedAt: claimedAt },
      { $set: { fulfillmentStatus: 'fulfilled', fulfilledAt }, $unset: { fulfillmentError: 1 } }
    );
    order.fulfillmentStatus = 'fulfilled';
    order.fulfilledAt = fulfilledAt;
    order.fulfillmentError = undefined;
  }

  private async grantEntitlement(order: IPaymentOrder): Promise<void> {
    const buyerType = order.buyerType ?? 'user';

    if (buyerType === 'user') {
      await this.grantUserEntitlement(order);
      return;
    }

    if (buyerType === 'organization') {
      await this.grantOrganizationEntitlement(order);
      return;
    }

    // Fail closed — an unrecognized buyerType must never silently grant
    // anything, and must never fall through to either entitlement path.
    throw new ApiError(500, `Unknown purchase type (buyerType="${buyerType}")`);
  }

  private async grantUserEntitlement(order: IPaymentOrder): Promise<void> {
    const userId = order.userId.toString();
    const orderId = (order._id as Types.ObjectId).toString();

    if (order.purchaseType === 'subscription') {
      if (!order.planCode) {
        throw new ApiError(500, 'Payment order is missing a plan code');
      }
      // Keyed to the payment order: a retried fulfillment finds the subscription
      // this order already created instead of creating (and granting) another.
      await userSubscriptionService.activatePaidPlan(userId, order.planCode, orderId, order.providerPaymentId);
      return;
    }

    if (order.purchaseType !== 'credit_pack') {
      throw new ApiError(500, `Unknown purchase type for a user order: ${order.purchaseType}`);
    }

    if (!order.creditPackCode) {
      throw new ApiError(500, 'Payment order is missing a credit pack code');
    }
    const pack = await creditPackService.getPackByCode(order.creditPackCode);
    if (!pack) {
      throw new ApiError(500, 'Credit pack not found for payment order');
    }
    await interviewCreditService.addCredits({
      userId,
      amount: pack.credits,
      type: 'PACK_GRANT',
      referenceType: 'pack',
      referenceId: orderId,
      // Tied to the payment order id, not the payment id — stable even if a
      // provider retried payment IDs internally; there is exactly one
      // PaymentOrder per checkout attempt.
      idempotencyKey: `pack-grant:${orderId}`,
      description: `${pack.credits} interview credit(s) — ${pack.name}`,
      // QA-BL-441: system actor, source, transaction reference and reason.
      metadata: systemCreditGrantMetadata({
        actor: 'payment_settlement',
        grantSource: 'credit_pack_payment',
        referenceType: 'payment_order',
        referenceId: orderId,
        reason: `Credit pack purchase settled: ${pack.credits} interview credit(s) — ${pack.name}, payment order ${orderId}`,
      }),
    });
  }

  private async grantOrganizationEntitlement(order: IPaymentOrder): Promise<void> {
    const orderId = (order._id as Types.ObjectId).toString();
    if (!order.organizationId) {
      throw new ApiError(500, 'Organization payment order is missing an organizationId');
    }
    const organizationId = order.organizationId.toString();

    if (order.purchaseType === 'organization_credit_pack') {
      const creditsGranted = order.metadata?.creditsGranted;
      if (typeof creditsGranted !== 'number' || !Number.isInteger(creditsGranted) || creditsGranted <= 0) {
        throw new ApiError(500, 'Organization payment order is missing a valid creditsGranted amount');
      }
      await organizationInterviewCreditService.grantCredits({
        organizationId,
        amount: creditsGranted,
        referenceType: 'payment',
        referenceId: orderId,
        // Tied to the payment order id — exactly one PaymentOrder per
        // checkout attempt, so this can never double-grant on retry/replay.
        idempotencyKey: `org-credit-grant:${orderId}`,
        // QA-BL-284: the ledger line names the plan from the catalog (e.g. "Starter"), never the internal code.
        description: `${creditsGranted} interview credit(s) — ${orgPlanLedgerLabel(order.planCode)}`,
        // QA-BL-441: system actor, source, transaction reference and reason.
        metadata: systemCreditGrantMetadata({
          actor: 'payment_settlement',
          grantSource: 'organization_credit_pack_payment',
          referenceType: 'payment_order',
          referenceId: orderId,
          reason: `Organization credit purchase settled: ${creditsGranted} interview credit(s) — ${orgPlanLedgerLabel(order.planCode)}, payment order ${orderId}`,
        }),
      });
      return;
    }

    if (order.purchaseType === 'organization_subscription') {
      if (!order.planCode) {
        throw new ApiError(500, 'Organization payment order is missing a plan code');
      }
      await organizationSubscriptionService.activateFromPayment(organizationId, order.planCode, order.providerPaymentId, orderId);
      return;
    }

    throw new ApiError(500, `Unknown purchase type for an organization order: ${order.purchaseType}`);
  }

  private async buildResult(order: IPaymentOrder): Promise<SettlementResult> {
    const buyerType = order.buyerType ?? 'user';

    if (buyerType === 'organization') {
      return this.buildOrganizationResult(order);
    }

    return this.buildUserResult(order);
  }

  private async buildUserResult(order: IPaymentOrder): Promise<SettlementResult> {
    const userId = order.userId.toString();

    if (order.purchaseType === 'subscription') {
      const { plan, subscription } = await userSubscriptionService.getSubscriptionDetails(userId);
      const balance = await interviewCreditService.getBalance(userId);
      return {
        paymentOrderId: (order._id as Types.ObjectId).toString(),
        purchaseType: order.purchaseType,
        status: order.status,
        planCode: order.planCode,
        plan: { code: plan.code, name: plan.name },
        subscription: { status: subscription.status, currentPeriodEnd: subscription.currentPeriodEnd },
        credits: { balance },
        fulfillmentStatus: order.fulfillmentStatus,
      };
    }

    const balance = await interviewCreditService.getBalance(userId);
    return {
      paymentOrderId: (order._id as Types.ObjectId).toString(),
      purchaseType: order.purchaseType,
      status: order.status,
      creditPackCode: order.creditPackCode,
      credits: { balance },
      fulfillmentStatus: order.fulfillmentStatus,
    };
  }

  private async buildOrganizationResult(order: IPaymentOrder): Promise<SettlementResult> {
    const organizationId = order.organizationId ? order.organizationId.toString() : undefined;
    const balance = organizationId ? await organizationInterviewCreditService.getBalance(organizationId) : 0;

    if (order.purchaseType === 'organization_subscription' && organizationId) {
      const subscription = await organizationSubscriptionService.getCurrentSubscription(organizationId);
      return {
        paymentOrderId: (order._id as Types.ObjectId).toString(),
        purchaseType: order.purchaseType,
        status: order.status,
        planCode: order.planCode,
        organizationId,
        subscription: subscription ? { status: subscription.status, currentPeriodEnd: subscription.currentPeriodEnd } : undefined,
        credits: { balance },
        fulfillmentStatus: order.fulfillmentStatus,
      };
    }

    return {
      paymentOrderId: (order._id as Types.ObjectId).toString(),
      purchaseType: order.purchaseType,
      status: order.status,
      planCode: order.planCode,
      organizationId,
      credits: { balance },
      fulfillmentStatus: order.fulfillmentStatus,
    };
  }
}

export const billingSettlementService = new BillingSettlementService();
