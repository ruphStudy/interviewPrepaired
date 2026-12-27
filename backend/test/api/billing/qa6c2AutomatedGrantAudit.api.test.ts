/**
 * QA-6C2 — QA-BL-441 (approved policy): every automated interview-credit grant (contract activation, payment
 * settlement of user and organization credit packs, subscription plan grants, automatic refunds) is audited on its
 * ledger row (metadata.grantAudit) with a fixed system actor (never a user id), the grant source, the transaction
 * reference and a reason, and is idempotent on its transaction reference: a replayed verification/webhook, a repeated
 * or resumed contract activation and a repeated plan grant add neither credits nor a second audited row.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { createOrganization, createUserWithToken, authHeader } from '../helpers/factories';
import { installFakeRazorpay, FakeRazorpay, paymentEvent } from './fakeRazorpay';
import { purchase, sendRazorpayWebhook, verify as verifyUser } from './flows';
import { installFakePaymentGateway, FakePaymentGateway, orgWithStaff, orgUrl, as, idemKey } from '../organizations/fixtures';
import { ADMIN_BASE, createSuperAdmin } from '../admin/fixtures';
import { InterviewCreditLedger } from '../../../src/models/InterviewCreditLedger.model';
import { InterviewCreditBalance } from '../../../src/models/InterviewCreditBalance.model';
import { OrganizationInterviewCreditLedger } from '../../../src/models/OrganizationInterviewCreditLedger.model';
import { FinancialAdjustmentAudit } from '../../../src/models/FinancialAdjustmentAudit.model';
import { UserSubscription } from '../../../src/models/UserSubscription.model';
import { OrganizationType } from '../../../src/constants/organization';
import { systemCreditGrantMetadata } from '../../../src/constants/creditGrantAudit';
import { interviewCreditService } from '../../../src/services/InterviewCreditService';
import { organizationInterviewCreditService } from '../../../src/services/OrganizationInterviewCreditService';
import { organizationSubscriptionService } from '../../../src/services/OrganizationSubscriptionService';
import interviewService from '../../../src/services/InterviewService';

const OBJECT_ID = /^[0-9a-f]{24}$/;

/** The audit stored on a ledger row: a system actor only, never a user id posing as the actor. */
function expectSystemAudit(row: { metadata?: Record<string, any> } | null, expected: Record<string, unknown>) {
  expect(row).not.toBeNull();
  const audit = row!.metadata?.grantAudit;
  expect(audit).toMatchObject({ actorType: 'system', ...expected });
  expect(typeof audit.reason).toBe('string');
  expect(audit.reason.length).toBeGreaterThan(5);
  expect(audit.actor).not.toMatch(OBJECT_ID);
  expect(audit).not.toHaveProperty('actorUserId');
}

describe('QA-BL-441 — user payment settlement and plan grants', () => {
  let rz: FakeRazorpay;
  beforeEach(() => {
    rz = installFakeRazorpay();
  });
  afterEach(() => rz.restore());

  async function shopper(label: string) {
    const { user, token } = await createUserWithToken({ label });
    expect((await api().get('/api/v1/subscription/me').set(authHeader(token))).status).toBe(200);
    return { user, token };
  }

  it('[TC-QA6C2-POL-010] QA-BL-441: a settled credit-pack payment is audited (payment_settlement, payment order reference, reason); replayed verifications and webhooks never grant twice', async () => {
    const { user, token } = await shopper('q6c2-pack');
    const { order, payment } = await purchase(rz, token, { pack: 'SMALL' });
    const sig = rz.signPayment(order.providerOrderId, payment.id);
    const body = paymentEvent('payment.captured', { id: payment.id, orderId: order.providerOrderId, amountPaise: order.amountPaise });
    for (let i = 0; i < 2; i++) {
      expect((await verifyUser(token, order, payment.id, sig)).status).toBe(200);
      expect((await sendRazorpayWebhook(body, rz.signWebhook(body))).status).toBe(200);
    }
    const grants = await InterviewCreditLedger.find({ userId: user._id, type: 'PACK_GRANT' }).lean();
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({ referenceId: order.paymentOrderId, idempotencyKey: `pack-grant:${order.paymentOrderId}` });
    expectSystemAudit(grants[0], {
      actor: 'payment_settlement',
      grantSource: 'credit_pack_payment',
      transactionReference: { type: 'payment_order', id: order.paymentOrderId },
    });
    expect((await InterviewCreditBalance.findOne({ userId: user._id }).lean())!.balance).toBe(6);
    expect(await FinancialAdjustmentAudit.countDocuments({ userId: user._id })).toBe(0);
  });

  it('[TC-QA6C2-POL-011] QA-BL-441: the FREE starter credit and a paid plan grant are audited (subscription_plan_grant, subscription reference); repeated grants for the same subscription period are no-ops', async () => {
    const { user, token } = await shopper('q6c2-plan');
    for (let i = 0; i < 2; i++) expect((await api().get('/api/v1/subscription/me').set(authHeader(token))).status).toBe(200);
    const starter = await InterviewCreditLedger.find({ userId: user._id, type: 'PLAN_GRANT' }).lean();
    expect(starter).toHaveLength(1);
    expectSystemAudit(starter[0], { actor: 'subscription_plan_grant', grantSource: 'free_starter_plan', transactionReference: { type: 'subscription', id: String(starter[0].subscriptionId) } });

    const { order, payment } = await purchase(rz, token, { plan: 'PRO' });
    const body = paymentEvent('payment.captured', { id: payment.id, orderId: order.providerOrderId, amountPaise: order.amountPaise });
    expect((await sendRazorpayWebhook(body, rz.signWebhook(body))).status).toBe(200);
    const subscription = (await UserSubscription.findOne({ paymentOrderId: order.paymentOrderId }))!;
    // A repeated grant for the same subscription period (re-activation, retried fulfilment) is a no-op.
    await interviewCreditService.grantPlanCredits(user._id.toString(), subscription);
    const paid = await InterviewCreditLedger.find({ userId: user._id, type: 'PLAN_GRANT', subscriptionId: subscription._id }).lean();
    expect(paid).toHaveLength(1);
    expectSystemAudit(paid[0], { actor: 'subscription_plan_grant', grantSource: 'subscription_plan', transactionReference: { type: 'subscription', id: subscription._id.toString() } });
    expect((paid[0].metadata as any).grantAudit.reason).toContain(subscription.currentPeriodStart.toISOString());
    expect((await InterviewCreditBalance.findOne({ userId: user._id }).lean())!.balance).toBe(11);
  });

  it('[TC-QA6C2-POL-012] QA-BL-441: an automatic refund adds credits with an interview_refund audit and is idempotent per interview', async () => {
    const { user } = await shopper('q6c2-refund');
    const interviewId = new Types.ObjectId().toString();
    for (let i = 0; i < 2; i++) await (interviewService as any).refundInterviewStartCredit(user._id.toString(), interviewId);
    const refunds = await InterviewCreditLedger.find({ userId: user._id, type: 'REFUND' }).lean();
    expect(refunds).toHaveLength(1);
    expectSystemAudit(refunds[0], { actor: 'interview_refund', grantSource: 'interview_start_failure', transactionReference: { type: 'interview', id: interviewId } });
  });
});

describe('QA-BL-441 — organization payment settlement', () => {
  let gateway: FakePaymentGateway;
  beforeEach(() => {
    gateway = installFakePaymentGateway();
  });
  afterEach(() => gateway.restore());

  function webhook(providerOrderId: string, paymentId: string, amountPaise: number) {
    const body = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: paymentId, order_id: providerOrderId, amount: amountPaise, currency: 'INR', status: 'captured' } } },
    });
    return api().post('/api/v1/billing/webhooks/razorpay').set('Content-Type', 'application/json').set('x-razorpay-signature', gateway.signWebhook(body)).send(body);
  }

  it('[TC-QA6C2-POL-013] QA-BL-441: an organization credit purchase is audited (payment_settlement, payment order reference); replayed verification and webhook never grant twice', async () => {
    const inst = await orgWithStaff({ type: OrganizationType.INSTITUTE });
    const checkout = await as(inst.ownerToken).post(orgUrl(inst.organization, '/billing/checkout/credits'), { planCode: 'STARTER', idempotencyKey: idemKey('q6c2') });
    expect(checkout.status).toBe(200);
    const order = checkout.body.data as { paymentOrderId: string; providerOrderId: string; amountPaise: number };
    const callback = gateway.pay(order.providerOrderId);
    for (let i = 0; i < 2; i++) {
      expect((await as(inst.ownerToken).post('/api/v1/billing/payments/verify', { paymentOrderId: order.paymentOrderId, ...callback })).status).toBe(200);
      expect((await webhook(order.providerOrderId, callback.razorpay_payment_id, order.amountPaise)).status).toBe(200);
    }
    const grants = await OrganizationInterviewCreditLedger.find({ organizationId: inst.organization._id, type: 'GRANT' }).lean();
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({ amount: 100, referenceType: 'payment', referenceId: order.paymentOrderId, idempotencyKey: `org-credit-grant:${order.paymentOrderId}` });
    expectSystemAudit(grants[0], {
      actor: 'payment_settlement',
      grantSource: 'organization_credit_pack_payment',
      transactionReference: { type: 'payment_order', id: order.paymentOrderId },
    });
    expect(await organizationInterviewCreditService.getBalance(inst.organization._id.toString())).toBe(100);
  });
});

describe('QA-BL-441 — contract activation', () => {
  const contracts = (orgId: unknown) => `${ADMIN_BASE}/organizations/${String(orgId)}/contracts`;

  it('[TC-QA6C2-POL-014] QA-BL-441: contract activation is audited (contract_activation system actor, contract reference, reason, triggering admin); a repeat and a resumed failed activation never grant twice', async () => {
    const { user: admin, token } = await createSuperAdmin();
    const { organization } = await createOrganization();
    const created = await api().post(contracts(organization._id)).set(authHeader(token)).send({ startDate: '2026-01-01T00:00:00.000Z', endDate: '2027-01-01T00:00:00.000Z', billingModel: 'annual', planCode: 'COMPANY_PRO', creditAllowance: 40 });
    expect(created.status).toBe(201);
    const id = created.body.data.id;

    // The first activation grants the credits, then fails on the plan step (resumable).
    const spy = jest.spyOn(organizationSubscriptionService, 'activateFromContract').mockRejectedValueOnce(new Error('simulated plan failure'));
    const failed = await api().post(`${contracts(organization._id)}/${id}/activate`).set(authHeader(token));
    expect(failed.status).toBe(503);
    expect(failed.body.code).toBe('CONTRACT_ACTIVATION_INCOMPLETE');
    spy.mockRestore();

    const resumed = await api().post(`${contracts(organization._id)}/${id}/activate`).set(authHeader(token));
    expect(resumed.status).toBe(200);
    const again = await api().post(`${contracts(organization._id)}/${id}/activate`).set(authHeader(token));
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('CONTRACT_ALREADY_ACTIVE');

    const grants = await OrganizationInterviewCreditLedger.find({ organizationId: organization._id }).lean();
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({ type: 'GRANT', amount: 40, referenceType: 'contract', referenceId: id, idempotencyKey: `contract-activate:${id}` });
    expectSystemAudit(grants[0], {
      actor: 'contract_activation',
      grantSource: 'organization_contract',
      transactionReference: { type: 'contract', id },
      triggeredByUserId: admin._id.toString(),
    });
    expect(await organizationInterviewCreditService.getBalance(organization._id.toString())).toBe(40);
    // The system actor is not dressed up as a user: no FinancialAdjustmentAudit row with a made-up actorUserId.
    expect(await FinancialAdjustmentAudit.countDocuments({ organizationId: organization._id })).toBe(0);
  });

  it('[TC-QA6C2-POL-015] QA-BL-441: an automated grant without a system actor, source, reference or reason is refused before anything is granted', () => {
    const ok = { actor: 'payment_settlement' as const, grantSource: 'credit_pack_payment' as const, referenceType: 'payment_order' as const, referenceId: 'order-1', reason: 'Credit pack purchase settled' };
    expect(systemCreditGrantMetadata(ok).grantAudit).toEqual({ actorType: 'system', actor: 'payment_settlement', grantSource: 'credit_pack_payment', transactionReference: { type: 'payment_order', id: 'order-1' }, reason: 'Credit pack purchase settled' });
    for (const bad of [{ referenceId: '' }, { reason: '  ' }, { actor: 'someone' }, { grantSource: 'manual' }]) {
      expect(() => systemCreditGrantMetadata({ ...ok, ...(bad as object) } as typeof ok)).toThrow('An automated credit grant needs');
    }
    expect(systemCreditGrantMetadata({ ...ok, reason: 'x'.repeat(400) }).grantAudit.reason).toHaveLength(300);
  });
});
