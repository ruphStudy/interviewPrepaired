/**
 * Phase 2C — local financial reconciliation report (READ-ONLY).
 *
 * Lists what an operator must look at; it never changes anything:
 *  - userBalanceMismatches / organizationBalanceMismatches: the balance
 *    projection differs from the sum of that owner's ledger rows;
 *  - creditOperationsInFlight: balances carrying a QA-BL-120 in-flight mark
 *    (balance changed, ledger row not yet written);
 *  - staleCreditClaims: credit-operation claims still PENDING after
 *    CREDIT_CLAIM_STALE_MS (an interrupted operation; the next retry with the
 *    same key recovers it);
 *  - stalledFulfillments: paid orders whose entitlement grant failed or was
 *    interrupted;
 *  - staleRefundLocks: refunds interrupted after the provider call (reconcile
 *    with the provider, then release via the admin reconcile action);
 *  - pendingRefunds: refunds the provider accepted but has not confirmed;
 *  - refundCreditReviews: confirmed refunds whose purchased credits could not
 *    be removed automatically (consumed, partial refund, transient failure);
 *  - unresolvedPaymentOrders: checkouts still open after `openOrderAgeMs`;
 *  - paidSubscriptionsNotActivated: paid subscription orders that activated
 *    no subscription and are not waiting for a scheduled start (refund needed);
 *  - incompleteContractActivations: active contracts whose entitlement grant
 *    failed or was interrupted (QA-BL-118; retry the activation);
 *  - failedWebhookEvents: payment webhook events that failed processing;
 *  - pendingFinancialAudits: QA-BL-134 Super Admin credit adjustments and
 *    legacy grants whose audit row is still 'pending' after
 *    FINANCIAL_AUDIT_PENDING_STALE_MS (interrupted between the audit row and
 *    the ledger). `ledgerChangeApplied` says whether the ledger holds a row for
 *    the key: true = an applied credit change awaiting its audit finalization
 *    (retry the request with the same key); false = nothing moved.
 *
 * Output contains ids, amounts, statuses and timestamps only — no names,
 * emails, provider secrets or raw payloads.
 *
 * Usage: MONGODB_URI=... node dist/migrations/financialReconciliationReport.js
 */
import mongoose from 'mongoose';
import { PaymentOrder } from '../models/PaymentOrder.model';
import { PaymentWebhookEvent } from '../models/PaymentWebhookEvent.model';
import { InterviewCreditBalance } from '../models/InterviewCreditBalance.model';
import { InterviewCreditLedger } from '../models/InterviewCreditLedger.model';
import { InterviewCreditOperation } from '../models/InterviewCreditOperation.model';
import { OrganizationInterviewCreditBalance } from '../models/OrganizationInterviewCreditBalance.model';
import { OrganizationInterviewCreditLedger } from '../models/OrganizationInterviewCreditLedger.model';
import { OrganizationInterviewCreditOperation } from '../models/OrganizationInterviewCreditOperation.model';
import { OrganizationContract } from '../models/OrganizationContract.model';
import { UserSubscription } from '../models/UserSubscription.model';
import { FinancialAdjustmentAudit } from '../models/FinancialAdjustmentAudit.model';
import { CREDIT_CLAIM_STALE_MS, FINANCIAL_AUDIT_PENDING_STALE_MS, FULFILLMENT_LEASE_MS, REFUND_LOCK_TTL_MS } from '../constants/billing';

export const RECONCILIATION_SECTIONS = [
  'userBalanceMismatches',
  'organizationBalanceMismatches',
  'creditOperationsInFlight',
  'staleCreditClaims',
  'stalledFulfillments',
  'staleRefundLocks',
  'pendingRefunds',
  'refundCreditReviews',
  'unresolvedPaymentOrders',
  'paidSubscriptionsNotActivated',
  'incompleteContractActivations',
  'failedWebhookEvents',
  'pendingFinancialAudits',
] as const;
export type ReconciliationSection = (typeof RECONCILIATION_SECTIONS)[number];

export interface FinancialReconciliationReport {
  generatedAt: string;
  summary: Record<ReconciliationSection, number>;
  items: Record<ReconciliationSection, Record<string, unknown>[]>;
  /** True when any section has findings. */
  attentionRequired: boolean;
}

const id = (value: unknown): string => String(value);

async function balanceMismatches(
  balanceModel: typeof InterviewCreditBalance | typeof OrganizationInterviewCreditBalance,
  ledgerModel: typeof InterviewCreditLedger | typeof OrganizationInterviewCreditLedger,
  ownerField: 'userId' | 'organizationId'
): Promise<Record<string, unknown>[]> {
  const sums = await (ledgerModel as typeof InterviewCreditLedger).aggregate<{ _id: unknown; ledgerSum: number }>([
    { $group: { _id: `$${ownerField}`, ledgerSum: { $sum: '$amount' } } },
  ]);
  const ledgerByOwner = new Map(sums.map((s) => [id(s._id), s.ledgerSum]));
  const balances = await (balanceModel as typeof InterviewCreditBalance).find({}).select(`${ownerField} balance pendingOps`).lean();
  const out: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const b of balances as unknown as Array<Record<string, unknown>>) {
    const owner = id(b[ownerField]);
    seen.add(owner);
    const ledgerSum = ledgerByOwner.get(owner) ?? 0;
    if (ledgerSum !== b.balance) {
      out.push({ [ownerField]: owner, balance: b.balance, ledgerSum, difference: (b.balance as number) - ledgerSum });
    }
  }
  for (const [owner, ledgerSum] of ledgerByOwner) {
    if (!seen.has(owner) && ledgerSum !== 0) out.push({ [ownerField]: owner, balance: 0, ledgerSum, difference: -ledgerSum });
  }
  return out;
}

export async function buildFinancialReconciliationReport(
  options: { now?: Date; openOrderAgeMs?: number; limit?: number } = {}
): Promise<FinancialReconciliationReport> {
  const now = options.now ?? new Date();
  const limit = options.limit ?? 200;
  const openOrderAgeMs = options.openOrderAgeMs ?? 24 * 60 * 60 * 1000;
  const before = (ms: number) => new Date(now.getTime() - ms);

  const items = {} as Record<ReconciliationSection, Record<string, unknown>[]>;

  items.userBalanceMismatches = await balanceMismatches(InterviewCreditBalance, InterviewCreditLedger, 'userId');
  items.organizationBalanceMismatches = await balanceMismatches(OrganizationInterviewCreditBalance, OrganizationInterviewCreditLedger, 'organizationId');

  const inFlightUser = await InterviewCreditBalance.find({ 'pendingOps.0': { $exists: true } }).select('userId balance pendingOps').limit(limit).lean();
  const inFlightOrg = await OrganizationInterviewCreditBalance.find({ 'pendingOps.0': { $exists: true } }).select('organizationId balance pendingOps').limit(limit).lean();
  items.creditOperationsInFlight = [
    ...inFlightUser.map((b) => ({ ledger: 'user', userId: id(b.userId), balance: b.balance, operationIds: b.pendingOps })),
    ...inFlightOrg.map((b) => ({ ledger: 'organization', organizationId: id(b.organizationId), balance: b.balance, operationIds: b.pendingOps })),
  ];

  const staleClaim = { status: 'PENDING' as const, updatedAt: { $lt: before(CREDIT_CLAIM_STALE_MS) } };
  const userClaims = await InterviewCreditOperation.find(staleClaim).limit(limit).lean();
  const orgClaims = await OrganizationInterviewCreditOperation.find(staleClaim).limit(limit).lean();
  items.staleCreditClaims = [
    ...userClaims.map((c) => ({ ledger: 'user', operationId: id(c._id), userId: id(c.userId), idempotencyKey: c.idempotencyKey, type: c.type, since: c.updatedAt })),
    ...orgClaims.map((c) => ({ ledger: 'organization', operationId: id(c._id), organizationId: id(c.organizationId), idempotencyKey: c.idempotencyKey, since: c.updatedAt })),
  ];

  const orderView = 'userId buyerType organizationId purchaseType planCode creditPackCode amountPaise status refundedAmountPaise fulfillmentStatus fulfillmentError createdAt paidAt refundLock refunds metadata';
  const orderRow = (o: Record<string, any>, extra: Record<string, unknown> = {}) => ({
    paymentOrderId: id(o._id),
    buyerType: o.buyerType ?? 'user',
    userId: id(o.userId),
    organizationId: o.organizationId ? id(o.organizationId) : undefined,
    purchaseType: o.purchaseType,
    amountPaise: o.amountPaise,
    status: o.status,
    ...extra,
  });

  const stalled = await PaymentOrder.find({
    status: 'paid',
    $or: [{ fulfillmentStatus: 'failed' }, { fulfillmentStatus: 'in_progress', fulfillmentClaimedAt: { $lt: before(FULFILLMENT_LEASE_MS) } }],
  })
    .select(orderView)
    .limit(limit)
    .lean();
  items.stalledFulfillments = stalled.map((o) => orderRow(o, { fulfillmentStatus: o.fulfillmentStatus, fulfillmentError: o.fulfillmentError }));

  const locks = await PaymentOrder.find({ 'refundLock.acquiredAt': { $lt: before(REFUND_LOCK_TTL_MS) } }).select(orderView).limit(limit).lean();
  items.staleRefundLocks = locks.map((o) => orderRow(o, { lockedSince: o.refundLock?.acquiredAt }));

  const pending = await PaymentOrder.find({ refunds: { $elemMatch: { status: 'pending' } } }).select(orderView).limit(limit).lean();
  items.pendingRefunds = pending.flatMap((o) =>
    (o.refunds || []).filter((r) => r.status === 'pending').map((r) => orderRow(o, { refundId: r.refundId, refundAmountPaise: r.amountPaise, since: r.at }))
  );

  const reviews = await PaymentOrder.find({ 'metadata.creditRefundStatus': { $in: ['manual_review_required', 'removal_failed', 'review_in_progress'] } })
    .select(orderView)
    .limit(limit)
    .lean();
  items.refundCreditReviews = reviews.map((o) =>
    orderRow(o, {
      refundedAmountPaise: o.refundedAmountPaise,
      creditRefundStatus: o.metadata?.creditRefundStatus,
      reason: o.metadata?.creditRefundReason,
      creditShortfall: o.metadata?.creditShortfall,
    })
  );

  const open = await PaymentOrder.find({ status: { $in: ['created', 'provider_created', 'payment_pending'] }, createdAt: { $lt: before(openOrderAgeMs) } })
    .select(orderView)
    .limit(limit)
    .lean();
  items.unresolvedPaymentOrders = open.map((o) => orderRow(o, { createdAt: o.createdAt }));

  const paidSubscriptionOrders = await PaymentOrder.find({ purchaseType: 'subscription', buyerType: { $ne: 'organization' }, status: 'paid', fulfillmentStatus: 'fulfilled' })
    .select(orderView)
    .lean();
  const notActivated: Record<string, unknown>[] = [];
  for (const o of paidSubscriptionOrders) {
    // eslint-disable-next-line no-await-in-loop
    const activated = await UserSubscription.exists({ paymentOrderId: o._id });
    // eslint-disable-next-line no-await-in-loop
    const scheduled = activated ? null : await UserSubscription.exists({ pendingPlanPaymentOrderId: o._id, status: { $in: ['active', 'trial', 'past_due'] } });
    if (!activated && !scheduled) {
      notActivated.push(orderRow(o, { planCode: o.planCode, voided: o.metadata?.scheduledActivationVoided === true }));
      if (notActivated.length >= limit) break;
    }
  }
  items.paidSubscriptionsNotActivated = notActivated;

  const contracts = await OrganizationContract.find({
    status: 'active',
    $or: [{ activationStatus: 'failed' }, { activationStatus: 'in_progress', activationClaimedAt: { $lt: before(FULFILLMENT_LEASE_MS) } }],
  })
    .select('organizationId contractCode activationStatus activationError activationAttempts creditAllowance planCode')
    .limit(limit)
    .lean();
  items.incompleteContractActivations = contracts.map((c) => ({
    contractId: id(c._id),
    organizationId: id(c.organizationId),
    contractCode: c.contractCode,
    activationStatus: c.activationStatus,
    activationAttempts: c.activationAttempts,
    activationError: c.activationError,
  }));

  const webhooks = await PaymentWebhookEvent.find({ processingStatus: 'failed' }).select('eventType providerPaymentId providerOrderId retryable failureReason createdAt').limit(limit).lean();
  items.failedWebhookEvents = webhooks.map((w) => ({
    webhookEventId: id(w._id),
    eventType: w.eventType,
    providerOrderId: w.providerOrderId,
    providerPaymentId: w.providerPaymentId,
    retryable: w.retryable,
    failureReason: w.failureReason,
    receivedAt: w.createdAt,
  }));

  const pendingAudits = await FinancialAdjustmentAudit.find({ status: 'pending', createdAt: { $lt: before(FINANCIAL_AUDIT_PENDING_STALE_MS) } })
    .select('action auditKey organizationId userId requestedCreditChange metadata createdAt')
    .limit(limit)
    .lean();
  const pendingFinancialAudits: Record<string, unknown>[] = [];
  for (const a of pendingAudits) {
    const meta = (a.metadata ?? {}) as Record<string, unknown>;
    const ledgerKey = (a.action === 'organization_credit_adjustment' || a.action === 'user_credit_adjustment' ? meta.ledgerIdempotencyKey : meta.idempotencyKey) as string | undefined;
    // QA-BL-295: a user credit adjustment's ledger is the user's own ledger.
    const applied =
      a.action === 'user_credit_adjustment'
        ? a.userId && ledgerKey
          ? // eslint-disable-next-line no-await-in-loop
            await InterviewCreditLedger.exists({ userId: a.userId, idempotencyKey: ledgerKey, type: 'ADMIN_ADJUSTMENT' })
          : null
        : a.organizationId && ledgerKey
          ? // eslint-disable-next-line no-await-in-loop
            await OrganizationInterviewCreditLedger.exists({ organizationId: a.organizationId, idempotencyKey: ledgerKey })
          : null;
    pendingFinancialAudits.push({
      auditId: id(a._id),
      action: a.action,
      organizationId: a.organizationId ? id(a.organizationId) : undefined,
      userId: a.userId ? id(a.userId) : undefined,
      ledgerIdempotencyKey: ledgerKey,
      requestedCreditChange: a.requestedCreditChange,
      ledgerChangeApplied: !!applied,
      since: a.createdAt,
    });
  }
  items.pendingFinancialAudits = pendingFinancialAudits;

  const summary = {} as Record<ReconciliationSection, number>;
  for (const section of RECONCILIATION_SECTIONS) {
    items[section] = items[section].slice(0, limit);
    summary[section] = items[section].length;
  }
  return {
    generatedAt: now.toISOString(),
    summary,
    items,
    attentionRequired: RECONCILIATION_SECTIONS.some((s) => summary[s] > 0),
  };
}

/* istanbul ignore next -- CLI entry point; the report itself is covered by tests. */
if (require.main === module) {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('MONGODB_URI is required');
    process.exit(1);
  }
  mongoose
    .connect(uri, { autoIndex: false })
    .then(() => buildFinancialReconciliationReport())
    .then((report) => console.log(JSON.stringify(report, null, 2)))
    .catch((error) => {
      console.error('Reconciliation report failed:', error);
      process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
}
