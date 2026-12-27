/**
 * QA Phase 2, group E — M14 organization billing: payment settlement (checkout
 * callback and Razorpay webhook), interview-credit grant, order history,
 * receipts and cross-organization isolation. Settlement uses the product's real
 * HMAC signature checks against a fake gateway (fixtures.ts) — no real payment.
 */
import { api } from '../helpers/app';
import { createUserWithToken } from '../helpers/factories';
import { installFakePaymentGateway, FakePaymentGateway, orgWithStaff, OrgWithStaff, orgUrl, as, idemKey } from './fixtures';
import { PaymentOrder } from '../../../src/models/PaymentOrder.model';
import { OrganizationInterviewCreditLedger } from '../../../src/models/OrganizationInterviewCreditLedger.model';
import { OrganizationInterviewCreditBalance } from '../../../src/models/OrganizationInterviewCreditBalance.model';
import { OrganizationType } from '../../../src/constants/organization';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';

let gateway: FakePaymentGateway;
beforeEach(() => {
  gateway = installFakePaymentGateway();
});
afterEach(() => gateway.restore());

const institute = () => orgWithStaff({ type: OrganizationType.INSTITUTE });

async function checkout(org: OrgWithStaff, planCode = 'STARTER', token = org.ownerToken) {
  const res = await as(token).post(orgUrl(org.organization, '/billing/checkout/credits'), { planCode, idempotencyKey: idemKey('settle') });
  expect(res.status).toBe(200);
  return res.body.data as { paymentOrderId: string; providerOrderId: string; amountPaise: number };
}

const verify = (token: string, paymentOrderId: string, callback: object) =>
  as(token).post('/api/v1/billing/payments/verify', { paymentOrderId, ...callback });

function webhook(event: string, providerOrderId: string, paymentId: string, amountPaise: number) {
  const body = JSON.stringify({
    event,
    payload: { payment: { entity: { id: paymentId, order_id: providerOrderId, amount: amountPaise, currency: 'INR', status: event === 'payment.captured' ? 'captured' : 'failed' } } },
  });
  return api().post('/api/v1/billing/webhooks/razorpay').set('Content-Type', 'application/json').set('x-razorpay-signature', gateway.signWebhook(body)).send(body);
}

const balanceOf = async (org: OrgWithStaff) => (await OrganizationInterviewCreditBalance.findOne({ organizationId: org.organization._id }).lean())?.balance ?? 0;
const grantsOf = (org: OrgWithStaff) => OrganizationInterviewCreditLedger.find({ organizationId: org.organization._id, type: 'GRANT' }).lean();

describe('Credit purchase settlement', () => {
  it('[TC-OBILL-013] a verified payment marks the order paid and grants the plan\'s credits exactly once (balance, ledger and summary agree)', async () => {
    const inst = await institute();
    const order = await checkout(inst, 'STARTER');
    const res = await verify(inst.ownerToken, order.paymentOrderId, gateway.pay(order.providerOrderId));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ paymentOrderId: order.paymentOrderId, status: 'paid', purchaseType: 'organization_credit_pack', organizationId: inst.organization._id.toString(), credits: { balance: 100 } });

    const stored = await PaymentOrder.findById(order.paymentOrderId).lean();
    expect(stored!.status).toBe('paid');
    expect(stored!.paidAt).toBeInstanceOf(Date);
    const grants = await grantsOf(inst);
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({ amount: 100, balanceAfter: 100, referenceType: 'payment', referenceId: order.paymentOrderId });
    expect(await balanceOf(inst)).toBe(100);

    const summary = await as(inst.ownerToken).get(orgUrl(inst.organization, '/interview-credits'));
    expect(summary.body.data.balance).toBe(100);
    const ledger = await as(inst.ownerToken).get(orgUrl(inst.organization, '/interview-credits/ledger'));
    expect(ledger.body.data.transactions).toHaveLength(1);
    expect(ledger.body.data.transactions[0]).toMatchObject({ type: 'GRANT', amount: 100, balanceAfter: 100 });
    expect(JSON.stringify(ledger.body)).not.toContain('idempotencyKey');

    // Replaying the same callback never grants again.
    const replay = await verify(inst.ownerToken, order.paymentOrderId, { razorpay_order_id: order.providerOrderId, razorpay_payment_id: stored!.providerPaymentId, razorpay_signature: 'replayed' });
    expect(replay.status).toBe(200);
    expect(replay.body.data.credits.balance).toBe(100);
    expect(await grantsOf(inst)).toHaveLength(1);
  });

  it('[TC-OBILL-014] three simultaneous verify calls for one payment grant the credits once', async () => {
    const inst = await institute();
    const order = await checkout(inst, 'GROWTH');
    const callback = gateway.pay(order.providerOrderId);
    const results = await Promise.all([1, 2, 3].map(() => verify(inst.ownerToken, order.paymentOrderId, callback)));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await grantsOf(inst)).toHaveLength(1);
    expect(await balanceOf(inst)).toBe(300);
  });

  it('[TC-OBILL-015] a webhook settles the order when the browser never returns; a later callback and a replayed webhook never grant again', async () => {
    const inst = await institute();
    const order = await checkout(inst, 'STARTER');
    const callback = gateway.pay(order.providerOrderId);
    const hook = await webhook('payment.captured', order.providerOrderId, callback.razorpay_payment_id, order.amountPaise);
    expect(hook.status).toBe(200);
    expect((await PaymentOrder.findById(order.paymentOrderId).lean())!.status).toBe('paid');
    expect(await balanceOf(inst)).toBe(100);

    const replayHook = await webhook('payment.captured', order.providerOrderId, callback.razorpay_payment_id, order.amountPaise);
    expect(replayHook.status).toBe(200);
    expect(replayHook.body.message).toBe('Event already processed');
    const lateCallback = await verify(inst.ownerToken, order.paymentOrderId, callback);
    expect(lateCallback.status).toBe(200);
    expect(await grantsOf(inst)).toHaveLength(1);
    expect(await balanceOf(inst)).toBe(100);
  });

  it('[TC-OBILL-016] a webhook with a bad signature is refused (400) and grants nothing', async () => {
    const inst = await institute();
    const order = await checkout(inst, 'STARTER');
    const callback = gateway.pay(order.providerOrderId);
    const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: callback.razorpay_payment_id, order_id: order.providerOrderId } } } });
    const res = await api().post('/api/v1/billing/webhooks/razorpay').set('Content-Type', 'application/json').set('x-razorpay-signature', 'f'.repeat(64)).send(body);
    expect(res.status).toBe(400);
    expect((await PaymentOrder.findById(order.paymentOrderId).lean())!.status).toBe('provider_created');
    expect(await balanceOf(inst)).toBe(0);
  });

  it('[TC-OBILL-017] a forged callback signature fails the order without credits; a retry with the same key starts a fresh provider order that can then be paid', async () => {
    const inst = await institute();
    const key = idemKey('forged');
    const url = orgUrl(inst.organization, '/billing/checkout/credits');
    const first = (await as(inst.ownerToken).post(url, { planCode: 'STARTER', idempotencyKey: key })).body.data;
    const real = gateway.pay(first.providerOrderId);
    const forged = await verify(inst.ownerToken, first.paymentOrderId, { ...real, razorpay_signature: '0'.repeat(64) });
    expect(forged.status).toBe(400);
    expect(forged.body.code).toBe('PAYMENT_SIGNATURE_INVALID');
    expect(await PaymentOrder.findById(first.paymentOrderId).lean()).toMatchObject({ status: 'failed', failureCode: 'SIGNATURE_INVALID' });
    expect(await balanceOf(inst)).toBe(0);

    const retry = (await as(inst.ownerToken).post(url, { planCode: 'STARTER', idempotencyKey: key })).body.data;
    expect(retry.paymentOrderId).toBe(first.paymentOrderId);
    expect(retry.providerOrderId).not.toBe(first.providerOrderId);
    const ok = await verify(inst.ownerToken, retry.paymentOrderId, gateway.pay(retry.providerOrderId));
    expect(ok.status).toBe(200);
    expect(await balanceOf(inst)).toBe(100);
    expect(await PaymentOrder.countDocuments({ organizationId: inst.organization._id })).toBe(1);
  });

  it('[TC-OBILL-018] a captured amount that differs from the order fails it (AMOUNT_MISMATCH) and an uncaptured payment fails it, both without credits', async () => {
    const inst = await institute();
    const short = await checkout(inst, 'PRO');
    const res = await verify(inst.ownerToken, short.paymentOrderId, gateway.pay(short.providerOrderId, { amountPaise: 100 }));
    expect(res.status).toBe(400);
    expect(await PaymentOrder.findById(short.paymentOrderId).lean()).toMatchObject({ status: 'failed', failureCode: 'AMOUNT_MISMATCH' });

    const pending = await checkout(inst, 'STARTER');
    const res2 = await verify(inst.ownerToken, pending.paymentOrderId, gateway.pay(pending.providerOrderId, { status: 'created' }));
    expect(res2.status).toBe(400);
    expect(res2.body.code).toBe('PAYMENT_FAILED');
    expect((await PaymentOrder.findById(pending.paymentOrderId).lean())!.status).toBe('failed');
    expect(await balanceOf(inst)).toBe(0);
    expect(await grantsOf(inst)).toHaveLength(0);
  });

  it('[TC-OBILL-019] a different user cannot verify (settle) someone else\'s organization order: 404 and nothing is granted', async () => {
    const inst = await institute();
    const order = await checkout(inst, 'STARTER');
    const callback = gateway.pay(order.providerOrderId);
    const stranger = await createUserWithToken({ label: 'settle-stranger' });
    const res = await verify(stranger.token, order.paymentOrderId, callback);
    expect(res.status).toBe(404);
    expect((await PaymentOrder.findById(order.paymentOrderId).lean())!.status).toBe('provider_created');
    expect(await balanceOf(inst)).toBe(0);
  });

  it('[TC-OBILL-020] two separate purchases add up: balance equals the sum of grants and the last ledger balanceAfter', async () => {
    const inst = await institute();
    for (const plan of ['STARTER', 'GROWTH']) {
      const order = await checkout(inst, plan);
      expect((await verify(inst.ownerToken, order.paymentOrderId, gateway.pay(order.providerOrderId))).status).toBe(200);
    }
    const grants = await grantsOf(inst);
    expect(grants.map((g) => g.amount).sort((a, b) => a - b)).toEqual([100, 300]);
    expect(grants.map((g) => g.balanceAfter).sort((a, b) => a - b)).toEqual([100, 400]);
    expect(await balanceOf(inst)).toBe(400);
  });
});

describe('Order history and receipts', () => {
  it('[TC-OBILL-021] the order list is newest first, paginated, and holds only this organization\'s orders; member roles can read it', async () => {
    const inst = await institute();
    const other = await institute();
    await checkout(other, 'STARTER');
    const ids: string[] = [];
    for (const plan of ['STARTER', 'GROWTH', 'PRO']) ids.push((await checkout(inst, plan)).paymentOrderId);

    const member = await inst.staff(OrganizationMemberRole.MEMBER);
    const page1 = await as(member.token).get(`${orgUrl(inst.organization, '/billing/orders')}?limit=2`);
    expect(page1.status).toBe(200);
    expect(page1.body.data).toMatchObject({ page: 1, limit: 2, total: 3 });
    expect(page1.body.data.orders.map((o: { id: string }) => o.id)).toEqual([ids[2], ids[1]]);
    const page2 = await as(member.token).get(`${orgUrl(inst.organization, '/billing/orders')}?limit=2&page=2`);
    expect(page2.body.data.orders.map((o: { id: string }) => o.id)).toEqual([ids[0]]);
    expect(JSON.stringify(page1.body)).not.toMatch(/idempotencyKey|providerOrderId|metadata|userId/);
    expect((await as(inst.ownerToken).get(`${orgUrl(inst.organization, '/billing/orders')}?limit=500`)).status).toBe(400);
  });

  it('[TC-OBILL-022] a receipt exists only for a paid order and names the organization\'s billing legal name; order detail reflects status', async () => {
    const inst = await institute();
    await as(inst.ownerToken).patch(orgUrl(inst.organization, '/billing/profile'), { legalName: 'North Campus Trust', billingAddress: '1 Campus Road' });
    const order = await checkout(inst, 'STARTER');
    const receiptUrl = orgUrl(inst.organization, `/billing/orders/${order.paymentOrderId}/receipt`);
    const early = await as(inst.ownerToken).get(receiptUrl);
    expect(early.status).toBe(400);
    const detail = await as(inst.ownerToken).get(orgUrl(inst.organization, `/billing/orders/${order.paymentOrderId}`));
    expect(detail.body.data).toMatchObject({ id: order.paymentOrderId, status: 'provider_created', amountPaise: 299900 });

    const callback = gateway.pay(order.providerOrderId);
    await verify(inst.ownerToken, order.paymentOrderId, callback);
    const trainer = await inst.staff(OrganizationMemberRole.TRAINER);
    const receipt = await as(trainer.token).get(receiptUrl);
    expect(receipt.status).toBe(200);
    const stored = await PaymentOrder.findById(order.paymentOrderId).lean();
    expect(receipt.body.data).toMatchObject({
      documentLabel: 'Payment Receipt',
      receiptNumber: stored!.receiptReference,
      buyer: { name: 'North Campus Trust', address: '1 Campus Road' },
      purchase: { type: 'organization_credit_pack', planCode: 'STARTER' },
      amountPaise: 299900,
      currency: 'INR',
      paymentReference: callback.razorpay_payment_id,
      paymentStatus: 'paid',
    });
  });

  it('[TC-OBILL-023] organization A cannot read organization B\'s order or receipt by id (404 through A, 403 through B); unknown and malformed ids are 404/400', async () => {
    const a = await institute();
    const b = await institute();
    const bOrder = await checkout(b, 'STARTER');
    await verify(b.ownerToken, bOrder.paymentOrderId, gateway.pay(bOrder.providerOrderId));

    expect((await as(a.ownerToken).get(orgUrl(a.organization, `/billing/orders/${bOrder.paymentOrderId}`))).status).toBe(404);
    expect((await as(a.ownerToken).get(orgUrl(a.organization, `/billing/orders/${bOrder.paymentOrderId}/receipt`))).status).toBe(404);
    expect((await as(a.ownerToken).get(orgUrl(b.organization, `/billing/orders/${bOrder.paymentOrderId}/receipt`))).status).toBe(403);
    expect((await as(a.ownerToken).get(orgUrl(b.organization, '/interview-credits/ledger'))).status).toBe(403);
    expect((await as(a.ownerToken).get(orgUrl(a.organization, '/billing/orders/0123456789abcdef01234567'))).status).toBe(404);
    expect((await as(a.ownerToken).get(orgUrl(a.organization, '/billing/orders/not-an-id'))).status).toBe(400);
    // A's own ledger and balance are untouched by B's purchase.
    expect((await as(a.ownerToken).get(orgUrl(a.organization, '/interview-credits'))).body.data.balance).toBe(0);
  });
});
