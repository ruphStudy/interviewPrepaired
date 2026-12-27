/**
 * QA Phase 2C — financial integrity fixes:
 *  QA-BL-119 refund lifecycle (pending / processed / failed refunds, duplicates)
 *  QA-BL-072 refund credit reconciliation (full, partial, consumed, never granted, organization packs)
 *  QA-BL-120 recovery of interrupted credit operations (user and organization ledgers)
 *  QA-BL-117 scheduled downgrade to a cheaper paid plan starts only after a confirmed payment
 *  QA-BL-118 recoverable, idempotent contract activation
 *  QA-BL-121 checkout idempotency scoped to the billing owner (+ index migration)
 *  QA-BL-083 provider failures reported as provider errors
 *  Local reconciliation report.
 *
 * MOCKED-PROVIDER COVERAGE: Razorpay is faked at its network boundary only
 * (fakeRazorpay); no real payment, refund or webhook delivery is involved.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createOrganization, createUserWithToken, tokenFor } from '../helpers/factories';
import { ADMIN_BASE, createSuperAdmin } from '../admin/fixtures';
import { installFakeRazorpay, FakeRazorpay, paymentEvent, refundEvent } from './fakeRazorpay';
import { checkoutPack, checkoutPlan, verify, sendRazorpayWebhook, newIdempotencyKey, purchase, CheckoutData } from './flows';
import { OrganizationType } from '../../../src/constants/organization';
import { CREDIT_CLAIM_STALE_MS, FULFILLMENT_LEASE_MS } from '../../../src/constants/billing';
import { PaymentOrder, PERSONAL_IDEMPOTENCY_INDEX_NAME } from '../../../src/models/PaymentOrder.model';
import { InterviewCreditLedger } from '../../../src/models/InterviewCreditLedger.model';
import { InterviewCreditBalance } from '../../../src/models/InterviewCreditBalance.model';
import { InterviewCreditOperation } from '../../../src/models/InterviewCreditOperation.model';
import { OrganizationInterviewCreditBalance } from '../../../src/models/OrganizationInterviewCreditBalance.model';
import { OrganizationInterviewCreditLedger } from '../../../src/models/OrganizationInterviewCreditLedger.model';
import { OrganizationInterviewCreditOperation } from '../../../src/models/OrganizationInterviewCreditOperation.model';
import { OrganizationContract } from '../../../src/models/OrganizationContract.model';
import { OrganizationSubscription } from '../../../src/models/OrganizationSubscription.model';
import { UserSubscription } from '../../../src/models/UserSubscription.model';
import { interviewCreditService } from '../../../src/services/InterviewCreditService';
import { organizationInterviewCreditService } from '../../../src/services/OrganizationInterviewCreditService';
import { billingSettlementService } from '../../../src/services/BillingSettlementService';
import { migratePaymentOrderIdempotencyScope, LEGACY_PAYMENT_ORDER_KEY_INDEX_NAME } from '../../../src/migrations/paymentOrderIdempotencyScope';
import { buildFinancialReconciliationReport } from '../../../src/migrations/financialReconciliationReport';

let rz: FakeRazorpay;
beforeEach(() => {
  rz = installFakeRazorpay();
});
afterEach(() => {
  rz.restore();
  jest.restoreAllMocks();
});

const SMALL_CREDITS = 5;
const balanceOf = async (userId: Types.ObjectId) => (await InterviewCreditBalance.findOne({ userId }))?.balance ?? 0;
const orgBalanceOf = (organizationId: Types.ObjectId) => organizationInterviewCreditService.getBalance(organizationId.toString());
const orderOf = async (id: string) => (await PaymentOrder.findById(id).lean())!;
const removals = (orderId: string) => InterviewCreditLedger.countDocuments({ idempotencyKey: `refund-credit-removal:${orderId}` });
const me = (token: string) => api().get('/api/v1/subscription/me').set(authHeader(token));
const adminRefund = (adminToken: string, orderId: string, body: Record<string, unknown>) =>
  api().post(`${ADMIN_BASE}/payment-orders/${orderId}/refund`).set(authHeader(adminToken)).send(body);
const deliver = async (body: string) => {
  const res = await sendRazorpayWebhook(body, rz.signWebhook(body));
  expect(res.status).toBe(200);
  return res;
};

/** A user with the FREE starter credit (balance 1). */
async function shopper(label: string) {
  const u = await createUserWithToken({ label });
  expect((await me(u.token)).status).toBe(200);
  return u;
}
/** A shopper who bought the SMALL pack (balance 1 + 5). */
async function packBuyer(label: string) {
  const u = await shopper(label);
  const { order, payment } = await purchase(rz, u.token, { pack: 'SMALL' });
  expect(await balanceOf(u.user._id)).toBe(1 + SMALL_CREDITS);
  return { ...u, order, payment };
}
const pendingRefundAs = (refundId: string) => async (params: { paymentId: string; amountPaise?: number }) => ({
  id: refundId,
  paymentId: params.paymentId,
  amountPaise: params.amountPaise ?? rz.payments.get(params.paymentId)!.amountPaise,
  status: 'pending',
});

describe('QA-BL-119 / QA-BL-072 — refund lifecycle and credit reconciliation', () => {
  it('[TC-FIN-REF-010] a pending admin refund reserves its amount but changes nothing else; refund.processed then finalizes it and removes the pack credits once, and a duplicate changes nothing', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const { user, order, payment } = await packBuyer('ref-pending');
    rz.refundPayment.mockImplementationOnce(pendingRefundAs('rfnd_QAp2c010'));

    const res = await adminRefund(adminToken, order.paymentOrderId, { reason: 'customer request' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'paid', pendingRefundPaise: order.amountPaise });
    expect(res.body.data.refundedAmountPaise ?? 0).toBe(0);
    expect(await balanceOf(user._id)).toBe(1 + SMALL_CREDITS);
    expect((await orderOf(order.paymentOrderId)).refunds).toEqual([expect.objectContaining({ refundId: 'rfnd_QAp2c010', status: 'pending' })]);

    // The pending refund already covers the whole payment: nothing more can be refunded.
    const again = await adminRefund(adminToken, order.paymentOrderId, { reason: 'second click' });
    expect(again.status).toBe(400);
    expect(rz.refundPayment).toHaveBeenCalledTimes(1);

    const processed = refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: order.amountPaise, refundId: 'rfnd_QAp2c010' });
    await deliver(processed);
    const stored = await orderOf(order.paymentOrderId);
    expect(stored).toMatchObject({ status: 'refunded', refundedAmountPaise: order.amountPaise });
    expect(stored.refunds).toHaveLength(1);
    expect(stored.refunds![0]).toMatchObject({ refundId: 'rfnd_QAp2c010', status: 'processed' });
    expect(stored.metadata).toMatchObject({ creditRefundStatus: 'removed', creditsRemoved: SMALL_CREDITS });
    expect(await balanceOf(user._id)).toBe(1);

    // A redelivery (different envelope, same refund) changes nothing.
    const redelivered = refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: order.amountPaise, refundId: 'rfnd_QAp2c010', refundAmount: order.amountPaise });
    await deliver(redelivered.replace('"entity":"event"', '"entity":"event","redelivery":1'));
    expect(await orderOf(order.paymentOrderId)).toMatchObject({ status: 'refunded', refundedAmountPaise: order.amountPaise });
    expect(await balanceOf(user._id)).toBe(1);
    expect(await removals(order.paymentOrderId)).toBe(1);
  });

  it('[TC-FIN-REF-011] a pending refund that the provider then reports failed releases its reservation; the order stays paid with its credits, and can be refunded again', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const { user, order, payment } = await packBuyer('ref-pending-failed');
    rz.refundPayment.mockImplementationOnce(pendingRefundAs('rfnd_QAp2c011'));
    expect((await adminRefund(adminToken, order.paymentOrderId, { reason: 'first try' })).status).toBe(200);

    await deliver(refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: 0, refundAmount: order.amountPaise, refundId: 'rfnd_QAp2c011', event: 'refund.failed' }));
    const failed = await orderOf(order.paymentOrderId);
    expect(failed.status).toBe('paid');
    expect(failed.refunds![0]).toMatchObject({ refundId: 'rfnd_QAp2c011', status: 'failed' });
    expect(await balanceOf(user._id)).toBe(1 + SMALL_CREDITS);

    // A late refund.processed for a DIFFERENT refund is the one that counts; the failed one never does.
    const retry = await adminRefund(adminToken, order.paymentOrderId, { reason: 'second try' });
    expect(retry.status).toBe(200);
    expect(retry.body.data).toMatchObject({ status: 'refunded', refundedAmountPaise: order.amountPaise });
    expect(await balanceOf(user._id)).toBe(1);
  });

  it('[TC-FIN-REF-012] a refund the provider rejects outright is a 502 REFUND_FAILED: nothing is refunded, credits stay, the lock is released', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const { user, order } = await packBuyer('ref-rejected');
    rz.refundPayment.mockImplementationOnce(async (params: { paymentId: string }) => ({ id: 'rfnd_QAp2c012', paymentId: params.paymentId, amountPaise: order.amountPaise, status: 'failed' }));

    const res = await adminRefund(adminToken, order.paymentOrderId, { reason: 'rejected' });
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('REFUND_FAILED');
    const stored = await orderOf(order.paymentOrderId);
    expect(stored).toMatchObject({ status: 'paid' });
    expect(stored.refundLock).toBeUndefined();
    expect(stored.refunds![0]).toMatchObject({ status: 'failed' });
    expect(await balanceOf(user._id)).toBe(1 + SMALL_CREDITS);
  });

  it('[TC-FIN-REF-013] a provider refund error (network/gateway) is a 502 PAYMENT_PROVIDER_ERROR without the provider text; the lock is released and a retry works (QA-BL-083)', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const { order } = await packBuyer('ref-provider-down');
    rz.refundPayment.mockRejectedValueOnce(new Error('QA gateway detail 91ce'));

    const res = await adminRefund(adminToken, order.paymentOrderId, { reason: 'provider down' });
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('PAYMENT_PROVIDER_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('91ce');
    expect((await orderOf(order.paymentOrderId)).refundLock).toBeUndefined();
    expect((await adminRefund(adminToken, order.paymentOrderId, { reason: 'retry' })).status).toBe(200);
  });

  it('[TC-FIN-REF-014] refund.created (a refund made outside the admin screen) reserves its amount: a refund above the rest is refused before the provider is called', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const { user, order, payment } = await packBuyer('ref-created');
    await deliver(refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: 10000, refundAmount: 10000, refundId: 'rfnd_QAp2c014', event: 'refund.created' }));
    expect((await orderOf(order.paymentOrderId)).status).toBe('paid');

    const over = await adminRefund(adminToken, order.paymentOrderId, { amountPaise: order.amountPaise - 10000 + 1, reason: 'too much' });
    expect(over.status).toBe(400);
    expect(rz.refundPayment).not.toHaveBeenCalled();
    expect(await balanceOf(user._id)).toBe(1 + SMALL_CREDITS);
  });

  it('[TC-FIN-REF-015] a webhook full refund of a pack whose credits were partly used never goes negative and never takes later credits: flagged for manual review with the shortfall', async () => {
    const { user, order, payment } = await packBuyer('ref-consumed');
    await interviewCreditService.consumeCredits({ userId: user._id.toString(), amount: 3 }); // 6 -> 3

    await deliver(refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: order.amountPaise, refundId: 'rfnd_QAp2c015' }));
    expect(await balanceOf(user._id)).toBe(3);
    expect((await orderOf(order.paymentOrderId)).metadata).toMatchObject({
      creditRefundStatus: 'manual_review_required',
      creditRefundReason: 'insufficient_balance',
      creditShortfall: SMALL_CREDITS - 3,
    });

    // The user later receives unrelated credits; a redelivered event must not take them.
    await interviewCreditService.adjustCredits({ userId: user._id.toString(), amount: 10, reason: 'QA unrelated grant' });
    await deliver(refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: order.amountPaise, refundAmount: order.amountPaise, refundId: 'rfnd_QAp2c015' }).replace('"entity":"event"', '"entity":"event","redelivery":2'));
    expect(await balanceOf(user._id)).toBe(13);
    expect(await removals(order.paymentOrderId)).toBe(0);
  });

  it('[TC-FIN-REF-016] partial refunds remove no credits automatically (flagged partial_refund); the refund that completes the payment removes the pack credits once', async () => {
    const { user, order, payment } = await packBuyer('ref-partial-credits');
    const part = 9900;
    await deliver(refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: part, refundAmount: part, refundId: 'rfnd_QAp2c016a' }));
    expect(await orderOf(order.paymentOrderId)).toMatchObject({ status: 'partially_refunded', refundedAmountPaise: part, metadata: expect.objectContaining({ creditRefundStatus: 'manual_review_required', creditRefundReason: 'partial_refund' }) });
    expect(await balanceOf(user._id)).toBe(1 + SMALL_CREDITS);

    await deliver(refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: order.amountPaise, refundAmount: order.amountPaise - part, refundId: 'rfnd_QAp2c016b' }));
    expect(await orderOf(order.paymentOrderId)).toMatchObject({ status: 'refunded', refundedAmountPaise: order.amountPaise, metadata: expect.objectContaining({ creditRefundStatus: 'removed' }) });
    expect(await balanceOf(user._id)).toBe(1);
    expect(await removals(order.paymentOrderId)).toBe(1);
  });

  it('[TC-FIN-REF-017] a full refund of a pack whose credits were never granted (fulfillment failed) removes nothing — no unrelated credits are taken', async () => {
    const { user, token } = await shopper('ref-not-granted');
    const checkout = (await checkoutPack(token, 'SMALL')).body.data as CheckoutData;
    const payment = rz.pay(checkout.providerOrderId);
    jest.spyOn(interviewCreditService, 'addCredits').mockRejectedValue(new Error('simulated ledger outage'));
    expect((await verify(token, checkout, payment.id, rz.signPayment(checkout.providerOrderId, payment.id))).status).toBe(503);
    jest.restoreAllMocks();
    rz.restore();
    rz = installFakeRazorpay();
    rz.payments.set(payment.id, payment);
    expect((await orderOf(checkout.paymentOrderId)).fulfillmentStatus).toBe('failed');

    await deliver(refundEvent({ id: payment.id, amountPaise: checkout.amountPaise, amountRefunded: checkout.amountPaise, refundId: 'rfnd_QAp2c017' }));
    expect(await orderOf(checkout.paymentOrderId)).toMatchObject({ status: 'refunded', metadata: expect.objectContaining({ creditRefundStatus: 'not_granted' }) });
    expect(await balanceOf(user._id)).toBe(1);
    // A refunded order is never fulfilled afterwards.
    await billingSettlementService.retryStalledFulfillments();
    expect(await balanceOf(user._id)).toBe(1);
  });

  it('[TC-FIN-REF-018] an organization credit purchase fully refunded by webhook removes exactly the granted organization credits, once', async () => {
    const { organization, owner } = await createOrganization({ type: OrganizationType.INSTITUTE });
    const ownerToken = await tokenFor(owner);
    expect((await me(ownerToken)).status).toBe(200);
    const co = await api()
      .post(`/api/v1/organizations/${organization._id}/billing/checkout/credits`)
      .set(authHeader(ownerToken))
      .send({ planCode: 'STARTER', idempotencyKey: newIdempotencyKey() });
    expect(co.status).toBe(200);
    const order = co.body.data as CheckoutData;
    const payment = rz.pay(order.providerOrderId);
    expect((await verify(ownerToken, order, payment.id, rz.signPayment(order.providerOrderId, payment.id))).status).toBe(200);
    const granted = (await orderOf(order.paymentOrderId)).metadata!.creditsGranted as number;
    expect(await orgBalanceOf(organization._id)).toBe(granted);

    const body = refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: order.amountPaise, refundId: 'rfnd_QAp2c018' });
    await deliver(body);
    await deliver(body.replace('"entity":"event"', '"entity":"event","redelivery":3'));
    expect(await orgBalanceOf(organization._id)).toBe(0);
    expect(await OrganizationInterviewCreditLedger.countDocuments({ organizationId: organization._id, idempotencyKey: `org-refund-credit-removal:${order.paymentOrderId}` })).toBe(1);
  });
});

describe('QA-BL-120 — interrupted credit operations are recovered without changing the balance twice', () => {
  const longAgo = () => new Date(Date.now() - CREDIT_CLAIM_STALE_MS - 60_000);

  it('[TC-FIN-CRD-010] user ledger: a claim interrupted AFTER its balance change (in-flight mark, no ledger row) is completed by the retry with its ledger row — the balance is not changed again', async () => {
    const { user } = await shopper('crd-after-balance');
    const userId = user._id.toString();
    const claim = await InterviewCreditOperation.create({
      userId,
      idempotencyKey: 'grant-crashed-after-balance',
      type: 'ADMIN_ADJUSTMENT',
      status: 'PENDING',
      payload: { type: 'ADMIN_ADJUSTMENT', amount: 4, description: 'QA crashed grant', referenceType: 'admin' },
    });
    // Exactly what the crashed process left: the balance change and its mark, nothing else.
    await InterviewCreditBalance.updateOne({ userId }, { $inc: { balance: 4 }, $push: { pendingOps: String(claim._id) } });
    await InterviewCreditOperation.collection.updateOne({ _id: claim._id }, { $set: { updatedAt: longAgo() } });

    const row = await interviewCreditService.addCredits({ userId, amount: 4, type: 'ADMIN_ADJUSTMENT', idempotencyKey: 'grant-crashed-after-balance' });
    expect(row).toMatchObject({ amount: 4, balanceAfter: 5, metadata: expect.objectContaining({ recoveredFromInterruptedOperation: true }) });
    expect(await balanceOf(user._id)).toBe(5);
    expect((await InterviewCreditBalance.findOne({ userId }).lean())!.pendingOps).toEqual([]);
    expect(await InterviewCreditOperation.findById(claim._id).lean()).toMatchObject({ status: 'COMPLETED', ledgerTransactionId: row._id });

    // Further retries return the same row.
    const again = await interviewCreditService.addCredits({ userId, amount: 4, type: 'ADMIN_ADJUSTMENT', idempotencyKey: 'grant-crashed-after-balance' });
    expect(String(again._id)).toBe(String(row._id));
    expect(await balanceOf(user._id)).toBe(5);
  });

  it('[TC-FIN-CRD-011] user ledger: a claim interrupted BEFORE its balance change is taken over and applied exactly once', async () => {
    const { user } = await shopper('crd-before-balance');
    const userId = user._id.toString();
    await InterviewCreditOperation.collection.insertOne({
      userId: user._id,
      idempotencyKey: 'consume-crashed-before-balance',
      type: 'CONSUME',
      status: 'PENDING',
      createdAt: longAgo(),
      updatedAt: longAgo(),
    });
    await interviewCreditService.consumeCredits({ userId, amount: 1, idempotencyKey: 'consume-crashed-before-balance' });
    await interviewCreditService.consumeCredits({ userId, amount: 1, idempotencyKey: 'consume-crashed-before-balance' });
    expect(await balanceOf(user._id)).toBe(0);
    expect(await InterviewCreditLedger.countDocuments({ userId, idempotencyKey: 'consume-crashed-before-balance' })).toBe(1);
  });

  it('[TC-FIN-CRD-012] user ledger: a claim interrupted after its ledger row was written is just marked completed', async () => {
    const { user } = await shopper('crd-after-ledger');
    const userId = user._id.toString();
    const row = await interviewCreditService.addCredits({ userId, amount: 2, type: 'ADMIN_ADJUSTMENT', idempotencyKey: 'grant-done' });
    await InterviewCreditOperation.collection.updateOne({ userId: user._id, idempotencyKey: 'grant-done' }, { $set: { status: 'PENDING', updatedAt: longAgo() }, $unset: { ledgerTransactionId: '' } });
    const again = await interviewCreditService.addCredits({ userId, amount: 2, type: 'ADMIN_ADJUSTMENT', idempotencyKey: 'grant-done' });
    expect(String(again._id)).toBe(String(row._id));
    expect(await balanceOf(user._id)).toBe(3);
  });

  it('[TC-FIN-CRD-013] organization ledger: 5 concurrent retries of an interrupted grant (balance changed, no ledger row) complete it once — balance unchanged, one ledger row', async () => {
    const { organization } = await createOrganization({ type: OrganizationType.INSTITUTE });
    const organizationId = organization._id.toString();
    const claim = await OrganizationInterviewCreditOperation.create({
      organizationId,
      idempotencyKey: 'org-grant-crashed',
      status: 'PENDING',
      payload: { type: 'GRANT', amount: 7, description: 'QA crashed org grant' },
    });
    await OrganizationInterviewCreditBalance.create({ organizationId, balance: 7, pendingOps: [String(claim._id)] });
    await OrganizationInterviewCreditOperation.collection.updateOne({ _id: claim._id }, { $set: { updatedAt: longAgo() } });

    const results = await Promise.allSettled(
      [1, 2, 3, 4, 5].map(() => organizationInterviewCreditService.grantCredits({ organizationId, amount: 7, idempotencyKey: 'org-grant-crashed', description: 'retry' }))
    );
    const ok = results.filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ _id: unknown }>[];
    expect(ok.length).toBeGreaterThanOrEqual(1);
    for (const r of results) if (r.status === 'rejected') expect((r.reason as { statusCode?: number }).statusCode).toBe(409);
    expect(new Set(ok.map((r) => String(r.value._id))).size).toBe(1);
    expect(await orgBalanceOf(organization._id)).toBe(7);
    expect(await OrganizationInterviewCreditLedger.countDocuments({ organizationId, idempotencyKey: 'org-grant-crashed' })).toBe(1);
    expect((await OrganizationInterviewCreditBalance.findOne({ organizationId }).lean())!.pendingOps).toEqual([]);
  });

  it('[TC-FIN-CRD-014] a claim that is PENDING but recent (a live operation) is never taken over: the duplicate gets 409 and the balance is untouched', async () => {
    const { organization } = await createOrganization({ type: OrganizationType.INSTITUTE });
    const organizationId = organization._id.toString();
    await OrganizationInterviewCreditOperation.create({ organizationId, idempotencyKey: 'org-live', status: 'PENDING' });
    await expect(organizationInterviewCreditService.grantCredits({ organizationId, amount: 3, idempotencyKey: 'org-live', description: 'dup' })).rejects.toMatchObject({ statusCode: 409 });
    expect(await orgBalanceOf(organization._id)).toBe(0);
  });

  it('[TC-FIN-CRD-015] the in-flight mark is cleared on every normal path: success, insufficient balance, and a failed ledger write (which is reversed)', async () => {
    const { user } = await shopper('crd-marks');
    const userId = user._id.toString();
    await interviewCreditService.addCredits({ userId, amount: 2, type: 'ADMIN_ADJUSTMENT', idempotencyKey: 'mark-ok' });
    await expect(interviewCreditService.consumeCredits({ userId, amount: 50, idempotencyKey: 'mark-insufficient' })).rejects.toMatchObject({ statusCode: 402, code: 'INSUFFICIENT_INTERVIEW_CREDITS' }); // QA-BL-317: was 400
    jest.spyOn(InterviewCreditLedger, 'create').mockRejectedValueOnce(new Error('simulated ledger write failure') as never);
    await expect(interviewCreditService.addCredits({ userId, amount: 5, type: 'ADMIN_ADJUSTMENT', idempotencyKey: 'mark-ledger-fail' })).rejects.toThrow('simulated');
    expect(await balanceOf(user._id)).toBe(3);
    expect((await InterviewCreditBalance.findOne({ userId }).lean())!.pendingOps ?? []).toEqual([]);
  });
});

describe('QA-BL-117 — a scheduled downgrade to a cheaper paid plan starts only after a confirmed payment', () => {
  const endPeriod = (userId: Types.ObjectId) =>
    UserSubscription.updateOne({ userId, status: 'active' }, { $set: { currentPeriodEnd: new Date(Date.now() - 60_000) } });
  const basicGrants = (userId: Types.ObjectId) => InterviewCreditLedger.countDocuments({ userId, type: 'PLAN_GRANT', amount: 4 });
  async function premiumWithBasicScheduled(label: string) {
    const u = await shopper(label);
    await purchase(rz, u.token, { plan: 'PREMIUM' });
    expect((await api().post('/api/v1/billing/subscription/downgrade').set(authHeader(u.token)).send({ planCode: 'BASIC' })).status).toBe(200);
    return u;
  }

  it('[TC-FIN-SUB-010] paying for the scheduled plan during the current period keeps the paid plan until it ends; the cheaper plan and its credits start at the boundary, once', async () => {
    const { user, token } = await premiumWithBasicScheduled('dg-paid');
    const { order } = await purchase(rz, token, { plan: 'BASIC' });
    const during = await me(token);
    expect(during.body.data.plan.code).toBe('PREMIUM');
    expect(await basicGrants(user._id)).toBe(0);
    expect(String((await UserSubscription.findOne({ userId: user._id, status: 'active' }).lean())!.pendingPlanPaymentOrderId)).toBe(order.paymentOrderId);

    // Already paid: no second checkout, no cancelling or replacing the paid schedule.
    expect((await checkoutPlan(token, 'BASIC')).status).toBe(400);
    expect((await api().post('/api/v1/billing/subscription/downgrade/cancel').set(authHeader(token))).status).toBe(409);
    expect((await api().post('/api/v1/billing/subscription/downgrade').set(authHeader(token)).send({ planCode: 'FREE' })).status).toBe(409);

    await endPeriod(user._id);
    const [a, b] = await Promise.all([me(token), me(token)]);
    for (const r of [a, b]) expect(r.status).toBe(200);
    expect((await me(token)).body.data).toMatchObject({ plan: { code: 'BASIC' }, subscription: { status: 'active' } });
    expect(await UserSubscription.countDocuments({ userId: user._id, planCode: 'BASIC' })).toBe(1);
    expect(String((await UserSubscription.findOne({ userId: user._id, planCode: 'BASIC' }).lean())!.paymentOrderId)).toBe(order.paymentOrderId);
    expect(await basicGrants(user._id)).toBe(1);
    expect(await UserSubscription.countDocuments({ userId: user._id, planCode: 'PREMIUM', status: 'expired' })).toBe(1);
  });

  it('[TC-FIN-SUB-011] an unsuccessful payment for the scheduled plan changes nothing: at the boundary the plan expires to FREE without plan credits', async () => {
    const { user, token } = await premiumWithBasicScheduled('dg-failed');
    const order = (await checkoutPlan(token, 'BASIC')).body.data as CheckoutData;
    await deliver(paymentEvent('payment.failed', { id: 'pay_QAdgFailed', orderId: order.providerOrderId, amountPaise: order.amountPaise }));
    await endPeriod(user._id);
    expect((await me(token)).body.data.plan.code).toBe('FREE');
    expect(await basicGrants(user._id)).toBe(0);
  });

  it('[TC-FIN-SUB-012] a payment confirmed after the period ended activates the cheaper plan immediately with its credits, once (delayed payment, duplicate confirmation)', async () => {
    const { user, token } = await premiumWithBasicScheduled('dg-late');
    const order = (await checkoutPlan(token, 'BASIC')).body.data as CheckoutData;
    await endPeriod(user._id);
    expect((await me(token)).body.data.plan.code).toBe('FREE');

    const payment = rz.pay(order.providerOrderId);
    expect((await verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id))).status).toBe(200);
    await deliver(paymentEvent('payment.captured', { id: payment.id, orderId: order.providerOrderId, amountPaise: order.amountPaise }));
    expect((await me(token)).body.data.plan.code).toBe('BASIC');
    expect(await basicGrants(user._id)).toBe(1);
    expect(await UserSubscription.countDocuments({ userId: user._id, status: 'active' })).toBe(1);
  });

  it('[TC-FIN-SUB-013] a scheduled downgrade to FREE needs no payment: at the boundary the user is on FREE', async () => {
    const u = await shopper('dg-free');
    await purchase(rz, u.token, { plan: 'PRO' });
    expect((await api().post('/api/v1/billing/subscription/downgrade').set(authHeader(u.token)).send({ planCode: 'FREE' })).status).toBe(200);
    await endPeriod(u.user._id);
    expect((await me(u.token)).body.data.plan.code).toBe('FREE');
    expect(await PaymentOrder.countDocuments({ userId: u.user._id, planCode: 'FREE' })).toBe(0);
  });
});

describe('QA-BL-118 — contract activation is recoverable and idempotent', () => {
  async function contractFor(creditAllowance: number, planCode?: string) {
    const { token } = await createSuperAdmin();
    const { organization } = await createOrganization({ type: OrganizationType.COMPANY });
    const base = `${ADMIN_BASE}/organizations/${organization._id}/contracts`;
    const created = await api().post(base).set(authHeader(token)).send({ startDate: '2027-01-01T00:00:00.000Z', endDate: '2027-12-31T00:00:00.000Z', billingModel: 'prepaid', creditAllowance, planCode });
    expect(created.status).toBe(201);
    const activate = () => api().post(`${base}/${created.body.data.id}/activate`).set(authHeader(token));
    return { organization, contractId: created.body.data.id as string, activate };
  }

  it('[TC-FIN-CON-010] a failed grant leaves the contract active with activationStatus failed (503 CONTRACT_ACTIVATION_INCOMPLETE); the retry grants credits and plan once; a further call is 409', async () => {
    const { organization, contractId, activate } = await contractFor(30, 'COMPANY_PRO');
    jest.spyOn(organizationInterviewCreditService, 'grantCredits').mockRejectedValueOnce(new Error('simulated ledger outage'));
    const first = await activate();
    expect(first.status).toBe(503);
    expect(first.body.code).toBe('CONTRACT_ACTIVATION_INCOMPLETE');
    expect(await OrganizationContract.findById(contractId).lean()).toMatchObject({ status: 'active', activationStatus: 'failed' });

    const retry = await activate();
    expect(retry.status).toBe(200);
    expect(await OrganizationContract.findById(contractId).lean()).toMatchObject({ status: 'active', activationStatus: 'completed', activationAttempts: 2 });
    expect(await orgBalanceOf(organization._id)).toBe(30);
    expect(await OrganizationSubscription.countDocuments({ organizationId: organization._id, planCode: 'COMPANY_PRO', status: 'active' })).toBe(1);

    const third = await activate();
    expect(third.status).toBe(409);
    expect(third.body.code).toBe('CONTRACT_ALREADY_ACTIVE');
    expect(await orgBalanceOf(organization._id)).toBe(30);
  });

  it('[TC-FIN-CON-011] an activation interrupted mid-grant (stale in_progress) is resumed once; a recent in_progress is not taken over', async () => {
    const { organization, contractId, activate } = await contractFor(12);
    await OrganizationContract.updateOne({ _id: contractId }, { $set: { status: 'active', activatedAt: new Date(), activationStatus: 'in_progress', activationClaimedAt: new Date() } });
    const busy = await activate();
    expect(busy.status).toBe(409);
    expect(await orgBalanceOf(organization._id)).toBe(0);

    await OrganizationContract.updateOne({ _id: contractId }, { $set: { activationClaimedAt: new Date(Date.now() - FULFILLMENT_LEASE_MS - 60_000) } });
    const results = await Promise.all([activate(), activate(), activate()]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 200)) expect(r.status).toBe(409);
    expect(await orgBalanceOf(organization._id)).toBe(12);
    expect(await OrganizationContract.findById(contractId).lean()).toMatchObject({ activationStatus: 'completed' });
  });

  it('[TC-FIN-CON-012] concurrent first activations of a draft contract grant once', async () => {
    const { organization, activate } = await contractFor(9);
    const results = await Promise.all([activate(), activate(), activate()]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await orgBalanceOf(organization._id)).toBe(9);
  });
});

describe('QA-BL-121 — checkout idempotency is scoped to the billing owner', () => {
  it('[TC-FIN-KEY-010] one key used by the same person for an organization and then a personal checkout gives two separate orders; each repeat returns its own order', async () => {
    const { organization, owner } = await createOrganization({ type: OrganizationType.INSTITUTE });
    const ownerToken = await tokenFor(owner);
    expect((await me(ownerToken)).status).toBe(200);
    const key = newIdempotencyKey();
    const orgCheckout = () => api().post(`/api/v1/organizations/${organization._id}/billing/checkout/credits`).set(authHeader(ownerToken)).send({ planCode: 'STARTER', idempotencyKey: key });

    const org1 = await orgCheckout();
    expect(org1.status).toBe(200);
    const personal1 = await checkoutPack(ownerToken, 'SMALL', key);
    expect(personal1.status).toBe(200);
    expect(personal1.body.data.paymentOrderId).not.toBe(org1.body.data.paymentOrderId);

    expect((await checkoutPack(ownerToken, 'SMALL', key)).body.data.paymentOrderId).toBe(personal1.body.data.paymentOrderId);
    expect((await orgCheckout()).body.data.paymentOrderId).toBe(org1.body.data.paymentOrderId);
    expect(await PaymentOrder.countDocuments({ idempotencyKey: key })).toBe(2);
  });

  it('[TC-FIN-KEY-011] duplicate-payment protection holds: 5 concurrent personal checkouts with one key create one order; another user with the same key gets their own', async () => {
    const a = await shopper('key-a');
    const b = await shopper('key-b');
    const key = newIdempotencyKey();
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => checkoutPack(a.token, 'SMALL', key)));
    for (const r of results) expect([200, 409]).toContain(r.status);
    expect(new Set(results.filter((r) => r.status === 200).map((r) => r.body.data.paymentOrderId)).size).toBe(1);
    expect(await PaymentOrder.countDocuments({ userId: a.user._id, idempotencyKey: key })).toBe(1);
    const other = await checkoutPack(b.token, 'SMALL', key);
    expect(other.status).toBe(200);
    expect(await PaymentOrder.countDocuments({ idempotencyKey: key })).toBe(2);
  });
});

describe('paymentOrderIdempotencyScope migration (QA-BL-121)', () => {
  const orders = PaymentOrder.collection;
  const names = async () => (await orders.indexes()).map((i) => i.name as string);
  const legacyRow = (extra: Record<string, unknown> = {}) => ({
    userId: new Types.ObjectId(),
    purchaseType: 'credit_pack',
    creditPackCode: 'SMALL',
    amountPaise: 39900,
    currency: 'INR',
    provider: 'razorpay',
    status: 'paid',
    idempotencyKey: `legacy-${new Types.ObjectId().toString()}`,
    receiptReference: `rcpt_${new Types.ObjectId().toString()}`,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...extra,
  });
  /** Each migration case starts from its own representative rows on the legacy index (earlier cases in this file used the new scoping). */
  const restoreLegacy = async () => {
    await PaymentOrder.init();
    await orders.deleteMany({});
    if ((await names()).includes(PERSONAL_IDEMPOTENCY_INDEX_NAME)) await orders.dropIndex(PERSONAL_IDEMPOTENCY_INDEX_NAME);
    if (!(await names()).includes(LEGACY_PAYMENT_ORDER_KEY_INDEX_NAME)) await orders.createIndex({ userId: 1, idempotencyKey: 1 }, { unique: true, name: LEGACY_PAYMENT_ORDER_KEY_INDEX_NAME });
  };

  it('[TC-MIG-KEY-001] a dry run on the legacy index reports the plan and changes nothing', async () => {
    await restoreLegacy();
    await orders.insertMany([legacyRow(), legacyRow(), legacyRow({ buyerType: 'user' })]);
    const before = { docs: await orders.find({}).sort({ _id: 1 }).toArray(), idx: await names() };
    const report = await migratePaymentOrderIdempotencyScope();
    expect(report).toMatchObject({ apply: false, legacyIndexPresent: true, scopedIndexPresent: false, ordersMissingBuyerType: 2, unclassifiableOrders: 0 });
    expect(report.actions).toEqual(["backfill buyerType 'user' on 2 legacy order(s)", `create ${PERSONAL_IDEMPOTENCY_INDEX_NAME}`, `drop ${LEGACY_PAYMENT_ORDER_KEY_INDEX_NAME}`]);
    expect({ docs: await orders.find({}).sort({ _id: 1 }).toArray(), idx: await names() }).toEqual(before);
  });

  it('[TC-MIG-KEY-002] apply backfills buyerType, builds the scoped index before dropping the legacy one, and a re-run has nothing to do', async () => {
    await restoreLegacy();
    await orders.insertOne(legacyRow());
    const createSpy = jest.spyOn(orders, 'createIndex');
    const dropSpy = jest.spyOn(orders, 'dropIndex');
    const report = await migratePaymentOrderIdempotencyScope({ apply: true });
    expect(createSpy.mock.invocationCallOrder[0]).toBeLessThan(dropSpy.mock.invocationCallOrder[0]);
    expect(report.apply).toBe(true);
    expect(await orders.countDocuments({ buyerType: { $exists: false } })).toBe(0);
    const idx = await names();
    expect(idx).toContain(PERSONAL_IDEMPOTENCY_INDEX_NAME);
    expect(idx).not.toContain(LEGACY_PAYMENT_ORDER_KEY_INDEX_NAME);
    expect((await migratePaymentOrderIdempotencyScope({ apply: true })).actions).toEqual(['nothing to do']);
  });

  it('[TC-MIG-KEY-003] after migration the same person can use one key for a personal and an organization order, while personal keys stay unique', async () => {
    await migratePaymentOrderIdempotencyScope({ apply: true });
    const userId = new Types.ObjectId();
    await orders.insertOne(legacyRow({ userId, idempotencyKey: 'shared-key', buyerType: 'user' }));
    await orders.insertOne(legacyRow({ userId, idempotencyKey: 'shared-key', buyerType: 'organization', organizationId: new Types.ObjectId() }));
    await expect(orders.insertOne(legacyRow({ userId, idempotencyKey: 'shared-key', buyerType: 'user' }))).rejects.toMatchObject({ code: 11000 });
  });

  it('[TC-MIG-KEY-004] an order with an organizationId but no buyerType aborts the migration without any change', async () => {
    await restoreLegacy();
    await orders.insertOne(legacyRow({ organizationId: new Types.ObjectId() }));
    const before = await names();
    const report = await migratePaymentOrderIdempotencyScope({ apply: true });
    expect(report.unclassifiableOrders).toBe(1);
    expect(report.actions[0]).toMatch(/^abort:/);
    expect(await names()).toEqual(before);
    await orders.deleteMany({ buyerType: { $exists: false } });
    await migratePaymentOrderIdempotencyScope({ apply: true });
  });
});

describe('Local financial reconciliation report', () => {
  it('[TC-FIN-REC-010] reports balance/ledger mismatches, in-flight and stale credit operations, stalled grants, pending refunds, refund credit reviews and incomplete contract activations — and changes nothing', async () => {
    const { user } = await shopper('rec-user');
    await InterviewCreditBalance.updateOne({ userId: user._id }, { $inc: { balance: 2 } }); // drift: balance without ledger
    const stale = await InterviewCreditOperation.create({ userId: user._id, idempotencyKey: 'rec-stale', type: 'CONSUME', status: 'PENDING' });
    await InterviewCreditOperation.collection.updateOne({ _id: stale._id }, { $set: { updatedAt: new Date(Date.now() - CREDIT_CLAIM_STALE_MS - 1000) } });
    await InterviewCreditBalance.updateOne({ userId: user._id }, { $push: { pendingOps: String(stale._id) } });

    const { order: pendingOrder } = await purchase(rz, (await shopper('rec-pending')).token, { pack: 'SMALL' });
    await PaymentOrder.updateOne({ _id: pendingOrder.paymentOrderId }, { $push: { refunds: { refundId: 'rfnd_QArec', amountPaise: 100, status: 'pending', source: 'webhook', at: new Date() } } });
    const { order: stalled } = await purchase(rz, (await shopper('rec-stalled')).token, { pack: 'SMALL' });
    await PaymentOrder.updateOne({ _id: stalled.paymentOrderId }, { $set: { fulfillmentStatus: 'failed', 'metadata.creditRefundStatus': 'manual_review_required' } });
    const { organization } = await createOrganization();
    await OrganizationContract.create({ organizationId: organization._id, contractCode: 'QA-REC-1', status: 'active', activationStatus: 'failed', startDate: new Date(), billingModel: 'prepaid', createdByAdminUserId: user._id });

    const snapshot = async () => ({ orders: await PaymentOrder.find({}).sort({ _id: 1 }).lean(), balances: await InterviewCreditBalance.find({}).sort({ _id: 1 }).lean() });
    const before = await snapshot();
    const report = await buildFinancialReconciliationReport();
    expect(await snapshot()).toEqual(before);

    expect(report.attentionRequired).toBe(true);
    expect(report.items.userBalanceMismatches).toEqual(expect.arrayContaining([expect.objectContaining({ userId: user._id.toString(), difference: 2 })]));
    expect(report.items.creditOperationsInFlight).toEqual(expect.arrayContaining([expect.objectContaining({ userId: user._id.toString(), operationIds: [String(stale._id)] })]));
    expect(report.items.staleCreditClaims).toEqual(expect.arrayContaining([expect.objectContaining({ idempotencyKey: 'rec-stale' })]));
    expect(report.items.pendingRefunds).toEqual(expect.arrayContaining([expect.objectContaining({ paymentOrderId: pendingOrder.paymentOrderId, refundId: 'rfnd_QArec' })]));
    expect(report.items.stalledFulfillments).toEqual(expect.arrayContaining([expect.objectContaining({ paymentOrderId: stalled.paymentOrderId })]));
    expect(report.items.refundCreditReviews).toEqual(expect.arrayContaining([expect.objectContaining({ paymentOrderId: stalled.paymentOrderId })]));
    expect(report.items.incompleteContractActivations).toEqual(expect.arrayContaining([expect.objectContaining({ contractCode: 'QA-REC-1' })]));
    // No personal data in the report.
    expect(JSON.stringify(report)).not.toContain('@');
  });
});
