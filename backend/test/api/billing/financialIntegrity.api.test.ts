/**
 * QA Phase 2B — financial integrity regressions.
 *
 *  - QA-BL-059 (P0) webhook authentication before deduplication, duplicate and
 *    concurrent delivery, transient-failure redelivery, secret rotation,
 *    legacy poisoned rows, permanent failures, out-of-order refunds.
 *  - QA-BL-060 (P0) concurrent checkout creation: double-clicks, tabs,
 *    provider timeouts, slow provider, retries and late captures.
 *  - QA-BL-116 (P0, found in the Phase 2B audit) an order marked paid whose
 *    entitlement grant failed is recovered (callback, webhook, sweep, crash
 *    lease) and granted exactly once.
 *  - QA-BL-054 refunds: serialized, never over-refunded, stale lock reported,
 *    refund.processed applied monotonically.
 *
 * MOCKED-PROVIDER COVERAGE: Razorpay is replaced at its network boundary only
 * (./fakeRazorpay); HMAC verification, settlement, the database and every
 * business service are real. No request leaves the process.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import crypto from 'crypto';
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { createUserWithToken, authHeader } from '../helpers/factories';
import { installFakeRazorpay, FakeRazorpay, paymentEvent, refundEvent, QA_RAZORPAY_KEY_ID } from './fakeRazorpay';
import { checkoutPack, checkoutPlan, verify, sendRazorpayWebhook, newIdempotencyKey, CheckoutData } from './flows';
import { ADMIN_BASE, createSuperAdmin } from '../admin/fixtures';
import * as payments from '../../../src/payments';
import { RazorpayPaymentProvider } from '../../../src/payments/RazorpayPaymentProvider';
import { PaymentOrder } from '../../../src/models/PaymentOrder.model';
import { IPaymentWebhookEvent, PaymentWebhookEvent } from '../../../src/models/PaymentWebhookEvent.model';
import { InterviewCreditLedger } from '../../../src/models/InterviewCreditLedger.model';
import { InterviewCreditBalance } from '../../../src/models/InterviewCreditBalance.model';
import { UserSubscription } from '../../../src/models/UserSubscription.model';
import { billingSettlementService } from '../../../src/services/BillingSettlementService';
import { interviewCreditService } from '../../../src/services/InterviewCreditService';
import { FULFILLMENT_LEASE_MS, REFUND_LOCK_TTL_MS } from '../../../src/constants/billing';
import { Gate, raceBarrier, restoreRaceBarriers, sameId } from '../../defects/helpers/raceBarrier';

let rz: FakeRazorpay;
beforeEach(() => {
  rz = installFakeRazorpay();
});
afterEach(() => {
  rz.restore();
  jest.restoreAllMocks();
});

const balanceOf = async (userId: Types.ObjectId) => (await InterviewCreditBalance.findOne({ userId }))?.balance ?? 0;
const packGrants = (orderId: string) => InterviewCreditLedger.countDocuments({ type: 'PACK_GRANT', referenceId: orderId });
const orderOf = async (id: string) => (await PaymentOrder.findById(id).lean())!;
const eventRows = () => PaymentWebhookEvent.countDocuments({});
const fingerprint = (raw: string) => crypto.createHash('sha256').update(Buffer.from(raw)).digest('hex');

/** A user whose FREE starter credit has been provisioned (balance 1). */
async function shopper(label: string) {
  const u = await createUserWithToken({ label });
  expect((await api().get('/api/v1/subscription/me').set(authHeader(u.token))).status).toBe(200);
  expect(await balanceOf(u.user._id)).toBe(1);
  return u;
}
async function openOrder(token: string, pack = 'SMALL', key = newIdempotencyKey()): Promise<CheckoutData> {
  const res = await checkoutPack(token, pack, key);
  expect(res.status).toBe(200);
  return res.body.data;
}
const captured = (order: CheckoutData, paymentId: string) =>
  paymentEvent('payment.captured', { id: paymentId, orderId: order.providerOrderId, amountPaise: order.amountPaise });

describe('QA-BL-059 — webhook authentication precedes deduplication', () => {
  it('[TC-FIN-WH-001] a forged delivery is refused with no database write and cannot block the genuine event with the same body', async () => {
    const { user, token } = await shopper('wh-forged');
    const order = await openOrder(token);
    const payment = rz.pay(order.providerOrderId);
    const body = captured(order, payment.id);
    const rowsBefore = await eventRows();

    for (const signature of [undefined, '', 'deadbeef', rz.signWebhook(`${body} `), crypto.createHmac('sha256', 'attacker').update(body).digest('hex')]) {
      // eslint-disable-next-line no-await-in-loop
      const res = await sendRazorpayWebhook(body, signature);
      expect(res.status).toBe(400);
    }
    expect(await eventRows()).toBe(rowsBefore);
    expect(await PaymentWebhookEvent.countDocuments({ providerEventId: fingerprint(body) })).toBe(0);
    expect((await orderOf(order.paymentOrderId)).status).not.toBe('paid');

    const genuine = await sendRazorpayWebhook(body, rz.signWebhook(body));
    expect(genuine.status).toBe(200);
    expect(await orderOf(order.paymentOrderId)).toMatchObject({ status: 'paid', fulfillmentStatus: 'fulfilled' });
    expect(await balanceOf(user._id)).toBe(6);
    expect(await packGrants(order.paymentOrderId)).toBe(1);
  });

  it('[TC-FIN-WH-002] a correctly signed but malformed body (invalid JSON, no event, non-object) is a 400 and records nothing', async () => {
    const rowsBefore = await eventRows();
    for (const raw of ['{not json', '{"payload":{}}', '"payment.captured"', '[]', '{"event":42}']) {
      // eslint-disable-next-line no-await-in-loop
      const res = await sendRazorpayWebhook(raw, rz.signWebhook(raw));
      expect(res.status).toBe(400);
    }
    expect(await eventRows()).toBe(rowsBefore);
  });

  it('[TC-FIN-WH-003] five concurrent deliveries of the same captured event grant credits once and leave one event row', async () => {
    const { user, token } = await shopper('wh-concurrent');
    const order = await openOrder(token);
    const payment = rz.pay(order.providerOrderId);
    const body = captured(order, payment.id);

    const results = await Promise.all(Array.from({ length: 5 }, () => sendRazorpayWebhook(body, rz.signWebhook(body))));

    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(await PaymentWebhookEvent.countDocuments({ providerEventId: fingerprint(body) })).toBe(1);
    expect(await packGrants(order.paymentOrderId)).toBe(1);
    expect(await balanceOf(user._id)).toBe(6);
  });

  it('[TC-FIN-WH-004] a transient processing failure answers 500 (Razorpay redelivers) and the redelivery processes the event exactly once', async () => {
    const { user, token } = await shopper('wh-transient');
    const order = await openOrder(token);
    const payment = rz.pay(order.providerOrderId);
    const body = captured(order, payment.id);
    jest.spyOn(billingSettlementService, 'settleSuccessfulPayment').mockRejectedValueOnce(new Error('simulated database blip'));

    const first = await sendRazorpayWebhook(body, rz.signWebhook(body));
    expect(first.status).toBe(500);
    expect(await PaymentWebhookEvent.findOne({ providerEventId: fingerprint(body) }).lean()).toMatchObject({ processingStatus: 'failed', retryable: true });
    expect(await balanceOf(user._id)).toBe(1);

    const redelivery = await sendRazorpayWebhook(body, rz.signWebhook(body));
    expect(redelivery.status).toBe(200);
    const row = await PaymentWebhookEvent.findOne({ providerEventId: fingerprint(body) }).lean();
    expect(row?.processingStatus).not.toBe('failed');
    expect(row?.attempts).toBe(2);
    expect(await packGrants(order.paymentOrderId)).toBe(1);
    expect(await balanceOf(user._id)).toBe(6);

    // Further redeliveries are plain duplicates.
    expect((await sendRazorpayWebhook(body, rz.signWebhook(body))).status).toBe(200);
    expect(await packGrants(order.paymentOrderId)).toBe(1);
  });

  it('[TC-FIN-WH-005] a permanent failure (amount mismatch) is acknowledged once, never retried and never grants', async () => {
    const { user, token } = await shopper('wh-permanent');
    const order = await openOrder(token);
    const payment = rz.pay(order.providerOrderId);
    const body = paymentEvent('payment.captured', { id: payment.id, orderId: order.providerOrderId, amountPaise: order.amountPaise - 100 });

    expect((await sendRazorpayWebhook(body, rz.signWebhook(body))).status).toBe(200);
    expect(await PaymentWebhookEvent.findOne({ providerEventId: fingerprint(body) }).lean()).toMatchObject({ processingStatus: 'failed', retryable: false });
    expect((await sendRazorpayWebhook(body, rz.signWebhook(body))).status).toBe(200);
    expect(await PaymentWebhookEvent.findOne({ providerEventId: fingerprint(body) }).lean()).toMatchObject({ attempts: 1 });
    expect(await balanceOf(user._id)).toBe(1);
    expect((await orderOf(order.paymentOrderId)).status).not.toBe('paid');
  });

  it('[TC-FIN-WH-006] secret rotation: events signed with the previous secret are accepted while it is configured; any other secret is refused', async () => {
    const { user, token } = await shopper('wh-rotation');
    const order = await openOrder(token);
    const payment = rz.pay(order.providerOrderId);
    const body = captured(order, payment.id);
    const previousSignature = rz.signWebhook(body); // signed with the secret being rotated out
    const rotated = new RazorpayPaymentProvider({
      keyId: QA_RAZORPAY_KEY_ID,
      keySecret: 'qa-phase2-key-secret-not-real',
      webhookSecret: 'qa-phase2b-new-webhook-secret-not-real',
      previousWebhookSecret: 'qa-phase2-webhook-secret-not-real',
    });
    jest.spyOn(rotated, 'fetchPayment').mockImplementation((id) => rz.provider.fetchPayment(id));
    jest.spyOn(rotated, 'fetchOrder').mockImplementation((id) => rz.provider.fetchOrder(id));
    const factory = jest.spyOn(payments, 'getPaymentProvider').mockReturnValue(rotated);

    const unknown = crypto.createHmac('sha256', 'some-older-secret').update(body).digest('hex');
    expect((await sendRazorpayWebhook(body, unknown)).status).toBe(400);
    expect((await sendRazorpayWebhook(body, previousSignature)).status).toBe(200);
    expect(await balanceOf(user._id)).toBe(6);

    // After rotation completes (previous secret removed), the old secret no longer authenticates.
    factory.mockReturnValue(new RazorpayPaymentProvider({ keyId: QA_RAZORPAY_KEY_ID, keySecret: 'x', webhookSecret: 'qa-phase2b-new-webhook-secret-not-real' }));
    const other = refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: 100 });
    expect((await sendRazorpayWebhook(other, rz.signWebhook(other))).status).toBe(400);
  });

  it('[TC-FIN-WH-007] an event row poisoned by the pre-fix code (unverified, never processed) does not block the genuine event', async () => {
    const { user, token } = await shopper('wh-poisoned');
    const order = await openOrder(token);
    const payment = rz.pay(order.providerOrderId);
    const body = captured(order, payment.id);
    // Exactly what the old handler persisted for a forged delivery of this body.
    await PaymentWebhookEvent.create({
      provider: 'razorpay',
      providerEventId: fingerprint(body),
      eventType: 'payment.captured',
      signatureVerified: false,
      processingStatus: 'ignored',
      receivedAt: new Date(),
    } as unknown as Partial<IPaymentWebhookEvent>);

    expect((await sendRazorpayWebhook(body, rz.signWebhook(body))).status).toBe(200);
    expect(await PaymentWebhookEvent.findOne({ providerEventId: fingerprint(body) }).lean()).toMatchObject({ signatureVerified: true });
    expect(await balanceOf(user._id)).toBe(6);
    expect(await packGrants(order.paymentOrderId)).toBe(1);
  });

  it('[TC-FIN-WH-008] refund.processed deliveries out of order never lower the refunded total; duplicates add nothing', async () => {
    const { token } = await shopper('wh-refund-order');
    const order = await openOrder(token);
    const payment = rz.pay(order.providerOrderId);
    const paid = captured(order, payment.id);
    await sendRazorpayWebhook(paid, rz.signWebhook(paid));
    // Two refunds: 100 first (cumulative 100), then 200 (cumulative 300); the second's event arrives first.
    const full = refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: 300, refundAmount: 200 });
    const partial = refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: 100, refundAmount: 100 });

    expect((await sendRazorpayWebhook(full, rz.signWebhook(full))).status).toBe(200);
    expect((await sendRazorpayWebhook(partial, rz.signWebhook(partial))).status).toBe(200); // arrives late
    expect((await sendRazorpayWebhook(full, rz.signWebhook(full))).status).toBe(200); // duplicate

    const stored = await orderOf(order.paymentOrderId);
    expect(stored).toMatchObject({ status: 'partially_refunded', refundedAmountPaise: 300 });
  });
});

describe('QA-BL-060 — concurrent checkout creation', () => {
  it('[TC-FIN-CO-001] a double-click (5 concurrent checkouts, same key) creates one internal order and one provider order', async () => {
    const { token } = await shopper('co-double');
    const key = newIdempotencyKey();
    // Deterministic: the provider call is held until a second provider call arrives (or the gate times out),
    // so any request that slipped past the claim would be caught creating a second provider order.
    const gate = new Gate(2, 750);
    const realCreate = rz.createOrder.getMockImplementation()!;
    rz.createOrder.mockImplementation(async (params: never) => {
      await gate.arrive();
      return realCreate(params);
    });

    const results = await Promise.all(Array.from({ length: 5 }, () => checkoutPack(token, 'SMALL', key)));

    const ok = results.filter((r) => r.status === 200);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    for (const r of results) expect([200, 409]).toContain(r.status);
    expect(new Set(ok.map((r) => r.body.data.providerOrderId)).size).toBe(1);
    expect(rz.createOrder).toHaveBeenCalledTimes(1);
    expect(await PaymentOrder.countDocuments({ idempotencyKey: key })).toBe(1);
  });

  it('[TC-FIN-CO-002] multiple tabs (different keys) each get their own order, and every provider order belongs to exactly one internal order', async () => {
    const { token } = await shopper('co-tabs');

    const results = await Promise.all([1, 2, 3].map(() => checkoutPack(token, 'SMALL')));

    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(rz.createOrder).toHaveBeenCalledTimes(3);
    for (const providerOrderId of rz.orders.keys()) {
      // eslint-disable-next-line no-await-in-loop
      expect(await PaymentOrder.countDocuments({ $or: [{ providerOrderId }, { previousProviderOrderIds: providerOrderId }] })).toBe(1);
    }
  });

  it('[TC-FIN-CO-003] a slow provider: concurrent same-key requests wait for the one in flight instead of creating a second provider order', async () => {
    const { token } = await shopper('co-slow');
    const key = newIdempotencyKey();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const realCreate = rz.createOrder.getMockImplementation()!;
    rz.createOrder.mockImplementationOnce(async (params: never) => {
      await gate;
      return realCreate(params);
    });

    const first = checkoutPack(token, 'SMALL', key).then((r) => r);
    // Wait until the first request holds the provider-order claim.
    for (let i = 0; i < 200 && rz.createOrder.mock.calls.length === 0; i++) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 10));
    }
    const second = checkoutPack(token, 'SMALL', key).then((r) => r);
    setTimeout(release, 100);
    const [a, b] = await Promise.all([first, second]);

    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.data.providerOrderId).toBe(b.body.data.providerOrderId);
    expect(rz.createOrder).toHaveBeenCalledTimes(1);
  });

  it('[TC-FIN-CO-004] a provider timeout releases the claim: nothing is half-created and a retry with the same key succeeds', async () => {
    const { token } = await shopper('co-timeout');
    const key = newIdempotencyKey();
    rz.createOrder.mockRejectedValueOnce(Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }));

    const failed = await checkoutPack(token, 'SMALL', key);
    expect(failed.status).toBeGreaterThanOrEqual(500);
    const order = await PaymentOrder.findOne({ idempotencyKey: key }).lean();
    expect(order?.providerOrderId).toBeUndefined();
    expect(order?.providerOrderClaim?.token).toBeUndefined();

    const retried = await checkoutPack(token, 'SMALL', key);
    expect(retried.status).toBe(200);
    expect(await PaymentOrder.countDocuments({ idempotencyKey: key })).toBe(1);
    expect((await orderOf(retried.body.data.paymentOrderId)).providerOrderId).toBe(retried.body.data.providerOrderId);
  });

  it('[TC-FIN-CO-005] a retry after a failed payment keeps the replaced provider order tracked, so a late capture on it still settles exactly once', async () => {
    const { user, token } = await shopper('co-late');
    const key = newIdempotencyKey();
    const firstAttempt = await openOrder(token, 'SMALL', key);
    const declined = paymentEvent('payment.failed', { id: 'pay_QAlatedecl1', orderId: firstAttempt.providerOrderId, amountPaise: firstAttempt.amountPaise, errorCode: 'BAD_REQUEST_ERROR' });
    expect((await sendRazorpayWebhook(declined, rz.signWebhook(declined))).status).toBe(200);

    const secondAttempt = await openOrder(token, 'SMALL', key);
    expect(secondAttempt.paymentOrderId).toBe(firstAttempt.paymentOrderId);
    expect(secondAttempt.providerOrderId).not.toBe(firstAttempt.providerOrderId);
    expect((await orderOf(firstAttempt.paymentOrderId)).previousProviderOrderIds).toContain(firstAttempt.providerOrderId);

    // The shopper's bank eventually captures a payment on the FIRST provider order.
    const late = rz.pay(firstAttempt.providerOrderId);
    const body = captured(firstAttempt, late.id);
    expect((await sendRazorpayWebhook(body, rz.signWebhook(body))).status).toBe(200);
    expect(await orderOf(firstAttempt.paymentOrderId)).toMatchObject({ status: 'paid', providerPaymentId: late.id });
    expect(await balanceOf(user._id)).toBe(6);
    expect(await packGrants(firstAttempt.paymentOrderId)).toBe(1);
  });

  it('[TC-FIN-CO-006] a paid or refunded checkout is never reopened by its idempotency key', async () => {
    const { token } = await shopper('co-settled');
    const key = newIdempotencyKey();
    const order = await openOrder(token, 'SMALL', key);
    const payment = rz.pay(order.providerOrderId);
    expect((await verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id))).status).toBe(200);

    const again = await checkoutPack(token, 'SMALL', key);
    expect(again.status).toBe(400);
    expect(again.body.code).toBe('PAYMENT_ALREADY_SETTLED');

    await PaymentOrder.updateOne({ _id: order.paymentOrderId }, { $set: { status: 'refunded', refundedAmountPaise: order.amountPaise } });
    const afterRefund = await checkoutPack(token, 'SMALL', key);
    expect(afterRefund.status).toBe(400);
    expect((await orderOf(order.paymentOrderId)).status).toBe('refunded');
    expect(rz.createOrder).toHaveBeenCalledTimes(1);
  });
});

describe('QA-BL-116 — a paid order never stays without its entitlement', () => {
  it('[TC-FIN-FUL-001] a grant failure during the callback is reported (503), recorded as failed, and the next callback grants exactly once', async () => {
    const { user, token } = await shopper('ful-callback');
    const order = await openOrder(token);
    const payment = rz.pay(order.providerOrderId);
    jest.spyOn(interviewCreditService, 'addCredits').mockRejectedValueOnce(new Error('simulated ledger outage'));

    const first = await verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id));
    expect(first.status).toBe(503);
    expect(first.body.code).toBe('PAYMENT_FULFILLMENT_PENDING');
    expect(await orderOf(order.paymentOrderId)).toMatchObject({ status: 'paid', fulfillmentStatus: 'failed' });
    expect(await balanceOf(user._id)).toBe(1);

    const second = await verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id));
    expect(second.status).toBe(200);
    expect(await orderOf(order.paymentOrderId)).toMatchObject({ status: 'paid', fulfillmentStatus: 'fulfilled', fulfillmentAttempts: 2 });
    expect(await balanceOf(user._id)).toBe(6);
    expect(await packGrants(order.paymentOrderId)).toBe(1);
  });

  it('[TC-FIN-FUL-002] a grant failure is recovered by the later webhook delivery', async () => {
    const { user, token } = await shopper('ful-webhook');
    const order = await openOrder(token);
    const payment = rz.pay(order.providerOrderId);
    jest.spyOn(interviewCreditService, 'addCredits').mockRejectedValueOnce(new Error('simulated ledger outage'));
    expect((await verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id))).status).toBe(503);

    const body = captured(order, payment.id);
    expect((await sendRazorpayWebhook(body, rz.signWebhook(body))).status).toBe(200);
    expect((await orderOf(order.paymentOrderId)).fulfillmentStatus).toBe('fulfilled');
    expect(await balanceOf(user._id)).toBe(6);
  });

  it('[TC-FIN-FUL-003] the background sweep recovers a failed grant and a crashed in-progress grant, leaves a fresh in-progress grant alone, and never grants twice', async () => {
    const make = async (label: string) => {
      const { user, token } = await shopper(label);
      const order = await openOrder(token);
      const payment = rz.pay(order.providerOrderId);
      return { user, token, order, payment };
    };
    const failed = await make('ful-sweep-failed');
    jest.spyOn(interviewCreditService, 'addCredits').mockRejectedValueOnce(new Error('simulated ledger outage'));
    expect((await verify(failed.token, failed.order, failed.payment.id, rz.signPayment(failed.order.providerOrderId, failed.payment.id))).status).toBe(503);

    // A worker that claimed fulfillment and then crashed (lease expired) — and one still within its lease.
    const crashed = await make('ful-sweep-crashed');
    const fresh = await make('ful-sweep-fresh');
    for (const [o, claimedAt] of [
      [crashed, new Date(Date.now() - FULFILLMENT_LEASE_MS - 60_000)],
      [fresh, new Date()],
    ] as const) {
      // eslint-disable-next-line no-await-in-loop
      await PaymentOrder.updateOne(
        { _id: o.order.paymentOrderId },
        { $set: { status: 'paid', paidAt: new Date(), providerPaymentId: o.payment.id, fulfillmentStatus: 'in_progress', fulfillmentClaimedAt: claimedAt, fulfillmentAttempts: 1 } }
      );
    }

    const result = await billingSettlementService.retryStalledFulfillments();
    expect(result.fulfilled).toBeGreaterThanOrEqual(2);
    expect(await balanceOf(failed.user._id)).toBe(6);
    expect(await balanceOf(crashed.user._id)).toBe(6);
    expect(await balanceOf(fresh.user._id)).toBe(1);
    expect((await orderOf(fresh.order.paymentOrderId)).fulfillmentStatus).toBe('in_progress');

    await billingSettlementService.retryStalledFulfillments();
    expect(await packGrants(failed.order.paymentOrderId)).toBe(1);
    expect(await packGrants(crashed.order.paymentOrderId)).toBe(1);
  });

  it('[TC-FIN-FUL-004] a subscription purchase settled concurrently by callback and webhook creates one subscription for the order and grants plan credits once', async () => {
    const { user, token } = await shopper('ful-sub-race');
    const checkout = await checkoutPlan(token, 'PRO');
    expect(checkout.status).toBe(200);
    const order = checkout.body.data as CheckoutData;
    const payment = rz.pay(order.providerOrderId);
    const body = captured(order, payment.id);

    const results = await Promise.all([
      verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id)),
      sendRazorpayWebhook(body, rz.signWebhook(body)),
      verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id)),
    ]);
    for (const r of results) expect(r.status).toBe(200);

    expect(await UserSubscription.countDocuments({ userId: user._id, status: { $in: ['active', 'trial', 'past_due'] } })).toBe(1);
    expect(await UserSubscription.countDocuments({ paymentOrderId: order.paymentOrderId })).toBe(1);
    expect(await InterviewCreditLedger.countDocuments({ userId: user._id, type: 'PLAN_GRANT', subscriptionId: (await UserSubscription.findOne({ paymentOrderId: order.paymentOrderId }))!._id })).toBe(1);
  });

  it('[TC-FIN-FUL-005] when plan credits fail after the subscription was created, the retry reuses that subscription and grants the credits once', async () => {
    const { user, token } = await shopper('ful-sub-partial');
    const checkout = await checkoutPlan(token, 'PRO');
    const order = checkout.body.data as CheckoutData;
    const payment = rz.pay(order.providerOrderId);
    jest.spyOn(interviewCreditService, 'grantPlanCredits').mockRejectedValueOnce(new Error('simulated ledger outage'));

    expect((await verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id))).status).toBe(503);
    expect(await UserSubscription.countDocuments({ paymentOrderId: order.paymentOrderId })).toBe(1);

    expect((await verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id))).status).toBe(200);
    const subscription = (await UserSubscription.findOne({ paymentOrderId: order.paymentOrderId }))!;
    expect(subscription.status).toBe('active');
    expect(await UserSubscription.countDocuments({ paymentOrderId: order.paymentOrderId })).toBe(1);
    expect(await InterviewCreditLedger.countDocuments({ userId: user._id, type: 'PLAN_GRANT', subscriptionId: subscription._id })).toBe(1);
  });
});

describe('QA-BL-054 — refunds are serialized and never exceed the payment', () => {
  async function paidOrder(label: string) {
    const { user, token } = await shopper(label);
    const order = await openOrder(token);
    const payment = rz.pay(order.providerOrderId);
    expect((await verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id))).status).toBe(200);
    return { user, order };
  }
  const refund = (adminToken: string, orderId: string, body: Record<string, unknown>) =>
    api().post(`${ADMIN_BASE}/payment-orders/${orderId}/refund`).set(authHeader(adminToken)).send(body);

  it('[TC-FIN-REF-001] concurrent full refunds: the provider is asked once; the others are refused while it is in progress or because nothing is left', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const { order } = await paidOrder('ref-concurrent');

    const results = await Promise.all([1, 2, 3].map(() => refund(adminToken, order.paymentOrderId, { reason: 'duplicate click' })));

    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 200)) expect([400, 409]).toContain(r.status);
    expect(rz.refundPayment).toHaveBeenCalledTimes(1);
    expect(await orderOf(order.paymentOrderId)).toMatchObject({ status: 'refunded', refundedAmountPaise: order.amountPaise });
  });

  it('[TC-FIN-REF-002] partial refunds add up; a refund above the remaining amount is refused before the provider is called', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const { order } = await paidOrder('ref-partial');
    const third = Math.floor(order.amountPaise / 3);

    expect((await refund(adminToken, order.paymentOrderId, { amountPaise: third, reason: 'part 1' })).status).toBe(200);
    expect((await refund(adminToken, order.paymentOrderId, { amountPaise: third, reason: 'part 2' })).status).toBe(200);
    const over = await refund(adminToken, order.paymentOrderId, { amountPaise: order.amountPaise, reason: 'too much' });
    expect(over.status).toBe(400);
    expect(rz.refundPayment).toHaveBeenCalledTimes(2);
    const stored = await orderOf(order.paymentOrderId);
    expect(stored).toMatchObject({ status: 'partially_refunded', refundedAmountPaise: 2 * third });
    expect(stored.refunds).toHaveLength(2);
    expect(stored.refundLock).toBeUndefined();
  });

  it('[TC-FIN-REF-003] a refund lock left by a crashed request blocks further refunds (409, asks for reconciliation) until reconciliation releases it', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const { order } = await paidOrder('ref-stale');
    await PaymentOrder.updateOne(
      { _id: order.paymentOrderId },
      { $set: { refundLock: { token: 'crashed', acquiredAt: new Date(Date.now() - REFUND_LOCK_TTL_MS - 60_000) } } }
    );

    const blocked = await refund(adminToken, order.paymentOrderId, { reason: 'after crash' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('REFUND_IN_PROGRESS');
    expect(rz.refundPayment).not.toHaveBeenCalled();

    const reconciled = await api().get(`${ADMIN_BASE}/payment-orders/${order.paymentOrderId}/reconcile`).set(authHeader(adminToken));
    expect(reconciled.status).toBe(200);
    expect((await orderOf(order.paymentOrderId)).refundLock).toBeUndefined();
    expect((await refund(adminToken, order.paymentOrderId, { reason: 'after reconcile' })).status).toBe(200);
    expect(rz.refundPayment).toHaveBeenCalledTimes(1);
  });

  it('[TC-FIN-REF-004] a provider refund failure releases the lock and records no refund', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const { order } = await paidOrder('ref-provider-fail');
    rz.refundPayment.mockRejectedValueOnce(new Error('provider unavailable'));

    const failed = await refund(adminToken, order.paymentOrderId, { reason: 'provider down' });
    expect(failed.status).toBeGreaterThanOrEqual(500);
    const stored = await orderOf(order.paymentOrderId);
    expect(stored.status).toBe('paid');
    expect(stored.refundLock).toBeUndefined();
    expect(stored.refundedAmountPaise ?? 0).toBe(0);

    expect((await refund(adminToken, order.paymentOrderId, { reason: 'retry' })).status).toBe(200);
  });
});

describe('Audit finding 9 — user credit ledger claims the idempotency key before touching the balance', () => {
  afterEach(() => restoreRaceBarriers());

  it('[TC-FIN-CRD-001] concurrent same-key credit operations change the balance once, and every ledger row\'s balanceAfter is a balance that really existed', async () => {
    const { user } = await shopper('crd-claim-first');
    const userId = user._id.toString();
    // Deterministic: hold balance writes until two same-user mutations arrive, so a duplicate that slipped past the
    // idempotency check would be caught mutating the balance alongside the original.
    raceBarrier({ model: 'InterviewCreditBalance', op: 'findOneAndUpdate', where: (f) => sameId(f.userId, user._id), timeoutMs: 750 });

    const results = await Promise.allSettled([
      interviewCreditService.addCredits({ userId, amount: 3, type: 'ADMIN_ADJUSTMENT', idempotencyKey: 'ticket-77' }),
      interviewCreditService.addCredits({ userId, amount: 3, type: 'ADMIN_ADJUSTMENT', idempotencyKey: 'ticket-77' }),
      interviewCreditService.addCredits({ userId, amount: 3, type: 'ADMIN_ADJUSTMENT', idempotencyKey: 'ticket-77' }),
    ]);
    for (const r of results) {
      if (r.status === 'rejected') expect((r.reason as { statusCode?: number }).statusCode).toBe(409);
    }
    expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
    expect(await balanceOf(user._id)).toBe(4);

    const rows = await InterviewCreditLedger.find({ userId: user._id }).sort({ createdAt: 1, _id: 1 }).lean();
    let running = 0;
    for (const row of rows) {
      running += row.amount;
      expect(row.balanceAfter).toBe(running);
    }
    expect(rows.filter((r) => r.idempotencyKey === 'ticket-77')).toHaveLength(1);
  });

  it('[TC-FIN-CRD-002] a failed ledger write releases the key and reverses the balance; a retry with the same key then applies once', async () => {
    const { user } = await shopper('crd-release');
    const userId = user._id.toString();
    jest.spyOn(InterviewCreditLedger, 'create').mockRejectedValueOnce(new Error('simulated insert failure') as never);

    await expect(interviewCreditService.addCredits({ userId, amount: 5, type: 'ADMIN_ADJUSTMENT', idempotencyKey: 'ticket-88' })).rejects.toThrow('simulated insert failure');
    expect(await balanceOf(user._id)).toBe(1);

    const row = await interviewCreditService.addCredits({ userId, amount: 5, type: 'ADMIN_ADJUSTMENT', idempotencyKey: 'ticket-88' });
    expect(row.balanceAfter).toBe(6);
    expect(await balanceOf(user._id)).toBe(6);
    const again = await interviewCreditService.addCredits({ userId, amount: 5, type: 'ADMIN_ADJUSTMENT', idempotencyKey: 'ticket-88' });
    expect(String(again._id)).toBe(String(row._id));
    expect(await balanceOf(user._id)).toBe(6);
  });
});
