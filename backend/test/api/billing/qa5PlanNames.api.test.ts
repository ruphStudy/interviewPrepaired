/**
 * QA-5 workstream A-1 — QA-BL-238: billing responses carry the catalog DISPLAY NAME of a plan / credit pack next to
 * the stored code, so users never see an internal code such as COMPANY_GROWTH. Names come only from the existing
 * catalogs (B2C SubscriptionPlan / CreditPack documents seeded by the API setup, and the code-based organization plan
 * catalog). An unknown code gets no name at all: nothing is invented. Real HTTP, in-memory database, no provider call.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { api } from '../helpers/app';
import { createUserWithToken, authHeader, testEmail } from '../helpers/factories';
import { ADMIN_BASE, createSuperAdmin, seedPaymentOrder } from '../admin/fixtures';
import { UserSubscription } from '../../../src/models/UserSubscription.model';

describe('QA-BL-238 plan and credit-pack display names in billing responses', () => {
  it('[TC-QA5A-EMP-040] the personal order list and order detail carry planName / creditPackName from the catalog; codes are kept', async () => {
    const { user, token } = await createUserWithToken({ label: 'qa5-plan-names' });
    const sub = await seedPaymentOrder(user, { purchaseType: 'subscription', planCode: 'PRO', amountPaise: 59900 });
    const pack = await seedPaymentOrder(user, { purchaseType: 'credit_pack', creditPackCode: 'SMALL', amountPaise: 39900 });

    const list = await api().get('/api/v1/billing/orders').set(authHeader(token));
    expect(list.status).toBe(200);
    const byId = new Map((list.body.data.orders as Array<{ id: string }>).map((o) => [o.id, o]));
    expect(byId.get(sub._id.toString())).toMatchObject({ planCode: 'PRO', planName: 'Pro' });
    expect(byId.get(pack._id.toString())).toMatchObject({ creditPackCode: 'SMALL', creditPackName: 'Starter Pack' });
    expect(byId.get(sub._id.toString())).not.toHaveProperty('creditPackName');

    const detail = await api().get(`/api/v1/billing/orders/${sub._id}`).set(authHeader(token));
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({ planCode: 'PRO', planName: 'Pro' });
  });

  it('[TC-QA5A-EMP-041] the receipt names the purchased plan / credit pack', async () => {
    const { user, token } = await createUserWithToken({ label: 'qa5-receipt-names' });
    const sub = await seedPaymentOrder(user, { purchaseType: 'subscription', planCode: 'BASIC', amountPaise: 29900 });
    const pack = await seedPaymentOrder(user, { purchaseType: 'credit_pack', creditPackCode: 'MEDIUM', amountPaise: 69900 });
    const subReceipt = await api().get(`/api/v1/billing/orders/${sub._id}/receipt`).set(authHeader(token));
    expect(subReceipt.status).toBe(200);
    expect(subReceipt.body.data.purchase).toMatchObject({ type: 'subscription', planCode: 'BASIC', planName: 'Basic' });
    const packReceipt = await api().get(`/api/v1/billing/orders/${pack._id}/receipt`).set(authHeader(token));
    expect(packReceipt.body.data.purchase).toMatchObject({ type: 'credit_pack', creditPackCode: 'MEDIUM', creditPackName: 'Value Pack' });
  });

  it('[TC-QA5A-EMP-042] the Super Admin order list carries the names; an unknown code gets no invented name', async () => {
    const { token } = await createSuperAdmin('qa5-plan-admin');
    const { user } = await createUserWithToken({ label: 'qa5-admin-buyer' });
    const known = await seedPaymentOrder(user, { purchaseType: 'subscription', planCode: 'PREMIUM', amountPaise: 99900 });
    const unknown = await seedPaymentOrder(user, { purchaseType: 'subscription', planCode: 'LEGACY_GOLD', amountPaise: 10000 });
    const res = await api().get(`${ADMIN_BASE}/payment-orders?userId=${user._id}`).set(authHeader(token));
    expect(res.status).toBe(200);
    const byId = new Map((res.body.data.orders as Array<{ id: string }>).map((o) => [o.id, o]));
    expect(byId.get(known._id.toString())).toMatchObject({ planCode: 'PREMIUM', planName: 'Premium' });
    expect(byId.get(unknown._id.toString())).toMatchObject({ planCode: 'LEGACY_GOLD' });
    expect(byId.get(unknown._id.toString())).not.toHaveProperty('planName');
  });

  it('[TC-QA5A-EMP-043] the Super Admin organization detail names the organization subscription plan', async () => {
    const { token } = await createSuperAdmin('qa5-plan-org-admin');
    const created = await api()
      .post(`${ADMIN_BASE}/organizations`)
      .set(authHeader(token))
      .send({ name: 'QA5 Named Plan Co', type: 'company', ownerEmail: testEmail('qa5-named-plan'), planCode: 'COMPANY_GROWTH', idempotencyKey: `qa5-plan-${Date.now()}` });
    expect(created.status).toBe(201);
    const detail = await api().get(`${ADMIN_BASE}/organizations/${created.body.data.organization.id}`).set(authHeader(token));
    expect(detail.status).toBe(200);
    expect(detail.body.data.subscription).toMatchObject({ planCode: 'COMPANY_GROWTH', planName: 'Growth', status: 'active' });
  });
});

describe('QA-BL-284 the account page names a scheduled plan change', () => {
  it('[TC-QA5A-EMP-064] GET /subscription/me returns pendingPlanName from the catalog; an unknown code gets none', async () => {
    const { user, token } = await createUserWithToken({ label: 'qa5-pending-plan' });
    const me = () => api().get('/api/v1/subscription/me').set(authHeader(token));
    expect((await me()).status).toBe(200); // creates the FREE subscription
    await UserSubscription.updateOne({ userId: user._id, status: 'active' }, { $set: { pendingPlanCode: 'BASIC', pendingPlanEffectiveAt: new Date('2027-01-01') } });
    const named = await me();
    expect(named.body.data.subscription).toMatchObject({ pendingPlanCode: 'BASIC', pendingPlanName: 'Basic' });

    await UserSubscription.updateOne({ userId: user._id, status: 'active' }, { $set: { pendingPlanCode: 'LEGACY_GOLD' } });
    const unknown = await me();
    expect(unknown.body.data.subscription.pendingPlanCode).toBe('LEGACY_GOLD');
    expect(unknown.body.data.subscription).not.toHaveProperty('pendingPlanName');
  });
});
