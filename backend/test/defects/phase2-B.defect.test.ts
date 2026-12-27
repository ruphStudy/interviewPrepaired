/**
 * Open application defects found by QA Phase 2, group B (profile, privacy, B2C subscription, credits, billing,
 * payments and webhooks). Every test asserts the CORRECT behaviour, so it FAILS while its defect is open.
 * Placeholder bug ids QA-BL-P2-B<n> are renumbered centrally. The payment provider is faked only at its boundary.
 */
jest.mock('express-rate-limit', () => require('../api/helpers/rateLimitPassthrough'));

import crypto from 'crypto';
import { Types } from 'mongoose';
import { api } from '../api/helpers/app';
import { createUserWithToken, authHeader, testEmail, TEST_PASSWORD } from '../api/helpers/factories';
import { captureEmails, EmailSink } from '../api/helpers/emailSink';
import { installFakeRazorpay, FakeRazorpay, paymentEvent, refundEvent } from '../api/billing/fakeRazorpay';
import { checkoutPack, newIdempotencyKey, purchase, verify, sendRazorpayWebhook, CheckoutData } from '../api/billing/flows';
import { env } from '../../src/config/environment';
import { PaymentOrder } from '../../src/models/PaymentOrder.model';
import { InterviewCreditBalance } from '../../src/models/InterviewCreditBalance.model';
import { UserSubscription } from '../../src/models/UserSubscription.model';
import { PrivacyActionAudit } from '../../src/models/PrivacyActionAudit.model';
import { EmailDelivery } from '../../src/models/EmailDelivery.model';
import { Interview } from '../../src/models/interview.model';
import { operationalJobService } from '../../src/services/OperationalJobService';
import { Gate, raceBarrier, restoreRaceBarriers, sameId } from './helpers/raceBarrier';
import { EmailTemplateCode } from '../../src/constants/email';

let rz: FakeRazorpay;
let mail: EmailSink;
beforeEach(() => {
  rz = installFakeRazorpay();
  mail = captureEmails();
});
afterEach(() => {
  rz.restore();
  mail.restore();
  restoreRaceBarriers();
});

const balanceOf = async (userId: Types.ObjectId) => (await InterviewCreditBalance.findOne({ userId }))?.balance ?? 0;
async function shopper(label = 'p2b') {
  const u = await createUserWithToken({ label });
  await api().get('/api/v1/subscription/me').set(authHeader(u.token));
  return u;
}
const registerBody = (email: string) => ({ name: 'QA Defect', email, password: TEST_PASSWORD, acceptedTerms: true, acceptedPrivacyPolicy: true });

describe('QA-BL-048: a failed payment attempt permanently blocks settlement of the same order', () => {
  it('[TC-PAY-022] QA-BL-048: payment.failed for a declined first attempt, then payment.captured for the retry on the same order, settles the order and grants the credits', async () => {
    const { user, token } = await shopper();
    const order = (await checkoutPack(token, 'SMALL')).body.data as CheckoutData;
    const declined = paymentEvent('payment.failed', { id: 'pay_QAdeclinedFirst', orderId: order.providerOrderId, amountPaise: order.amountPaise, errorCode: 'BAD_REQUEST_ERROR' });
    expect((await sendRazorpayWebhook(declined, rz.signWebhook(declined))).status).toBe(200);

    const payment = rz.pay(order.providerOrderId); // the shopper retries in the same checkout widget and pays
    const captured = paymentEvent('payment.captured', { id: payment.id, orderId: order.providerOrderId, amountPaise: order.amountPaise });
    expect((await sendRazorpayWebhook(captured, rz.signWebhook(captured))).status).toBe(200);
    const verified = await verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id));

    expect(verified.status).toBe(200);
    expect((await PaymentOrder.findById(order.paymentOrderId).lean())!.status).toBe('paid');
    expect(await balanceOf(user._id)).toBe(6);
  });

  it('[TC-PAY-023] QA-BL-048: after one garbled callback marked the order failed, the genuine callback for the captured payment still settles it', async () => {
    const { user, token } = await shopper();
    const order = (await checkoutPack(token, 'SINGLE')).body.data as CheckoutData;
    const payment = rz.pay(order.providerOrderId);
    expect((await verify(token, order, payment.id, 'garbled-signature')).status).toBe(400);
    const genuine = await verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id));
    expect(genuine.status).toBe(200);
    expect(await balanceOf(user._id)).toBe(2);
  });
});

describe('QA-BL-059: Razorpay webhook dedup record is written before the signature is checked', () => {
  it('[TC-PAY-024] QA-BL-059: an unsigned copy of a delivery does not stop the genuine signed delivery of the same body from being processed', async () => {
    const { user, token } = await shopper();
    const order = (await checkoutPack(token, 'SMALL')).body.data as CheckoutData;
    const payment = rz.pay(order.providerOrderId);
    const body = paymentEvent('payment.captured', { id: payment.id, orderId: order.providerOrderId, amountPaise: order.amountPaise });
    expect((await sendRazorpayWebhook(body, 'not-a-valid-signature')).status).toBe(400);

    const genuine = await sendRazorpayWebhook(body, rz.signWebhook(body));
    expect(genuine.status).toBe(200);
    expect(genuine.body.message).toBe('Webhook received');
    expect((await PaymentOrder.findById(order.paymentOrderId).lean())!.status).toBe('paid');
    expect(await balanceOf(user._id)).toBe(6);
  });
});

describe('QA-BL-059: Resend webhook dedup record is written before the signature is checked', () => {
  it('[TC-PRIV-018] QA-BL-059: a badly signed event with a given svix-id does not stop the genuine signed event with that id from being applied', async () => {
    const secretBytes = Buffer.from('qa-phase2-resend-webhook-secret!');
    const original = env.emailWebhookSecret;
    env.emailWebhookSecret = `whsec_${secretBytes.toString('base64')}`;
    try {
      const recipient = testEmail('p2b-bounce');
      const providerMessageId = `re_qa_${crypto.randomBytes(6).toString('hex')}`;
      const delivery = await EmailDelivery.create({
        recipient, recipientHash: crypto.createHash('sha256').update(recipient).digest('hex'), templateCode: EmailTemplateCode.PASSWORD_RESET, status: 'sent',
        provider: 'resend', providerMessageId, subjectSnapshot: 'QA', attemptCount: 1, maxAttempts: 3, idempotencyKey: `qa-${providerMessageId}`,
      });
      const body = JSON.stringify({ type: 'email.bounced', data: { email_id: providerMessageId } });
      const id = `msg_qa_${crypto.randomBytes(4).toString('hex')}`;
      const ts = Math.floor(Date.now() / 1000).toString();
      const post = (signature: string) =>
        api().post('/api/v1/webhooks/email/resend').set('Content-Type', 'application/json').set('svix-id', id).set('svix-timestamp', ts).set('svix-signature', signature).send(body);

      expect((await post('v1,Zm9yZ2Vk')).status).toBe(400);
      const sig = crypto.createHmac('sha256', secretBytes).update(`${id}.${ts}.${body}`).digest('base64');
      const genuine = await post(`v1,${sig}`);
      expect(genuine.body.message).toBe('Webhook received');
      expect((await EmailDelivery.findById(delivery._id).lean())!.status).toBe('bounced');
    } finally {
      env.emailWebhookSecret = original;
    }
  });
});

describe('QA-BL-072: a refund notified by webhook leaves the purchased credits in place', () => {
  it('[TC-PAY-025] QA-BL-072: a full refund of an unused credit pack (refund.processed) removes the pack credits, as the admin refund path does', async () => {
    const { user, token } = await shopper();
    const { payment } = await purchase(rz, token, { pack: 'SMALL' });
    expect(await balanceOf(user._id)).toBe(6);
    const body = refundEvent({ id: payment.id, amountPaise: 39900, amountRefunded: 39900 });
    expect((await sendRazorpayWebhook(body, rz.signWebhook(body))).status).toBe(200);
    expect(await balanceOf(user._id)).toBe(1);
  });
});

describe('QA-BL-083: payment provider call failures surface as an unexplained 500', () => {
  it('[TC-BILL-017] QA-BL-083: when the provider rejects order creation, checkout answers 503 PAYMENT_PROVIDER_UNAVAILABLE (retryable), not 500', async () => {
    const { token } = await createUserWithToken({ label: 'p2b-down' });
    rz.createOrder.mockRejectedValueOnce({ statusCode: 502, error: { code: 'SERVER_ERROR', description: 'QA simulated provider outage' } });
    const res = await checkoutPack(token, 'SMALL');
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('PAYMENT_PROVIDER_UNAVAILABLE');
  });

  it('[TC-PAY-026] QA-BL-083: when fetching the payment from the provider fails, verification answers 503 PAYMENT_PROVIDER_UNAVAILABLE, not 500', async () => {
    const { token } = await createUserWithToken({ label: 'p2b-fetch' });
    const order = (await checkoutPack(token, 'SMALL')).body.data as CheckoutData;
    const payment = rz.pay(order.providerOrderId);
    rz.fetchPayment.mockRejectedValueOnce(new Error('QA simulated provider timeout'));
    const res = await verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id));
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('PAYMENT_PROVIDER_UNAVAILABLE');
  });
});

describe('QA-BL-060: concurrent checkouts with one idempotency key create several provider orders', () => {
  it('[TC-BILL-018] QA-BL-060: simultaneous checkouts with the same key create one provider order and every caller gets the same, payable providerOrderId', async () => {
    const { token } = await createUserWithToken({ label: 'p2b-race' });
    const realCreate = rz.createOrder.getMockImplementation()!;
    // Deterministic interleaving: a provider order request waits until a second one arrives (or the barrier times
    // out), so while the defect is open both checkouts are inside the provider call before either stores its
    // providerOrderId. A fixed implementation makes one provider call, which proceeds after the barrier timeout.
    const providerGate = new Gate(2);
    rz.createOrder.mockImplementation(async (params: never) => {
      await providerGate.arrive();
      return realCreate(params);
    });
    const key = newIdempotencyKey();
    const [a, b] = await Promise.all([checkoutPack(token, 'SMALL', key), checkoutPack(token, 'SMALL', key)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(rz.createOrder).toHaveBeenCalledTimes(1);
    expect(a.body.data.providerOrderId).toBe(b.body.data.providerOrderId);

    // Whichever provider order the shopper's browser received must be verifiable.
    for (const res of [a, b]) {
      const payment = rz.pay(res.body.data.providerOrderId);
      const v = await verify(token, res.body.data, payment.id, rz.signPayment(res.body.data.providerOrderId, payment.id));
      expect(v.status).toBe(200);
    }
  });
});

describe('QA-BL-084: concurrent first reads create several FREE subscriptions', () => {
  it('[TC-SUB-015] QA-BL-084: eight simultaneous GET /subscription/me for an account without a subscription leave exactly one current subscription', async () => {
    const { user, token } = await createUserWithToken({ label: 'p2b-lazy' });
    // Deterministic interleaving: two first reads must both find no subscription before either creates one.
    raceBarrier({ model: 'UserSubscription', op: 'save', isNew: true, where: (d) => sameId(d.get('userId'), user._id) });
    const results = await Promise.all(Array.from({ length: 8 }, () => api().get('/api/v1/subscription/me').set(authHeader(token))));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(await UserSubscription.countDocuments({ userId: user._id, status: 'active' })).toBe(1);
  });
});

describe('QA-BL-114: first GET /subscription/me reports a stale credit balance', () => {
  it('[TC-SUB-016] QA-BL-114: the response that creates the FREE subscription already shows its starter credit', async () => {
    const { token } = await createUserWithToken({ label: 'p2b-first' });
    const first = await api().get('/api/v1/subscription/me').set(authHeader(token));
    expect(first.body.data.credits.balance).toBe(1);
  });
});

describe('QA-BL-115: cancelling a downgrade that was never scheduled claims success', () => {
  it('[TC-SUB-017] QA-BL-115: with nothing scheduled, POST /billing/subscription/downgrade/cancel says there was nothing to cancel', async () => {
    const { token } = await shopper('p2b-nodowngrade');
    await purchase(rz, token, { plan: 'PRO' });
    const res = await api().post('/api/v1/billing/subscription/downgrade/cancel').set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('No scheduled downgrade to cancel');
  });
});

describe('QA-BL-058: a deleted account\'s address is suppressed forever, even for a new account', () => {
  it('[TC-PRIV-019] QA-BL-058: someone who deletes their account and later re-registers with the same address receives the verification email', async () => {
    const email = testEmail('p2b-rereg');
    const first = await api().post('/api/v1/auth/register').send(registerBody(email));
    expect(first.status).toBe(201);
    expect((await api().post('/api/v1/privacy/delete-account').set(authHeader(first.body.data.token)).send({ confirmation: 'DELETE', currentPassword: TEST_PASSWORD })).status).toBe(202);
    await operationalJobService.runOnce(); // deletion cleanup job
    mail.clear();

    const again = await api().post('/api/v1/auth/register').send(registerBody(email));
    expect(again.status).toBe(201);
    expect(mail.to(email)).toHaveLength(1);
  });
});

describe('QA-BL-104: concurrent deletion requests leave a deletion audit stuck in processing', () => {
  it('[TC-PRIV-020] QA-BL-104: two simultaneous delete-account requests produce one deletion audit, completed by the cleanup job', async () => {
    const { user, token } = await createUserWithToken({ label: 'p2b-del-race' });
    const body = { confirmation: 'DELETE', currentPassword: TEST_PASSWORD };
    // Deterministic interleaving: both requests must pass the "already deleted?" check before either writes its audit.
    raceBarrier({ model: 'PrivacyActionAudit', op: 'save', isNew: true, where: (d) => sameId(d.get('subjectUserId'), user._id) });
    await Promise.all([1, 2].map(() => api().post('/api/v1/privacy/delete-account').set(authHeader(token)).send(body)));
    await operationalJobService.runOnce();
    const audits = await PrivacyActionAudit.find({ subjectUserId: user._id, action: 'deletion_requested' }).lean();
    expect(audits.map((a) => a.status)).toEqual(['completed']);
  });
});

describe('QA-BL-082: admin user list paging is not validated', () => {
  it('[TC-PROF-010] QA-BL-082: a negative page or an unbounded limit on GET /users is a 400 validation error, never a 500 or an unbounded dump', async () => {
    const admin = await createUserWithToken({ label: 'p2b-admin', role: 'admin' });
    const negative = await api().get('/api/v1/users?page=-1').set(authHeader(admin.token));
    expect(negative.status).toBe(400);
    const huge = await api().get('/api/v1/users?limit=100000').set(authHeader(admin.token));
    expect(huge.status).toBe(400);
  });
});

describe('QA-BL-105: personal stats report the oldest interview as the last one', () => {
  it('[TC-PROF-011] QA-BL-105: lastInterviewDate in GET /users/stats is the most recent interview', async () => {
    const { user, token } = await createUserWithToken({ label: 'p2b-stats' });
    const base = { userId: user._id, topic: 'QA', difficulty: 'beginner', experienceYears: 1, status: 'completed', totalQuestions: 1, currentQuestionNumber: 1, questions: [] };
    await Interview.collection.insertMany([
      { ...base, createdAt: new Date('2026-01-01T00:00:00.000Z') },
      { ...base, createdAt: new Date('2026-06-01T00:00:00.000Z') },
    ]);
    const res = await api().get('/api/v1/users/stats').set(authHeader(token));
    expect(res.body.data.lastInterviewDate).toBe('2026-06-01T00:00:00.000Z');
  });
});
