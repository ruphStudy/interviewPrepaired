/**
 * B2C checkout, order history and receipts over HTTP (QA Phase 2, group B, module M04).
 *
 * Real Express app + real services on a per-file in-memory MongoDB. Only the payment provider boundary
 * (getPaymentProvider and the provider's network calls) is faked: see ./fakeRazorpay. No real payment is possible.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { api } from '../helpers/app';
import { createUserWithToken, authHeader } from '../helpers/factories';
import { installFakeRazorpay, FakeRazorpay, QA_RAZORPAY_KEY_ID } from './fakeRazorpay';
import { checkoutPack, checkoutPlan, newIdempotencyKey, purchase, verify, CheckoutData } from './flows';
import { PaymentOrder } from '../../../src/models/PaymentOrder.model';
import { CreditPack } from '../../../src/models/CreditPack.model';

let rz: FakeRazorpay;
beforeEach(() => {
  rz = installFakeRazorpay();
});
afterEach(() => rz.restore());

const SECRET_MARKERS = ['qa-phase2-key-secret-not-real', 'qa-phase2-webhook-secret-not-real', 'idempotencyKey', 'keySecret', 'webhookSecret'];

describe('Credit-pack catalogue', () => {
  it('[TC-BILL-001] GET /billing/credit-packs is public, sorted, priced in paise and rupees, and hides inactive packs', async () => {
    const res = await api().get('/api/v1/billing/credit-packs');
    expect(res.status).toBe(200);
    expect(res.body.data.map((p: { code: string }) => p.code)).toEqual(['SINGLE', 'SMALL', 'MEDIUM', 'LARGE']);
    for (const pack of res.body.data) {
      expect(Object.keys(pack).sort()).toEqual(['code', 'credits', 'description', 'name', 'priceInr', 'priceInrPaise']);
      expect(pack.priceInr).toBe(pack.priceInrPaise / 100);
    }
    expect(res.body.data.find((p: { code: string }) => p.code === 'SMALL')).toMatchObject({ credits: 5, priceInrPaise: 39900 });

    await CreditPack.updateOne({ code: 'LARGE' }, { $set: { active: false } });
    try {
      const after = await api().get('/api/v1/billing/credit-packs');
      expect(after.body.data.map((p: { code: string }) => p.code)).toEqual(['SINGLE', 'SMALL', 'MEDIUM']);
    } finally {
      await CreditPack.updateOne({ code: 'LARGE' }, { $set: { active: true } });
    }
  });
});

describe('Checkout', () => {
  it('[TC-BILL-002] credit-pack checkout prices the order server-side, persists it and creates exactly one provider order', async () => {
    const { user, token } = await createUserWithToken({ label: 'buyer' });
    const res = await api()
      .post('/api/v1/billing/checkout/credit-pack')
      .set(authHeader(token))
      .send({ creditPackCode: 'SMALL', idempotencyKey: newIdempotencyKey(), amountPaise: 1, currency: 'USD', userId: '000000000000000000000000', credits: 999 });

    expect(res.status).toBe(200);
    const data = res.body.data as CheckoutData;
    expect(data).toMatchObject({ amountPaise: 39900, currency: 'INR', purchaseType: 'credit_pack', creditPackCode: 'SMALL', keyId: QA_RAZORPAY_KEY_ID });
    expect(data.providerOrderId).toMatch(/^order_/);
    for (const marker of SECRET_MARKERS) expect(JSON.stringify(res.body)).not.toContain(marker);

    const order = await PaymentOrder.findById(data.paymentOrderId);
    expect(order).toMatchObject({ purchaseType: 'credit_pack', creditPackCode: 'SMALL', amountPaise: 39900, currency: 'INR', status: 'provider_created', provider: 'razorpay', buyerType: 'user' });
    expect(order!.userId.toString()).toBe(user._id.toString());
    expect(order!.providerOrderId).toBe(data.providerOrderId);
    expect(order!.receiptReference).toMatch(/^rcpt_[0-9a-f]{20}$/);

    expect(rz.createOrder).toHaveBeenCalledTimes(1);
    expect(rz.createOrder).toHaveBeenCalledWith({
      amountPaise: 39900,
      currency: 'INR',
      receipt: order!.receiptReference,
      notes: { paymentOrderId: data.paymentOrderId, purchaseType: 'credit_pack' },
    });
  });

  it('[TC-BILL-003] subscription checkout accepts a lower-case plan code, prices the plan server-side and records the plan', async () => {
    const { token } = await createUserWithToken({ label: 'buyer' });
    const res = await checkoutPlan(token, 'pro');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ amountPaise: 59900, currency: 'INR', purchaseType: 'subscription', planCode: 'PRO' });
    const order = await PaymentOrder.findById(res.body.data.paymentOrderId);
    expect(order).toMatchObject({ purchaseType: 'subscription', planCode: 'PRO', amountPaise: 59900, status: 'provider_created' });
    expect(order!.creditPackCode).toBeUndefined();
  });

  it('[TC-BILL-004] malformed checkout bodies are 400 with the failing field, and nothing is persisted or sent to the provider', async () => {
    const { user, token } = await createUserWithToken({ label: 'buyer' });
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['/credit-pack', { idempotencyKey: newIdempotencyKey() }, 'creditPackCode'],
      ['/credit-pack', { creditPackCode: '', idempotencyKey: newIdempotencyKey() }, 'creditPackCode'],
      ['/credit-pack', { creditPackCode: 'SMALL' }, 'idempotencyKey'],
      ['/credit-pack', { creditPackCode: 'SMALL', idempotencyKey: 'short7c' }, 'idempotencyKey'],
      ['/credit-pack', { creditPackCode: 'SMALL', idempotencyKey: 'k'.repeat(201) }, 'idempotencyKey'],
      ['/subscription', { idempotencyKey: newIdempotencyKey() }, 'planCode'],
      ['/subscription', { planCode: { $ne: null }, idempotencyKey: newIdempotencyKey() }, 'planCode'],
    ];
    for (const [path, body, field] of cases) {
      const res = await api().post(`/api/v1/billing/checkout${path}`).set(authHeader(token)).send(body);
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body.errors)).toContain(field);
    }
    expect(await PaymentOrder.countDocuments({ userId: user._id })).toBe(0);
    expect(rz.createOrder).not.toHaveBeenCalled();
  });

  it('[TC-BILL-005] the Free plan, unknown plans and unknown or inactive packs cannot be bought', async () => {
    const { user, token } = await createUserWithToken({ label: 'buyer' });
    const free = await checkoutPlan(token, 'FREE');
    expect(free.status).toBe(400);
    expect(free.body.code).toBe('INVALID_PLAN');
    const unknownPlan = await checkoutPlan(token, 'ULTRA');
    expect(unknownPlan.status).toBe(400);
    expect(unknownPlan.body.code).toBe('INVALID_PLAN');
    const unknownPack = await checkoutPack(token, 'MEGA');
    expect(unknownPack.status).toBe(400);
    expect(unknownPack.body.code).toBe('INVALID_CREDIT_PACK');

    await CreditPack.updateOne({ code: 'MEDIUM' }, { $set: { active: false } });
    try {
      const inactive = await checkoutPack(token, 'MEDIUM');
      expect(inactive.status).toBe(400);
      expect(inactive.body.code).toBe('INVALID_CREDIT_PACK');
    } finally {
      await CreditPack.updateOne({ code: 'MEDIUM' }, { $set: { active: true } });
    }
    expect(await PaymentOrder.countDocuments({ userId: user._id })).toBe(0);
  });

  it('[TC-BILL-006] guests get 401 and unverified accounts get 403 EMAIL_NOT_VERIFIED on both checkouts', async () => {
    expect((await api().post('/api/v1/billing/checkout/credit-pack').send({ creditPackCode: 'SMALL', idempotencyKey: newIdempotencyKey() })).status).toBe(401);
    expect((await api().post('/api/v1/billing/checkout/subscription').send({ planCode: 'PRO', idempotencyKey: newIdempotencyKey() })).status).toBe(401);
    const { user, token } = await createUserWithToken({ label: 'unverified', isVerified: false });
    const pack = await checkoutPack(token, 'SMALL');
    const plan = await checkoutPlan(token, 'PRO');
    expect([pack.status, plan.status]).toEqual([403, 403]);
    expect(pack.body.code).toBe('EMAIL_NOT_VERIFIED');
    expect(await PaymentOrder.countDocuments({ userId: user._id })).toBe(0);
  });

  it('[TC-BILL-007] the same idempotency key returns the same order; reusing it for another product is 409; keys are per user', async () => {
    const a = await createUserWithToken({ label: 'buyer-a' });
    const b = await createUserWithToken({ label: 'buyer-b' });
    const key = newIdempotencyKey();
    const first = await checkoutPack(a.token, 'SMALL', key);
    const again = await checkoutPack(a.token, 'SMALL', key);
    expect(again.status).toBe(200);
    expect(again.body.data.paymentOrderId).toBe(first.body.data.paymentOrderId);
    expect(again.body.data.providerOrderId).toBe(first.body.data.providerOrderId);
    expect(rz.createOrder).toHaveBeenCalledTimes(1);

    const otherProduct = await checkoutPack(a.token, 'LARGE', key);
    expect(otherProduct.status).toBe(409);
    expect(otherProduct.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    const otherKind = await checkoutPlan(a.token, 'PRO', key);
    expect(otherKind.status).toBe(409);

    const otherUser = await checkoutPack(b.token, 'SMALL', key);
    expect(otherUser.status).toBe(200);
    expect(otherUser.body.data.paymentOrderId).not.toBe(first.body.data.paymentOrderId);
    expect(await PaymentOrder.countDocuments({ idempotencyKey: key })).toBe(2);
  });

  it('[TC-BILL-008] four simultaneous checkouts with one idempotency key all succeed with ONE persisted order', async () => {
    const { user, token } = await createUserWithToken({ label: 'buyer' });
    const key = newIdempotencyKey();
    const results = await Promise.all([1, 2, 3, 4].map(() => checkoutPack(token, 'SMALL', key)));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(new Set(results.map((r) => r.body.data.paymentOrderId)).size).toBe(1);
    expect(await PaymentOrder.countDocuments({ userId: user._id })).toBe(1);
  });

  it('[TC-BILL-009] with no payment provider configured checkout is 503 PAYMENT_PROVIDER_UNAVAILABLE but the purchase intent is kept and resumes with the same key', async () => {
    const { token } = await createUserWithToken({ label: 'buyer' });
    const key = newIdempotencyKey();
    rz.restore(); // the real factory: the QA guard blanks every Razorpay key
    const down = await checkoutPack(token, 'SMALL', key);
    expect(down.status).toBe(503);
    expect(down.body.code).toBe('PAYMENT_PROVIDER_UNAVAILABLE');
    const intent = await PaymentOrder.findOne({ idempotencyKey: key });
    expect(intent).toMatchObject({ status: 'created', amountPaise: 39900 });
    expect(intent!.providerOrderId).toBeUndefined();

    rz = installFakeRazorpay();
    const resumed = await checkoutPack(token, 'SMALL', key);
    expect(resumed.status).toBe(200);
    expect(resumed.body.data.paymentOrderId).toBe(intent!._id.toString());
    expect(await PaymentOrder.findById(intent!._id)).toMatchObject({ status: 'provider_created', providerOrderId: resumed.body.data.providerOrderId });
    expect(await PaymentOrder.countDocuments({ idempotencyKey: key })).toBe(1);
  });

  it('[TC-BILL-010] a failed attempt is retried on the same order with a fresh provider order and receipt number; a paid one is refused', async () => {
    const { token } = await createUserWithToken({ label: 'buyer' });
    const key = newIdempotencyKey();
    const first = (await checkoutPack(token, 'SINGLE', key)).body.data as CheckoutData;
    const before = await PaymentOrder.findById(first.paymentOrderId);
    const badSig = await verify(token, first, 'pay_QAforged', 'f'.repeat(64));
    expect(badSig.status).toBe(400);
    expect(await PaymentOrder.findById(first.paymentOrderId)).toMatchObject({ status: 'failed', failureCode: 'SIGNATURE_INVALID' });

    const retry = await checkoutPack(token, 'SINGLE', key);
    expect(retry.status).toBe(200);
    expect(retry.body.data.paymentOrderId).toBe(first.paymentOrderId);
    expect(retry.body.data.providerOrderId).not.toBe(first.providerOrderId);
    const after = await PaymentOrder.findById(first.paymentOrderId);
    expect(after).toMatchObject({ status: 'provider_created', providerOrderId: retry.body.data.providerOrderId });
    expect(after!.failureCode).toBeUndefined();
    expect(after!.receiptReference).not.toBe(before!.receiptReference);

    const payment = rz.pay(retry.body.data.providerOrderId);
    const ok = await verify(token, retry.body.data, payment.id, rz.signPayment(retry.body.data.providerOrderId, payment.id));
    expect(ok.status).toBe(200);
    const paidAgain = await checkoutPack(token, 'SINGLE', key);
    expect(paidAgain.status).toBe(400);
    expect(paidAgain.body.code).toBe('PAYMENT_ALREADY_SETTLED');
  });

  it('[TC-BILL-011] buying the plan you already have is refused, but re-buying a plan scheduled to cancel is allowed', async () => {
    const { token } = await createUserWithToken({ label: 'buyer' });
    await purchase(rz, token, { plan: 'BASIC' });
    const same = await checkoutPlan(token, 'BASIC');
    expect(same.status).toBe(400);
    expect(same.body.code).toBe('SUBSCRIPTION_ALREADY_ACTIVE');

    expect((await api().post('/api/v1/subscription/me/cancel-at-period-end').set(authHeader(token))).status).toBe(200);
    const rebuy = await checkoutPlan(token, 'BASIC');
    expect(rebuy.status).toBe(200);
    expect(rebuy.body.data.planCode).toBe('BASIC');
  });
});

describe('Order history, detail and receipts', () => {
  it('[TC-BILL-012] the order list is the caller\'s own, newest first, paginated with a correct total, and allow-listed', async () => {
    const a = await createUserWithToken({ label: 'history-a' });
    const b = await createUserWithToken({ label: 'history-b' });
    const ids: string[] = [];
    for (const pack of ['SINGLE', 'SMALL', 'MEDIUM']) {
      ids.push((await checkoutPack(a.token, pack)).body.data.paymentOrderId);
      await new Promise((r) => setTimeout(r, 5));
    }
    await checkoutPack(b.token, 'LARGE');

    const page1 = await api().get('/api/v1/billing/orders?page=1&limit=2').set(authHeader(a.token));
    expect(page1.status).toBe(200);
    expect(page1.body.data).toMatchObject({ page: 1, limit: 2, total: 3 });
    expect(page1.body.data.orders.map((o: { id: string }) => o.id)).toEqual([ids[2], ids[1]]);
    const page2 = await api().get('/api/v1/billing/orders?page=2&limit=2').set(authHeader(a.token));
    expect(page2.body.data.orders.map((o: { id: string }) => o.id)).toEqual([ids[0]]);
    const beyond = await api().get('/api/v1/billing/orders?page=9&limit=2').set(authHeader(a.token));
    expect(beyond.body.data).toMatchObject({ orders: [], total: 3 });

    const all = await api().get('/api/v1/billing/orders').set(authHeader(a.token));
    expect(all.body.data).toMatchObject({ page: 1, limit: 20, total: 3 });
    for (const order of all.body.data.orders) {
      for (const hidden of ['userId', 'idempotencyKey', 'providerOrderId', 'metadata', 'organizationId', '_id']) expect(order).not.toHaveProperty(hidden);
      expect(order).toMatchObject({ status: 'provider_created', currency: 'INR' });
    }
  });

  it('[TC-BILL-013] order list paging parameters are validated (page >= 1, 1 <= limit <= 100)', async () => {
    const { token } = await createUserWithToken({ label: 'history' });
    for (const qs of ['page=0', 'page=-1', 'limit=0', 'limit=101', 'limit=abc', 'page=1.5']) {
      const res = await api().get(`/api/v1/billing/orders?${qs}`).set(authHeader(token));
      expect(res.status).toBe(400);
    }
    expect((await api().get('/api/v1/billing/orders?limit=100').set(authHeader(token))).status).toBe(200);
    expect((await api().get('/api/v1/billing/orders')).status).toBe(401);
  });

  it('[TC-BILL-014] order detail is owner-only: another user\'s real order id is the same 404 as a nonexistent one; malformed ids are 400', async () => {
    const a = await createUserWithToken({ label: 'owner' });
    const b = await createUserWithToken({ label: 'other' });
    const orderId = (await checkoutPack(a.token, 'SMALL')).body.data.paymentOrderId;

    const own = await api().get(`/api/v1/billing/orders/${orderId}`).set(authHeader(a.token));
    expect(own.status).toBe(200);
    expect(own.body.data).toMatchObject({ id: orderId, creditPackCode: 'SMALL', amountPaise: 39900, status: 'provider_created' });

    const foreign = await api().get(`/api/v1/billing/orders/${orderId}`).set(authHeader(b.token));
    const missing = await api().get('/api/v1/billing/orders/0123456789abcdef01234567').set(authHeader(b.token));
    expect([foreign.status, missing.status]).toEqual([404, 404]);
    expect(foreign.body.code).toBe('PAYMENT_ORDER_NOT_FOUND');
    expect(foreign.body.message).toBe(missing.body.message);
    expect((await api().get('/api/v1/billing/orders/not-an-id').set(authHeader(a.token))).status).toBe(400);
  });

  it('[TC-BILL-015] a receipt exists only for a completed payment and carries the merchant, customer, purchase and payment reference', async () => {
    const { user, token } = await createUserWithToken({ label: 'receipt', name: 'QA Receipt Holder' });
    const pending = (await checkoutPack(token, 'MEDIUM')).body.data.paymentOrderId;
    const notYet = await api().get(`/api/v1/billing/orders/${pending}/receipt`).set(authHeader(token));
    expect(notYet.status).toBe(400);

    const { order, payment } = await purchase(rz, token, { pack: 'SMALL' });
    const receipt = await api().get(`/api/v1/billing/orders/${order.paymentOrderId}/receipt`).set(authHeader(token));
    expect(receipt.status).toBe(200);
    const stored = await PaymentOrder.findById(order.paymentOrderId);
    expect(receipt.body.data).toMatchObject({
      receiptNumber: stored!.receiptReference,
      customer: { name: 'QA Receipt Holder', email: user.email },
      purchase: { type: 'credit_pack', creditPackCode: 'SMALL' },
      amountPaise: 39900,
      currency: 'INR',
      paymentReference: payment.id,
      paymentStatus: 'paid',
    });
    expect(receipt.body.data.merchant.name).toEqual(expect.any(String));
    expect(receipt.body.data.documentLabel).toEqual(expect.any(String));
    expect(typeof receipt.body.data.gstConfigured).toBe('boolean');
    expect(new Date(receipt.body.data.paymentDate).getTime()).toBe(stored!.paidAt!.getTime());
    for (const marker of SECRET_MARKERS) expect(JSON.stringify(receipt.body)).not.toContain(marker);
  });

  it('[TC-BILL-016] one user can never read another user\'s receipt (404, identical to a missing order); malformed id is 400', async () => {
    const owner = await createUserWithToken({ label: 'receipt-owner' });
    const other = await createUserWithToken({ label: 'receipt-other' });
    const admin = await createUserWithToken({ label: 'receipt-admin', role: 'admin' });
    const { order } = await purchase(rz, owner.token, { pack: 'SINGLE' });

    for (const token of [other.token, admin.token]) {
      const res = await api().get(`/api/v1/billing/orders/${order.paymentOrderId}/receipt`).set(authHeader(token));
      expect(res.status).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain(owner.user.email);
    }
    expect((await api().get(`/api/v1/billing/orders/${order.paymentOrderId}/receipt`)).status).toBe(401);
    expect((await api().get('/api/v1/billing/orders/xyz/receipt').set(authHeader(owner.token))).status).toBe(400);
  });
});
