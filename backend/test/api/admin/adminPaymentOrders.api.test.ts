/**
 * QA Phase 2, group A: Super Admin payment-order visibility, reconciliation and refunds over real HTTP.
 * The Razorpay provider is replaced at the provider factory only (installFakePaymentProvider); no real payment call
 * is ever made. BillingAdminService, the credit ledger and the order model run for real.
 */
import { api } from '../helpers/app';
import { createUser, authHeader } from '../helpers/factories';
import { PaymentOrder } from '../../../src/models/PaymentOrder.model';
import { InterviewCreditLedger } from '../../../src/models/InterviewCreditLedger.model';
import { interviewCreditService } from '../../../src/services/InterviewCreditService';
import { creditPackService } from '../../../src/services/CreditPackService';
import { ADMIN_BASE, createSuperAdmin, seedPaymentOrder, installFakePaymentProvider, oid } from './fixtures';

const ORDERS = `${ADMIN_BASE}/payment-orders`;

async function firstPack(): Promise<{ code: string; credits: number }> {
  const packs = await creditPackService.getActivePacks();
  expect(packs.length).toBeGreaterThan(0);
  return { code: packs[0].code, credits: packs[0].credits };
}

describe('Super Admin payment order list and detail', () => {
  it('[TC-ADM-PAY-001] orders are listed newest first with the buyer email and an allow-listed shape, filtered by user and status, and paged', async () => {
    const { token } = await createSuperAdmin();
    const alice = await createUser({ label: 'buyer-a' });
    const bob = await createUser({ label: 'buyer-b' });
    const o1 = await seedPaymentOrder(alice, { status: 'paid' });
    const o2 = await seedPaymentOrder(alice, { status: 'failed', providerPaymentId: null });
    const bobOrder = await seedPaymentOrder(bob, { status: 'paid' });
    await PaymentOrder.updateOne({ _id: bobOrder._id }, { $set: { metadata: { webhookPayload: 'raw-secret-payload' } } });
    // Distinct creation times, so "newest first" has exactly one right answer.
    for (const [i, o] of [o1, o2, bobOrder].entries()) {
      await PaymentOrder.collection.updateOne({ _id: o._id }, { $set: { createdAt: new Date(Date.now() - (3 - i) * 60_000) } });
    }

    const all = await api().get(ORDERS).set(authHeader(token));
    expect(all.status).toBe(200);
    expect(all.body.data).toMatchObject({ page: 1, limit: 20, total: 3 });
    expect(all.body.data.orders[0]).toMatchObject({ id: bobOrder._id.toString(), userEmail: bob.email, status: 'paid', provider: 'razorpay' });
    expect(JSON.stringify(all.body)).not.toMatch(/webhookPayload|raw-secret-payload|idempotencyKey|signature/);

    const forAlice = await api().get(`${ORDERS}?userId=${alice._id}`).set(authHeader(token));
    expect(forAlice.body.data.total).toBe(2);
    expect(forAlice.body.data.orders.every((o: { userId: string }) => o.userId === alice._id.toString())).toBe(true);

    const failed = await api().get(`${ORDERS}?status=failed`).set(authHeader(token));
    expect(failed.body.data.orders.map((o: { status: string }) => o.status)).toEqual(['failed']);

    const paged = await api().get(`${ORDERS}?page=2&limit=2`).set(authHeader(token));
    expect(paged.body.data).toMatchObject({ page: 2, limit: 2, total: 3 });
    expect(paged.body.data.orders).toHaveLength(1);
  });

  it('[TC-ADM-PAY-002] invalid list filters are 400; an unknown order is 404 with its code; a malformed order id is 400', async () => {
    const { token } = await createSuperAdmin();
    expect((await api().get(`${ORDERS}?userId=abc`).set(authHeader(token))).status).toBe(400);
    expect((await api().get(`${ORDERS}?limit=500`).set(authHeader(token))).status).toBe(400);
    const missing = await api().get(`${ORDERS}/${oid()}`).set(authHeader(token));
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('PAYMENT_ORDER_NOT_FOUND');
    expect((await api().get(`${ORDERS}/xyz`).set(authHeader(token))).status).toBe(400);
  });

  it('[TC-ADM-PAY-003] the order detail returns the same allow-listed fields as the list', async () => {
    const { token } = await createSuperAdmin();
    const buyer = await createUser({ label: 'detail-buyer' });
    const order = await seedPaymentOrder(buyer, { purchaseType: 'subscription', planCode: 'PRO', amountPaise: 59900 });
    const res = await api().get(`${ORDERS}/${order._id}`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      id: order._id.toString(),
      userId: buyer._id.toString(),
      userEmail: buyer.email,
      purchaseType: 'subscription',
      planCode: 'PRO',
      amountPaise: 59900,
      currency: 'INR',
      status: 'paid',
      providerPaymentId: order.providerPaymentId,
    });
  });
});

describe('Super Admin reconciliation (read-only)', () => {
  it('[TC-ADM-PAY-004] without a configured provider, reconcile is a 503 PAYMENT_PROVIDER_UNAVAILABLE and nothing changes', async () => {
    const { token } = await createSuperAdmin();
    const buyer = await createUser({ label: 'recon-none' });
    const order = await seedPaymentOrder(buyer);
    const res = await api().get(`${ORDERS}/${order._id}/reconcile`).set(authHeader(token));
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('PAYMENT_PROVIDER_UNAVAILABLE');
    expect((await PaymentOrder.findById(order._id))!.status).toBe('paid');
  });

  it('[TC-ADM-PAY-005] reconcile reports consistent when provider and local agree, inconsistent when they differ, and never alters the order', async () => {
    const { token } = await createSuperAdmin();
    const buyer = await createUser({ label: 'recon' });
    const paid = await seedPaymentOrder(buyer, { status: 'paid' });
    const pending = await seedPaymentOrder(buyer, { status: 'payment_pending' });
    const fake = installFakePaymentProvider({ paymentStatus: 'captured', orderStatus: 'paid' });
    try {
      const ok = await api().get(`${ORDERS}/${paid._id}/reconcile`).set(authHeader(token));
      expect(ok.status).toBe(200);
      expect(ok.body.data).toMatchObject({ local: { status: 'paid' }, provider: { orderStatus: 'paid', paymentStatus: 'captured' }, consistent: true });

      const drift = await api().get(`${ORDERS}/${pending._id}/reconcile`).set(authHeader(token));
      expect(drift.status).toBe(200);
      expect(drift.body.data.consistent).toBe(false);
      expect((await PaymentOrder.findById(pending._id))!.status).toBe('payment_pending');
      expect(fake.state.refunds).toEqual([]);
    } finally {
      fake.restore();
    }
  });
});

describe('Super Admin refunds', () => {
  it('[TC-ADM-PAY-006] a full refund of an unused credit pack refunds at the provider, marks the order refunded and removes the pack credits once', async () => {
    const { user: admin, token } = await createSuperAdmin();
    const buyer = await createUser({ label: 'refund-full' });
    const pack = await firstPack();
    const order = await seedPaymentOrder(buyer, { creditPackCode: pack.code, amountPaise: 49900 });
    await interviewCreditService.adjustCredits({ userId: buyer._id.toString(), amount: pack.credits, reason: 'QA pack grant' });
    const fake = installFakePaymentProvider();
    try {
      const res = await api().post(`${ORDERS}/${order._id}/refund`).set(authHeader(token)).send({ reason: 'Customer request' });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ status: 'refunded', refundedAmountPaise: 49900 });
      expect(fake.state.refunds).toEqual([{ paymentId: order.providerPaymentId, amountPaise: undefined }]);

      const stored = await PaymentOrder.findById(order._id);
      expect(stored!.status).toBe('refunded');
      expect(stored!.refundedAt).toBeInstanceOf(Date);
      expect(stored!.metadata).toMatchObject({
        creditRefundStatus: 'removed',
        lastRefund: { refundId: 'rfnd_qa_1', amountPaise: 49900, reason: 'Customer request', byAdminUserId: admin._id.toString() },
      });
      expect(await interviewCreditService.getBalance(buyer._id.toString())).toBe(0);
      expect(await InterviewCreditLedger.countDocuments({ userId: buyer._id, amount: -pack.credits })).toBe(1);

      // A refunded order cannot be refunded again; the provider is not called a second time.
      const again = await api().post(`${ORDERS}/${order._id}/refund`).set(authHeader(token)).send({ reason: 'Again' });
      expect(again.status).toBe(400);
      expect(again.body.code).toBe('REFUND_NOT_ALLOWED');
      expect(fake.state.refunds).toHaveLength(1);
    } finally {
      fake.restore();
    }
  });

  it('[TC-ADM-PAY-007] a refund after the pack credits were partly used never drives the balance negative and flags the order for manual review', async () => {
    const { token } = await createSuperAdmin();
    const buyer = await createUser({ label: 'refund-used' });
    const pack = await firstPack();
    const order = await seedPaymentOrder(buyer, { creditPackCode: pack.code });
    await interviewCreditService.adjustCredits({ userId: buyer._id.toString(), amount: pack.credits, reason: 'QA pack grant' });
    await interviewCreditService.adjustCredits({ userId: buyer._id.toString(), amount: -1, reason: 'QA usage' });
    const fake = installFakePaymentProvider();
    try {
      const res = await api().post(`${ORDERS}/${order._id}/refund`).set(authHeader(token)).send({ reason: 'Partly used' });
      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('refunded');
      expect((await PaymentOrder.findById(order._id))!.metadata).toMatchObject({ creditRefundStatus: 'manual_review_required' });
      expect(await interviewCreditService.getBalance(buyer._id.toString())).toBe(pack.credits - 1);
    } finally {
      fake.restore();
    }
  });

  it('[TC-ADM-PAY-008] partial refunds accumulate to partially_refunded and then refunded', async () => {
    const { token } = await createSuperAdmin();
    const buyer = await createUser({ label: 'refund-partial' });
    const order = await seedPaymentOrder(buyer, { purchaseType: 'subscription', planCode: 'BASIC', amountPaise: 30000 });
    const fake = installFakePaymentProvider();
    try {
      const first = await api().post(`${ORDERS}/${order._id}/refund`).set(authHeader(token)).send({ amountPaise: 10000, reason: 'Part one' });
      expect(first.status).toBe(200);
      expect(first.body.data).toMatchObject({ status: 'partially_refunded', refundedAmountPaise: 10000 });
      const second = await api().post(`${ORDERS}/${order._id}/refund`).set(authHeader(token)).send({ amountPaise: 20000, reason: 'Part two' });
      expect(second.status).toBe(200);
      expect(second.body.data).toMatchObject({ status: 'refunded', refundedAmountPaise: 30000 });
      expect(fake.state.refunds.map((r) => r.amountPaise)).toEqual([10000, 20000]);
    } finally {
      fake.restore();
    }
  });

  it('[TC-ADM-PAY-009] unpaid orders, orders without a provider payment, and invalid bodies are refused before any provider call', async () => {
    const { token } = await createSuperAdmin();
    const buyer = await createUser({ label: 'refund-refused' });
    const pending = await seedPaymentOrder(buyer, { status: 'payment_pending' });
    const noPayment = await seedPaymentOrder(buyer, { status: 'paid', providerPaymentId: null });
    const paid = await seedPaymentOrder(buyer);
    const fake = installFakePaymentProvider();
    try {
      const a = await api().post(`${ORDERS}/${pending._id}/refund`).set(authHeader(token)).send({ reason: 'x' });
      expect(a.status).toBe(400);
      expect(a.body.code).toBe('REFUND_NOT_ALLOWED');
      const b = await api().post(`${ORDERS}/${noPayment._id}/refund`).set(authHeader(token)).send({ reason: 'x' });
      expect(b.status).toBe(400);
      expect(b.body.message).toBe('This order has no provider payment to refund');
      expect((await api().post(`${ORDERS}/${paid._id}/refund`).set(authHeader(token)).send({})).status).toBe(400);
      expect((await api().post(`${ORDERS}/${paid._id}/refund`).set(authHeader(token)).send({ reason: 'x', amountPaise: 0 })).status).toBe(400);
      expect((await api().post(`${ORDERS}/${oid()}/refund`).set(authHeader(token)).send({ reason: 'x' })).status).toBe(404);
      expect(fake.state.refunds).toEqual([]);
      expect((await PaymentOrder.findById(paid._id))!.status).toBe('paid');
    } finally {
      fake.restore();
    }
  });

  it('[TC-ADM-PAY-010] a provider refund failure leaves the order paid and the credits untouched (provider first, local second)', async () => {
    const { token } = await createSuperAdmin();
    const buyer = await createUser({ label: 'refund-provider-fail' });
    const pack = await firstPack();
    const order = await seedPaymentOrder(buyer, { creditPackCode: pack.code });
    await interviewCreditService.adjustCredits({ userId: buyer._id.toString(), amount: pack.credits, reason: 'QA pack grant' });
    const fake = installFakePaymentProvider({ failRefund: true });
    try {
      const res = await api().post(`${ORDERS}/${order._id}/refund`).set(authHeader(token)).send({ reason: 'Will fail' });
      expect(res.body.success).toBe(false);
      const stored = await PaymentOrder.findById(order._id);
      expect(stored!.status).toBe('paid');
      expect(stored!.refundedAmountPaise).toBeUndefined();
      expect(await interviewCreditService.getBalance(buyer._id.toString())).toBe(pack.credits);
    } finally {
      fake.restore();
    }
  });

  it('[TC-ADM-PAY-011] without a configured provider a refund is a 503 and the order stays paid', async () => {
    const { token } = await createSuperAdmin();
    const buyer = await createUser({ label: 'refund-no-provider' });
    const order = await seedPaymentOrder(buyer);
    const res = await api().post(`${ORDERS}/${order._id}/refund`).set(authHeader(token)).send({ reason: 'No provider' });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('PAYMENT_PROVIDER_UNAVAILABLE');
    expect((await PaymentOrder.findById(order._id))!.status).toBe('paid');
  });
});
