/**
 * QA Phase 2B — defects found by the holistic financial integrity audit and
 * NOT fixed in this phase (business-policy decisions or deferred scope).
 * Each test asserts the CORRECT behaviour and is expected to FAIL while its
 * defect is open (same convention as the other *.defect.test.ts files).
 *
 *  QA-BL-117 (P1) a scheduled downgrade to a cheaper PAID plan starts a new paid period (with credits) without any payment.
 *  QA-BL-118 (P1) contract activation marks the contract active before granting; a failed grant can never be retried.
 *  QA-BL-119 (P2) a refund the provider reports as still pending is recorded as final (status, credits removed).
 *  QA-BL-120 (P2) a credit-operation claim left PENDING by a crashed process blocks that key forever (organization and user ledgers).
 *  QA-BL-121 (P3) the same idempotency key used for a personal and then an organization checkout is refused (409 DUPLICATE_RECORD).
 *
 * MOCKED-PROVIDER COVERAGE: Razorpay is faked at its network boundary only.
 */
jest.mock('express-rate-limit', () => require('../api/helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../api/helpers/app';
import { authHeader, createOrganization, createUserWithToken, tokenFor } from '../api/helpers/factories';
import { ADMIN_BASE, createSuperAdmin } from '../api/admin/fixtures';
import { installFakeRazorpay, FakeRazorpay } from '../api/billing/fakeRazorpay';
import { checkoutPack, purchase, newIdempotencyKey } from '../api/billing/flows';
import { OrganizationType } from '../../src/constants/organization';
import { PaymentOrder } from '../../src/models/PaymentOrder.model';
import { UserSubscription } from '../../src/models/UserSubscription.model';
import { OrganizationInterviewCreditOperation } from '../../src/models/OrganizationInterviewCreditOperation.model';
import { organizationInterviewCreditService } from '../../src/services/OrganizationInterviewCreditService';

let rz: FakeRazorpay;
beforeEach(() => {
  rz = installFakeRazorpay();
});
afterEach(() => {
  rz.restore();
  jest.restoreAllMocks();
});

const me = (token: string) => api().get('/api/v1/subscription/me').set(authHeader(token));

describe('Phase 2B financial audit — open defects', () => {
  it('[TC-FIN-AUD-901] QA-BL-117: when a scheduled downgrade to a cheaper paid plan takes effect, no paid period starts until it is paid for', async () => {
    const { user, token } = await createUserWithToken({ label: 'aud-downgrade' });
    expect((await me(token)).status).toBe(200);
    await purchase(rz, token, { plan: 'PRO' });
    expect((await api().post('/api/v1/billing/subscription/downgrade').set(authHeader(token)).send({ planCode: 'BASIC' })).status).toBe(200);
    await UserSubscription.updateOne({ userId: user._id, status: 'active' }, { $set: { currentPeriodEnd: new Date(Date.now() - 60_000) } });

    const after = await me(token);

    expect(after.status).toBe(200);
    const paidBasic = await PaymentOrder.countDocuments({ userId: user._id, planCode: 'BASIC', status: 'paid' });
    expect(paidBasic).toBe(0);
    // No BASIC period may be active (with its credits granted) without a BASIC payment.
    expect(await UserSubscription.countDocuments({ userId: user._id, planCode: 'BASIC', status: 'active' })).toBe(0);
  });

  it('[TC-FIN-AUD-902] QA-BL-118: a contract whose credit grant failed during activation can be activated again and receives its credits once', async () => {
    const { token } = await createSuperAdmin();
    const { organization } = await createOrganization({ type: OrganizationType.COMPANY });
    const base = `${ADMIN_BASE}/organizations/${organization._id}/contracts`;
    const created = await api()
      .post(base)
      .set(authHeader(token))
      .send({ startDate: '2027-01-01T00:00:00.000Z', endDate: '2027-12-31T00:00:00.000Z', billingModel: 'prepaid', creditAllowance: 40 });
    expect(created.status).toBe(201);
    jest.spyOn(organizationInterviewCreditService, 'grantCredits').mockRejectedValueOnce(new Error('simulated ledger outage'));

    const first = await api().post(`${base}/${created.body.data.id}/activate`).set(authHeader(token));
    expect(first.status).toBeGreaterThanOrEqual(500);
    const retry = await api().post(`${base}/${created.body.data.id}/activate`).set(authHeader(token));

    expect(await organizationInterviewCreditService.getBalance(organization._id.toString())).toBe(40);
    expect([200, 409]).toContain(retry.status);
  });

  it('[TC-FIN-AUD-903] QA-BL-119: a refund the provider reports as pending is not recorded as a completed refund', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const { user, token } = await createUserWithToken({ label: 'aud-refund-pending' });
    expect((await me(token)).status).toBe(200);
    const { order } = await purchase(rz, token, { pack: 'SMALL' });
    rz.refundPayment.mockImplementationOnce(async (params: { paymentId: string; amountPaise?: number }) => ({
      id: 'rfnd_QApending1',
      paymentId: params.paymentId,
      amountPaise: order.amountPaise,
      status: 'pending',
    }));

    const res = await api().post(`${ADMIN_BASE}/payment-orders/${order.paymentOrderId}/refund`).set(authHeader(adminToken)).send({ reason: 'pending at provider' });

    expect(res.status).toBeLessThan(500);
    const stored = (await PaymentOrder.findById(order.paymentOrderId).lean())!;
    expect(stored.status).not.toBe('refunded');
    expect(String(user._id)).toBe(String(stored.userId));
  });

  it('[TC-FIN-AUD-904] QA-BL-120: a credit-operation claim abandoned by a crashed process does not block that idempotency key forever', async () => {
    const { organization } = await createOrganization({ type: OrganizationType.INSTITUTE });
    const organizationId = organization._id.toString();
    // Exactly what a process that died right after claiming leaves behind, long ago.
    await OrganizationInterviewCreditOperation.collection.insertOne({
      organizationId: organization._id,
      idempotencyKey: 'grant-after-crash',
      status: 'PENDING',
      createdAt: new Date(Date.now() - 24 * 3600 * 1000),
      updatedAt: new Date(Date.now() - 24 * 3600 * 1000),
    });

    await expect(
      organizationInterviewCreditService.grantCredits({ organizationId, amount: 5, idempotencyKey: 'grant-after-crash', description: 'retry after crash' })
    ).resolves.toBeDefined();
    expect(await organizationInterviewCreditService.getBalance(organizationId)).toBe(5);
  });

  it('[TC-FIN-AUD-905] QA-BL-121: an idempotency key the buyer already used for a personal checkout does not block an organization checkout (today: 409 DUPLICATE_RECORD from the shared {userId, idempotencyKey} index)', async () => {
    const { organization, owner } = await createOrganization({ type: OrganizationType.INSTITUTE });
    const ownerToken = await tokenFor(owner);
    expect((await me(ownerToken)).status).toBe(200);
    const key = newIdempotencyKey();
    expect((await checkoutPack(ownerToken, 'SMALL', key)).status).toBe(200);

    const org = await api()
      .post(`/api/v1/organizations/${organization._id}/billing/checkout/credits`)
      .set(authHeader(ownerToken))
      .send({ planCode: 'STARTER', idempotencyKey: key });

    expect(org.status).toBe(200);
    expect(await PaymentOrder.countDocuments({ organizationId: organization._id, idempotencyKey: key })).toBe(1);
    expect(Types.ObjectId.isValid(org.body.data?.paymentOrderId ?? '')).toBe(true);
  });
});
