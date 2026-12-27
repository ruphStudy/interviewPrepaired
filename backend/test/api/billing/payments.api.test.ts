/**
 * Payment verification, settlement, credit consistency and Razorpay webhooks over HTTP
 * (QA Phase 2, group B, module M04).
 *
 * The payment provider is faked ONLY at its boundary (./fakeRazorpay): signatures are computed and checked by the
 * product's own RazorpayPaymentProvider with labelled test secrets; createOrder/fetchPayment are in-memory spies.
 * Credits, ledger rows, subscriptions and webhook event records are asserted in the database after every step.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { createUserWithToken, authHeader } from '../helpers/factories';
import { installFakeRazorpay, FakeRazorpay, paymentEvent, refundEvent } from './fakeRazorpay';
import { checkoutPack, checkoutPlan, purchase, verify, sendRazorpayWebhook, CheckoutData } from './flows';
import { PaymentOrder } from '../../../src/models/PaymentOrder.model';
import { PaymentWebhookEvent } from '../../../src/models/PaymentWebhookEvent.model';
import { InterviewCreditLedger } from '../../../src/models/InterviewCreditLedger.model';
import { InterviewCreditBalance } from '../../../src/models/InterviewCreditBalance.model';
import { UserSubscription } from '../../../src/models/UserSubscription.model';
import { UserSubscriptionHistory } from '../../../src/models/UserSubscriptionHistory.model';
import { interviewCreditService } from '../../../src/services/InterviewCreditService';

let rz: FakeRazorpay;
beforeEach(() => {
  rz = installFakeRazorpay();
});
afterEach(() => rz.restore());

/** A verified account that has opened its account page once, so it holds the lifetime FREE plan and its 1 starter credit. */
async function shopper(label = 'shopper') {
  const { user, token } = await createUserWithToken({ label });
  expect((await api().get('/api/v1/subscription/me').set(authHeader(token))).status).toBe(200);
  expect(await balanceOf(user._id)).toBe(1);
  return { user, token };
}

const balanceOf = async (userId: Types.ObjectId | string) => (await InterviewCreditBalance.findOne({ userId }))?.balance ?? 0;
const packGrants = (orderId: string) => InterviewCreditLedger.countDocuments({ type: 'PACK_GRANT', referenceId: orderId });

async function openOrder(token: string, pack = 'SMALL'): Promise<CheckoutData> {
  const res = await checkoutPack(token, pack);
  expect(res.status).toBe(200);
  return res.body.data;
}

describe('Checkout callback verification (POST /billing/payments/verify)', () => {
  it('[TC-PAY-001] a captured credit-pack payment settles the order and grants the pack credits once, with a matching ledger row', async () => {
    const { user, token } = await shopper();
    const { order, payment, verified } = await purchase(rz, token, { pack: 'SMALL' });

    expect(verified.body.data).toEqual({ paymentOrderId: order.paymentOrderId, purchaseType: 'credit_pack', status: 'paid', creditPackCode: 'SMALL', credits: { balance: 6 }, fulfillmentStatus: 'fulfilled' });
    expect(rz.fetchPayment).toHaveBeenCalledWith(payment.id);
    const stored = await PaymentOrder.findById(order.paymentOrderId);
    expect(stored).toMatchObject({ status: 'paid', providerPaymentId: payment.id });
    expect(stored!.paidAt).toBeInstanceOf(Date);

    const grant = await InterviewCreditLedger.findOne({ userId: user._id, type: 'PACK_GRANT' });
    expect(grant).toMatchObject({ amount: 5, balanceAfter: 6, referenceType: 'pack', referenceId: order.paymentOrderId, idempotencyKey: `pack-grant:${order.paymentOrderId}` });
    expect(await balanceOf(user._id)).toBe(6);

    const credits = await api().get('/api/v1/subscription/credits').set(authHeader(token));
    expect(credits.body.data.balance).toBe(6);
    expect(credits.body.data.recentTransactions[0]).toMatchObject({ type: 'PACK_GRANT', amount: 5, balanceAfter: 6 });
  });

  it('[TC-PAY-002] replaying the same verification returns the same settled result and never grants again', async () => {
    const { user, token } = await shopper();
    const { order, payment } = await purchase(rz, token, { pack: 'MEDIUM' });
    const sig = rz.signPayment(order.providerOrderId, payment.id);
    for (let i = 0; i < 3; i++) {
      const again = await verify(token, order, payment.id, sig);
      expect(again.status).toBe(200);
      expect(again.body.data).toMatchObject({ status: 'paid', credits: { balance: 11 } });
    }
    expect(await packGrants(order.paymentOrderId)).toBe(1);
    expect(await balanceOf(user._id)).toBe(11);
  });

  it('[TC-PAY-003] three simultaneous verifications racing a payment.captured webhook for one order credit it exactly once', async () => {
    const { user, token } = await shopper();
    const order = await openOrder(token, 'LARGE');
    const payment = rz.pay(order.providerOrderId);
    const sig = rz.signPayment(order.providerOrderId, payment.id);
    const body = paymentEvent('payment.captured', { id: payment.id, orderId: order.providerOrderId, amountPaise: order.amountPaise });

    const results = await Promise.all([
      verify(token, order, payment.id, sig),
      verify(token, order, payment.id, sig),
      sendRazorpayWebhook(body, rz.signWebhook(body)),
      verify(token, order, payment.id, sig),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(await packGrants(order.paymentOrderId)).toBe(1);
    expect(await balanceOf(user._id)).toBe(26);
    expect(await InterviewCreditLedger.countDocuments({ userId: user._id })).toBe(2); // FREE starter + one pack grant
  });

  it('[TC-PAY-004] a forged signature fails the order without contacting the provider or granting anything', async () => {
    const { user, token } = await shopper();
    const order = await openOrder(token);
    const payment = rz.pay(order.providerOrderId);
    const res = await verify(token, order, payment.id, rz.signPayment(order.providerOrderId, 'pay_somethingElse'));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PAYMENT_SIGNATURE_INVALID');
    expect(rz.fetchPayment).not.toHaveBeenCalled();
    expect(await PaymentOrder.findById(order.paymentOrderId)).toMatchObject({ status: 'failed', failureCode: 'SIGNATURE_INVALID' });
    expect(await packGrants(order.paymentOrderId)).toBe(0);
    expect(await balanceOf(user._id)).toBe(1);
  });

  it('[TC-PAY-005] an amount or currency that differs from the order at the provider fails verification (client amounts are never trusted)', async () => {
    const { user, token } = await shopper();
    const cheap = await openOrder(token, 'LARGE');
    const underpaid = rz.pay(cheap.providerOrderId, { amountPaise: 100 });
    const r1 = await verify(token, cheap, underpaid.id, rz.signPayment(cheap.providerOrderId, underpaid.id));
    expect(r1.status).toBe(400);
    expect(r1.body.code).toBe('PAYMENT_VERIFICATION_FAILED');
    expect(await PaymentOrder.findById(cheap.paymentOrderId)).toMatchObject({ status: 'failed', failureCode: 'AMOUNT_MISMATCH' });

    const usd = await openOrder(token, 'SMALL');
    const wrongCurrency = rz.pay(usd.providerOrderId, { currency: 'USD' });
    const r2 = await verify(token, usd, wrongCurrency.id, rz.signPayment(usd.providerOrderId, wrongCurrency.id));
    expect(r2.status).toBe(400);
    expect(await PaymentOrder.findById(usd.paymentOrderId)).toMatchObject({ status: 'failed', failureCode: 'AMOUNT_MISMATCH' });
    expect(await balanceOf(user._id)).toBe(1);
  });

  it('[TC-PAY-006] a payment the provider reports as failed is refused; an authorized (not yet captured) payment grants nothing until the provider confirms capture', async () => {
    const { user, token } = await shopper();
    const declined = await openOrder(token, 'SINGLE');
    const failedPayment = rz.pay(declined.providerOrderId, { status: 'failed' });
    const r1 = await verify(token, declined, failedPayment.id, rz.signPayment(declined.providerOrderId, failedPayment.id));
    expect(r1.status).toBe(400);
    expect(r1.body.code).toBe('PAYMENT_FAILED');
    expect(await PaymentOrder.findById(declined.paymentOrderId)).toMatchObject({ status: 'failed', failureCode: 'failed' });

    const authorized = await openOrder(token, 'SINGLE');
    const authPayment = rz.pay(authorized.providerOrderId, { status: 'authorized' });
    const r2 = await verify(token, authorized, authPayment.id, rz.signPayment(authorized.providerOrderId, authPayment.id));
    // Phase 2A (QA-BL-048): settlement requires a captured payment; authorized money can still be auto-refunded.
    expect({ status: r2.status, code: r2.body.code }).toEqual({ status: 409, code: 'PAYMENT_PENDING_CAPTURE' });
    expect(await balanceOf(user._id)).toBe(1);
    expect((await PaymentOrder.findById(authorized.paymentOrderId).lean())!.status).toBe('payment_pending');
    const captured = paymentEvent('payment.captured', { id: authPayment.id, orderId: authorized.providerOrderId, amountPaise: authorized.amountPaise });
    expect((await sendRazorpayWebhook(captured, rz.signWebhook(captured))).status).toBe(200);
    expect(await balanceOf(user._id)).toBe(2);
    expect((await PaymentOrder.findById(authorized.paymentOrderId).lean())!.status).toBe('paid');
  });

  it('[TC-PAY-007] a provider order id or payment that belongs to a different order is a PAYMENT_ORDER_MISMATCH and changes nothing', async () => {
    const { user, token } = await shopper();
    const mine = await openOrder(token, 'LARGE');
    const cheapOrder = await openOrder(token, 'SINGLE');
    const cheapPayment = rz.pay(cheapOrder.providerOrderId);

    const wrongOrderId = await verify(token, { ...mine, providerOrderId: cheapOrder.providerOrderId }, cheapPayment.id, rz.signPayment(cheapOrder.providerOrderId, cheapPayment.id));
    expect(wrongOrderId.status).toBe(400);
    expect(wrongOrderId.body.code).toBe('PAYMENT_ORDER_MISMATCH');

    // Payment of the cheap order presented for the expensive one (even with a signature valid for that pairing).
    const swapped = await verify(token, mine, cheapPayment.id, rz.signPayment(mine.providerOrderId, cheapPayment.id));
    expect(swapped.status).toBe(400);
    expect(swapped.body.code).toBe('PAYMENT_ORDER_MISMATCH');
    expect(await PaymentOrder.findById(mine.paymentOrderId)).toMatchObject({ status: 'provider_created' });
    expect(await balanceOf(user._id)).toBe(1);
  });

  it('[TC-PAY-008] verifying another user\'s order is 404 and leaves it untouched; malformed bodies are 400; guests are 401', async () => {
    const owner = await shopper('owner');
    const intruder = await shopper('intruder');
    const order = await openOrder(owner.token, 'SMALL');
    const payment = rz.pay(order.providerOrderId);
    const sig = rz.signPayment(order.providerOrderId, payment.id);

    const stolen = await verify(intruder.token, order, payment.id, sig);
    expect(stolen.status).toBe(404);
    expect(stolen.body.code).toBe('PAYMENT_ORDER_NOT_FOUND');
    expect(await PaymentOrder.findById(order.paymentOrderId)).toMatchObject({ status: 'provider_created' });
    expect(await balanceOf(intruder.user._id)).toBe(1);

    const bad = await api().post('/api/v1/billing/payments/verify').set(authHeader(owner.token)).send({ paymentOrderId: 'nope', razorpay_order_id: '', razorpay_payment_id: 'x' });
    expect(bad.status).toBe(400);
    expect([...new Set(bad.body.errors.map((e: { field: string }) => e.field))].sort()).toEqual(['paymentOrderId', 'razorpay_order_id', 'razorpay_signature']);
    expect((await api().post('/api/v1/billing/payments/verify').send({})).status).toBe(401);

    // The owner can still complete it afterwards.
    expect((await verify(owner.token, order, payment.id, sig)).status).toBe(200);
    expect(await balanceOf(owner.user._id)).toBe(6);
  });

  it('[TC-PAY-009] buying a plan activates it, closes the FREE plan, grants the plan credits once and writes an upgrade history row', async () => {
    const { user, token } = await shopper();
    const before = Date.now();
    const { order, payment, verified } = await purchase(rz, token, { plan: 'PRO' });
    expect(verified.body.data).toMatchObject({ purchaseType: 'subscription', status: 'paid', planCode: 'PRO', plan: { code: 'PRO' }, subscription: { status: 'active' }, credits: { balance: 11 } });

    const current = await UserSubscription.find({ userId: user._id, status: 'active' });
    expect(current).toHaveLength(1);
    expect(current[0]).toMatchObject({ planCode: 'PRO', source: 'payment', autoRenew: true, cancelAtPeriodEnd: false });
    const periodDays = (current[0].currentPeriodEnd!.getTime() - current[0].currentPeriodStart.getTime()) / 86400000;
    expect(periodDays).toBeGreaterThanOrEqual(28);
    expect(periodDays).toBeLessThanOrEqual(31);
    expect(current[0].currentPeriodStart.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(await UserSubscription.findOne({ userId: user._id, planCode: 'FREE' })).toMatchObject({ status: 'cancelled' });

    const history = await UserSubscriptionHistory.findOne({ userId: user._id, action: 'upgrade' });
    expect(history).toMatchObject({ previousPlanCode: 'FREE', nextPlanCode: 'PRO', source: 'payment', externalReference: payment.id });
    expect(await InterviewCreditLedger.countDocuments({ userId: user._id, type: 'PLAN_GRANT', amount: 10 })).toBe(1);

    const me = await api().get('/api/v1/subscription/me').set(authHeader(token));
    expect(me.body.data).toMatchObject({ plan: { code: 'PRO', includedInterviews: 10 }, subscription: { status: 'active', source: 'payment', autoRenew: true }, credits: { balance: 11 } });
    expect((await verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id))).body.data.credits.balance).toBe(11);
  });

  it('[TC-PAY-010] with the provider unconfigured, verification is 503 PAYMENT_PROVIDER_UNAVAILABLE and the order stays open', async () => {
    const { token } = await shopper();
    const order = await openOrder(token);
    const payment = rz.pay(order.providerOrderId);
    const sig = rz.signPayment(order.providerOrderId, payment.id);
    rz.restore();
    const res = await verify(token, order, payment.id, sig);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('PAYMENT_PROVIDER_UNAVAILABLE');
    expect(await PaymentOrder.findById(order.paymentOrderId)).toMatchObject({ status: 'provider_created' });
    rz = installFakeRazorpay();
  });
});

describe('Credit balance and ledger consistency', () => {
  it('[TC-PAY-011] after purchases, consumption, a refund and a refused over-spend, the balance equals the ledger sum and every balanceAfter chains', async () => {
    const { user, token } = await shopper();
    await purchase(rz, token, { pack: 'SMALL' });
    await purchase(rz, token, { pack: 'MEDIUM' });
    // Consumption and refunds are triggered by interview start/failure (group C); exercised here through the same
    // InterviewCreditService that those routes call, then read back over HTTP.
    const interviewId = new Types.ObjectId().toString();
    await interviewCreditService.consumeCredits({ userId: user._id.toString(), amount: 1, interviewId, idempotencyKey: `qa-consume:${interviewId}` });
    await interviewCreditService.consumeCredits({ userId: user._id.toString(), amount: 1, interviewId, idempotencyKey: `qa-consume:${interviewId}` }); // retried start: no double debit
    await interviewCreditService.consumeCredits({ userId: user._id.toString(), amount: 2 });
    await interviewCreditService.refundCredits({ userId: user._id.toString(), amount: 1, interviewId, idempotencyKey: `qa-refund:${interviewId}` });
    await expect(interviewCreditService.consumeCredits({ userId: user._id.toString(), amount: 100 })).rejects.toMatchObject({ statusCode: 402, code: 'INSUFFICIENT_INTERVIEW_CREDITS' }); // QA-BL-317: was 400

    const expected = 1 + 5 + 10 - 1 - 2 + 1;
    const history = await api().get('/api/v1/subscription/credits/history?limit=100').set(authHeader(token));
    expect(history.status).toBe(200);
    expect(history.body.data.total).toBe(6);
    const rows = [...history.body.data.transactions].reverse(); // oldest first
    expect(rows.map((r: { type: string }) => r.type)).toEqual(['PLAN_GRANT', 'PACK_GRANT', 'PACK_GRANT', 'CONSUME', 'CONSUME', 'REFUND']);
    let running = 0;
    for (const row of rows) {
      running += row.amount;
      expect(row.balanceAfter).toBe(running);
    }
    expect(running).toBe(expected);
    expect((await api().get('/api/v1/subscription/credits').set(authHeader(token))).body.data.balance).toBe(expected);
    expect(await balanceOf(user._id)).toBe(expected);
  });

  it('[TC-PAY-012] simultaneous consumption can never overdraw: with 2 credits only 2 of 5 parallel debits succeed', async () => {
    const { user } = await shopper();
    await interviewCreditService.addCredits({ userId: user._id.toString(), amount: 1, type: 'ADMIN_ADJUSTMENT' });
    const outcomes = await Promise.allSettled([1, 2, 3, 4, 5].map(() => interviewCreditService.consumeCredits({ userId: user._id.toString(), amount: 1 })));
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(2);
    expect(await balanceOf(user._id)).toBe(0);
    expect(await InterviewCreditLedger.countDocuments({ userId: user._id, type: 'CONSUME' })).toBe(2);
  });
});

describe('Razorpay webhook (POST /billing/webhooks/razorpay)', () => {
  it('[TC-PAY-013] with no provider configured the webhook is 503 and records nothing', async () => {
    rz.restore();
    const before = await PaymentWebhookEvent.countDocuments();
    const res = await sendRazorpayWebhook(paymentEvent('payment.captured', { id: 'pay_QAx', orderId: 'order_QAx', amountPaise: 100 }), 'abc');
    expect(res.status).toBe(503);
    expect(await PaymentWebhookEvent.countDocuments()).toBe(before);
    rz = installFakeRazorpay();
  });

  it('[TC-PAY-014] a missing or wrong signature is rejected with 400, settles nothing and writes nothing (QA-BL-059: authentication before any database write)', async () => {
    const { user, token } = await shopper();
    const order = await openOrder(token);
    const payment = rz.pay(order.providerOrderId);
    const forged = paymentEvent('payment.captured', { id: payment.id, orderId: order.providerOrderId, amountPaise: order.amountPaise }, 1700000001);
    const unsigned = paymentEvent('payment.captured', { id: payment.id, orderId: order.providerOrderId, amountPaise: order.amountPaise }, 1700000002);

    const r1 = await sendRazorpayWebhook(forged, rz.signWebhook(forged + ' '));
    const r2 = await sendRazorpayWebhook(unsigned);
    expect([r1.status, r2.status]).toEqual([400, 400]);
    expect(r1.body).toEqual({ success: false, message: 'Invalid signature' });
    expect(await PaymentOrder.findById(order.paymentOrderId)).toMatchObject({ status: 'provider_created' });
    expect(await balanceOf(user._id)).toBe(1);
    expect(await PaymentWebhookEvent.countDocuments({ providerOrderId: order.providerOrderId })).toBe(0);
  });

  it('[TC-PAY-015] a correctly signed body that is not JSON is a 400 invalid payload', async () => {
    const raw = 'not-json{';
    const res = await sendRazorpayWebhook(raw, rz.signWebhook(raw));
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Invalid webhook payload');
  });

  it('[TC-PAY-016] payment.captured alone (shopper closed the tab before the callback) settles the order and grants credits; a later callback is idempotent', async () => {
    const { user, token } = await shopper();
    const order = await openOrder(token, 'MEDIUM');
    const payment = rz.pay(order.providerOrderId);
    const body = paymentEvent('payment.captured', { id: payment.id, orderId: order.providerOrderId, amountPaise: order.amountPaise });
    const res = await sendRazorpayWebhook(body, rz.signWebhook(body));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, message: 'Webhook received' });
    expect(await PaymentOrder.findById(order.paymentOrderId)).toMatchObject({ status: 'paid', providerPaymentId: payment.id });
    expect(await balanceOf(user._id)).toBe(11);
    expect(await PaymentWebhookEvent.findOne({ providerPaymentId: payment.id })).toMatchObject({ eventType: 'payment.captured', signatureVerified: true, processingStatus: 'processed' });

    const late = await verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id));
    expect(late.status).toBe(200);
    expect(await packGrants(order.paymentOrderId)).toBe(1);
    expect(await balanceOf(user._id)).toBe(11);
  });

  it('[TC-PAY-017] an identical redelivery is acknowledged as already processed; a re-sent event with a new envelope still grants once', async () => {
    const { user, token } = await shopper();
    const order = await openOrder(token, 'SMALL');
    const payment = rz.pay(order.providerOrderId);
    const body = paymentEvent('payment.captured', { id: payment.id, orderId: order.providerOrderId, amountPaise: order.amountPaise }, 1700000100);
    const sig = rz.signWebhook(body);

    expect((await sendRazorpayWebhook(body, sig)).status).toBe(200);
    const replay = await sendRazorpayWebhook(body, sig);
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual({ success: true, message: 'Event already processed' });
    expect(await PaymentWebhookEvent.countDocuments({ providerPaymentId: payment.id })).toBe(1);

    const resent = paymentEvent('payment.captured', { id: payment.id, orderId: order.providerOrderId, amountPaise: order.amountPaise }, 1700000200);
    expect((await sendRazorpayWebhook(resent, rz.signWebhook(resent))).status).toBe(200);
    expect(await PaymentWebhookEvent.countDocuments({ providerPaymentId: payment.id })).toBe(2);
    expect(await packGrants(order.paymentOrderId)).toBe(1);
    expect(await balanceOf(user._id)).toBe(6);
  });

  it('[TC-PAY-018] payment.failed marks an open order failed with the provider reason; a stale failure after payment never un-settles it', async () => {
    const { token } = await shopper();
    const open = await openOrder(token, 'SINGLE');
    const failed = paymentEvent('payment.failed', { id: 'pay_QAdeclined1', orderId: open.providerOrderId, amountPaise: open.amountPaise, errorCode: 'BAD_REQUEST_ERROR', errorDescription: 'Card declined by bank' });
    expect((await sendRazorpayWebhook(failed, rz.signWebhook(failed))).status).toBe(200);
    expect(await PaymentOrder.findById(open.paymentOrderId)).toMatchObject({ status: 'failed', failureCode: 'BAD_REQUEST_ERROR', failureMessage: 'Card declined by bank' });

    const { order: paid } = await purchase(rz, token, { pack: 'SINGLE' });
    const stale = paymentEvent('payment.failed', { id: 'pay_QAstale', orderId: paid.providerOrderId, amountPaise: paid.amountPaise, errorCode: 'GATEWAY_ERROR' });
    expect((await sendRazorpayWebhook(stale, rz.signWebhook(stale))).status).toBe(200);
    expect(await PaymentOrder.findById(paid.paymentOrderId)).toMatchObject({ status: 'paid' });
    expect(await PaymentWebhookEvent.findOne({ providerPaymentId: 'pay_QAstale' })).toMatchObject({ processingStatus: 'ignored' });
  });

  it('[TC-PAY-019] unknown or reserved event types and events for unknown orders are acknowledged, recorded as ignored and change nothing', async () => {
    const { user, token } = await shopper();
    const order = await openOrder(token);
    const bodies = [
      JSON.stringify({ event: 'order.paid', payload: { order: { entity: { id: order.providerOrderId } } }, created_at: 1700000300 }),
      JSON.stringify({ event: 'subscription.charged', payload: {}, created_at: 1700000301 }),
      JSON.stringify({ event: 'payment.dispute.created', payload: { payment: { entity: { id: 'pay_QAdisp', order_id: order.providerOrderId } } }, created_at: 1700000302 }),
      paymentEvent('payment.captured', { id: 'pay_QAghost', orderId: 'order_QAdoesNotExist', amountPaise: 100 }),
    ];
    for (const body of bodies) {
      const res = await sendRazorpayWebhook(body, rz.signWebhook(body));
      expect(res.status).toBe(200);
    }
    const recorded = await PaymentWebhookEvent.find({ createdAt: { $gte: new Date(Date.now() - 60000) }, eventType: { $in: ['order.paid', 'subscription.charged', 'payment.dispute.created', 'unknown'] } }).sort({ createdAt: 1 });
    expect(recorded.map((e) => e.processingStatus)).toEqual(['ignored', 'ignored', 'ignored']);
    // A signed body without an event type is malformed (QA-BL-059): 400 and nothing recorded.
    const eventless = JSON.stringify({ payload: {}, created_at: 1700000303 });
    expect((await sendRazorpayWebhook(eventless, rz.signWebhook(eventless))).status).toBe(400);
    expect(await PaymentWebhookEvent.countDocuments({ eventType: 'unknown' })).toBe(0);
    expect(await PaymentWebhookEvent.findOne({ providerPaymentId: 'pay_QAghost' })).toMatchObject({ processingStatus: 'ignored' });
    expect(await PaymentOrder.findById(order.paymentOrderId)).toMatchObject({ status: 'provider_created' });
    expect(await balanceOf(user._id)).toBe(1);
  });

  it('[TC-PAY-020] refund.processed marks the order refunded or partially refunded; the receipt reflects it and the order can no longer be verified', async () => {
    const { token } = await shopper();
    const full = await purchase(rz, token, { pack: 'SMALL' });
    const fullBody = refundEvent({ id: full.payment.id, amountPaise: 39900, amountRefunded: 39900 });
    expect((await sendRazorpayWebhook(fullBody, rz.signWebhook(fullBody))).status).toBe(200);
    const refunded = await PaymentOrder.findById(full.order.paymentOrderId);
    expect(refunded).toMatchObject({ status: 'refunded', refundedAmountPaise: 39900 });
    expect(refunded!.refundedAt).toBeInstanceOf(Date);
    const receipt = await api().get(`/api/v1/billing/orders/${full.order.paymentOrderId}/receipt`).set(authHeader(token));
    expect(receipt.status).toBe(200);
    expect(receipt.body.data.paymentStatus).toBe('refunded');
    const reverify = await verify(token, full.order, full.payment.id, rz.signPayment(full.order.providerOrderId, full.payment.id));
    expect(reverify.status).toBe(400);
    expect(reverify.body.code).toBe('PAYMENT_ALREADY_SETTLED');

    const part = await purchase(rz, token, { pack: 'MEDIUM' });
    const partBody = refundEvent({ id: part.payment.id, amountPaise: 69900, amountRefunded: 10000 });
    expect((await sendRazorpayWebhook(partBody, rz.signWebhook(partBody))).status).toBe(200);
    expect(await PaymentOrder.findById(part.order.paymentOrderId)).toMatchObject({ status: 'partially_refunded', refundedAmountPaise: 10000 });

    const ghost = refundEvent({ id: 'pay_QAunknown', amountPaise: 100, amountRefunded: 100 });
    expect((await sendRazorpayWebhook(ghost, rz.signWebhook(ghost))).status).toBe(200);
    expect(await PaymentWebhookEvent.findOne({ providerPaymentId: 'pay_QAunknown' })).toMatchObject({ processingStatus: 'ignored' });
  });

  it('[TC-PAY-021] a subscription paid only through the webhook is activated with its plan credits', async () => {
    const { user, token } = await shopper();
    const res = await checkoutPlan(token, 'BASIC');
    const order = res.body.data as CheckoutData;
    const payment = rz.pay(order.providerOrderId);
    const body = paymentEvent('payment.captured', { id: payment.id, orderId: order.providerOrderId, amountPaise: order.amountPaise });
    expect((await sendRazorpayWebhook(body, rz.signWebhook(body))).status).toBe(200);
    const me = await api().get('/api/v1/subscription/me').set(authHeader(token));
    expect(me.body.data).toMatchObject({ plan: { code: 'BASIC' }, subscription: { status: 'active', source: 'payment' }, credits: { balance: 5 } });
    expect(await UserSubscription.countDocuments({ userId: user._id, status: 'active' })).toBe(1);
  });
});
