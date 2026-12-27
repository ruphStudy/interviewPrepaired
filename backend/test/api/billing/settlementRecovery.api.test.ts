/**
 * QA-BL-048 (Phase 2A): payment settlement lifecycle after a failed attempt.
 *
 * A Razorpay order stays payable after a declined attempt, so a later captured payment on the SAME order must settle
 * it exactly once. Settlement requires a provider-confirmed CAPTURED payment for the order's exact amount and currency
 * (callback: signature + provider fetch; webhook: signed event body). Terminal orders (paid, refunded) are never
 * downgraded, and concurrent verify + webhook deliveries never grant twice.
 * The payment provider is faked only at its boundary (./fakeRazorpay); signatures use the product's own code.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { createUserWithToken, authHeader } from '../helpers/factories';
import { installFakeRazorpay, FakeRazorpay, paymentEvent, refundEvent } from './fakeRazorpay';
import { checkoutPack, verify, sendRazorpayWebhook, CheckoutData } from './flows';
import { PaymentOrder } from '../../../src/models/PaymentOrder.model';
import { PaymentWebhookEvent } from '../../../src/models/PaymentWebhookEvent.model';
import { InterviewCreditLedger } from '../../../src/models/InterviewCreditLedger.model';
import { InterviewCreditBalance } from '../../../src/models/InterviewCreditBalance.model';

let rz: FakeRazorpay;
beforeEach(() => {
  rz = installFakeRazorpay();
});
afterEach(() => rz.restore());

const balanceOf = async (userId: Types.ObjectId) => (await InterviewCreditBalance.findOne({ userId }))?.balance ?? 0;
const packGrants = (orderId: string) => InterviewCreditLedger.countDocuments({ type: 'PACK_GRANT', referenceId: orderId });
const orderOf = async (id: string) => (await PaymentOrder.findById(id).lean())!;

async function shopper(label: string) {
  const u = await createUserWithToken({ label });
  expect((await api().get('/api/v1/subscription/me').set(authHeader(u.token))).status).toBe(200);
  expect(await balanceOf(u.user._id)).toBe(1);
  return u;
}
async function openOrder(token: string, pack = 'SMALL'): Promise<CheckoutData> {
  const res = await checkoutPack(token, pack);
  expect(res.status).toBe(200);
  return res.body.data;
}
const declinedWebhook = async (order: CheckoutData) => {
  const body = paymentEvent('payment.failed', { id: `pay_QAdeclined${order.paymentOrderId.slice(-6)}`, orderId: order.providerOrderId, amountPaise: order.amountPaise, errorCode: 'BAD_REQUEST_ERROR' });
  expect((await sendRazorpayWebhook(body, rz.signWebhook(body))).status).toBe(200);
  expect((await orderOf(order.paymentOrderId)).status).toBe('failed');
};

describe('QA-BL-048 settlement after a failed attempt', () => {
  it('[TC-PAY-030] a declined attempt then a captured retry settles through the callback alone: paid, failure fields cleared, credits granted once', async () => {
    const { user, token } = await shopper('settle-callback');
    const order = await openOrder(token);
    await declinedWebhook(order);

    const payment = rz.pay(order.providerOrderId);
    const res = await verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id));
    expect(res.status).toBe(200);
    const stored = await orderOf(order.paymentOrderId);
    expect(stored).toMatchObject({ status: 'paid', providerPaymentId: payment.id });
    expect(stored.failureCode).toBeUndefined();
    expect(stored.failureMessage).toBeUndefined();
    expect(await balanceOf(user._id)).toBe(6);
    expect(await packGrants(order.paymentOrderId)).toBe(1);
  });

  it('[TC-PAY-031] after a declined attempt, the captured webhook and the callback for the retry racing each other grant exactly once', async () => {
    const { user, token } = await shopper('settle-race');
    const order = await openOrder(token);
    await declinedWebhook(order);
    const payment = rz.pay(order.providerOrderId);
    const captured = paymentEvent('payment.captured', { id: payment.id, orderId: order.providerOrderId, amountPaise: order.amountPaise });

    const [hook, cb1, cb2] = await Promise.all([
      sendRazorpayWebhook(captured, rz.signWebhook(captured)),
      verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id)),
      verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id)),
    ]);
    expect([hook.status, cb1.status, cb2.status]).toEqual([200, 200, 200]);
    expect((await orderOf(order.paymentOrderId)).status).toBe('paid');
    expect(await packGrants(order.paymentOrderId)).toBe(1);
    expect(await balanceOf(user._id)).toBe(6);
  });

  it('[TC-PAY-032] a signed payment.captured event whose amount or currency differs from the order never settles; the correct payment still can', async () => {
    const { user, token } = await shopper('settle-amount');
    const order = await openOrder(token);
    const payment = rz.pay(order.providerOrderId);
    const short = paymentEvent('payment.captured', { id: payment.id, orderId: order.providerOrderId, amountPaise: order.amountPaise - 100 });
    expect((await sendRazorpayWebhook(short, rz.signWebhook(short))).status).toBe(200);
    expect((await orderOf(order.paymentOrderId)).status).not.toBe('paid');
    expect(await balanceOf(user._id)).toBe(1);
    const event = await PaymentWebhookEvent.findOne({ providerOrderId: order.providerOrderId, eventType: 'payment.captured' }).lean();
    expect(event).toMatchObject({ processingStatus: 'failed', failureReason: 'Captured payment amount or currency does not match the order' });

    const usd = JSON.stringify({ ...JSON.parse(paymentEvent('payment.captured', { id: payment.id, orderId: order.providerOrderId, amountPaise: order.amountPaise })), created_at: 1700000099 })
      .replace('"currency":"INR"', '"currency":"USD"');
    expect((await sendRazorpayWebhook(usd, rz.signWebhook(usd))).status).toBe(200);
    expect(await balanceOf(user._id)).toBe(1);

    expect((await verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id))).status).toBe(200);
    expect(await balanceOf(user._id)).toBe(6);
  });

  it('[TC-PAY-033] a signed payment.captured event that carries a non-captured payment status never settles', async () => {
    const { user, token } = await shopper('settle-status');
    const order = await openOrder(token);
    const payment = rz.pay(order.providerOrderId, { status: 'authorized' });
    const lying = paymentEvent('payment.captured', { id: payment.id, orderId: order.providerOrderId, amountPaise: order.amountPaise }).replace('"status":"captured"', '"status":"authorized"');
    expect((await sendRazorpayWebhook(lying, rz.signWebhook(lying))).status).toBe(200);
    expect((await orderOf(order.paymentOrderId)).status).not.toBe('paid');
    expect(await balanceOf(user._id)).toBe(1);
  });

  it('[TC-PAY-034] a late payment.failed never downgrades a paid order, and never touches a refunded one', async () => {
    const { user, token } = await shopper('settle-late-fail');
    const order = await openOrder(token);
    const payment = rz.pay(order.providerOrderId);
    expect((await verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id))).status).toBe(200);
    const late = paymentEvent('payment.failed', { id: 'pay_QAlateFail', orderId: order.providerOrderId, amountPaise: order.amountPaise });
    expect((await sendRazorpayWebhook(late, rz.signWebhook(late))).status).toBe(200);
    expect((await orderOf(order.paymentOrderId)).status).toBe('paid');

    const refund = refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: order.amountPaise });
    expect((await sendRazorpayWebhook(refund, rz.signWebhook(refund))).status).toBe(200);
    expect((await orderOf(order.paymentOrderId)).status).toBe('refunded');
    // Phase 2C (QA-BL-072): the full refund removed the unused pack credits (6 -> 1).
    expect(await balanceOf(user._id)).toBe(1);
    const later = paymentEvent('payment.failed', { id: 'pay_QAlaterFail', orderId: order.providerOrderId, amountPaise: order.amountPaise }, 1700000123);
    expect((await sendRazorpayWebhook(later, rz.signWebhook(later))).status).toBe(200);
    expect((await orderOf(order.paymentOrderId)).status).toBe('refunded');
    expect(await packGrants(order.paymentOrderId)).toBe(1);
    expect(await balanceOf(user._id)).toBe(1);
  });

  it('[TC-PAY-035] a second captured payment on an already-paid order grants nothing more and is reported for refund reconciliation', async () => {
    const { user, token } = await shopper('settle-double-pay');
    const order = await openOrder(token);
    const first = rz.pay(order.providerOrderId);
    expect((await verify(token, order, first.id, rz.signPayment(order.providerOrderId, first.id))).status).toBe(200);
    const second = rz.pay(order.providerOrderId);
    const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const body = paymentEvent('payment.captured', { id: second.id, orderId: order.providerOrderId, amountPaise: order.amountPaise });
      expect((await sendRazorpayWebhook(body, rz.signWebhook(body))).status).toBe(200);
      expect(errors).toHaveBeenCalledWith(
        expect.stringContaining('Second captured payment on an already-paid order'),
        expect.objectContaining({ settledPaymentId: first.id, duplicatePaymentId: second.id })
      );
    } finally {
      errors.mockRestore();
    }
    expect(await orderOf(order.paymentOrderId)).toMatchObject({ status: 'paid', providerPaymentId: first.id });
    expect(await packGrants(order.paymentOrderId)).toBe(1);
    expect(await balanceOf(user._id)).toBe(6);
  });

  it('[TC-PAY-036] a callback with a bad signature is refused and records the attempt, but the genuine callback for the same captured payment then settles once', async () => {
    const { user, token } = await shopper('settle-bad-sig');
    const order = await openOrder(token);
    const payment = rz.pay(order.providerOrderId);
    const bad = await verify(token, order, payment.id, 'garbled-signature');
    expect({ status: bad.status, code: bad.body.code }).toEqual({ status: 400, code: 'PAYMENT_SIGNATURE_INVALID' });
    expect(await orderOf(order.paymentOrderId)).toMatchObject({ status: 'failed', failureCode: 'SIGNATURE_INVALID' });
    expect(await balanceOf(user._id)).toBe(1);
    expect((await verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id))).status).toBe(200);
    expect(await orderOf(order.paymentOrderId)).toMatchObject({ status: 'paid' });
    expect(await packGrants(order.paymentOrderId)).toBe(1);
  });

  it('[TC-PAY-037] one user cannot settle another user\'s order with their own valid payment', async () => {
    const victim = await shopper('settle-victim');
    const attacker = await shopper('settle-attacker');
    const order = await openOrder(victim.token);
    const payment = rz.pay(order.providerOrderId);
    const res = await verify(attacker.token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id));
    expect(res.status).toBe(404);
    expect(await balanceOf(attacker.user._id)).toBe(1);
    expect(await balanceOf(victim.user._id)).toBe(1);
    expect((await orderOf(order.paymentOrderId)).status).not.toBe('paid');
  });
});
