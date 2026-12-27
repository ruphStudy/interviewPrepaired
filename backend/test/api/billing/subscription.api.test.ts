/**
 * B2C subscription lifecycle and credit history over HTTP (QA Phase 2, group B, module M04).
 *
 * Paid plans are reached the way a customer reaches them: checkout + verified payment through the faked
 * provider boundary (./fakeRazorpay). Period boundaries are simulated by moving the stored period end into the past.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { createUserWithToken, authHeader } from '../helpers/factories';
import { installFakeRazorpay, FakeRazorpay } from './fakeRazorpay';
import { purchase } from './flows';
import { SubscriptionPlan } from '../../../src/models/SubscriptionPlan.model';
import { UserSubscription } from '../../../src/models/UserSubscription.model';
import { UserSubscriptionHistory, UserSubscriptionHistoryAction } from '../../../src/models/UserSubscriptionHistory.model';
import { InterviewCreditLedger } from '../../../src/models/InterviewCreditLedger.model';
import { InterviewCreditBalance } from '../../../src/models/InterviewCreditBalance.model';
import { interviewCreditService } from '../../../src/services/InterviewCreditService';

let rz: FakeRazorpay;
beforeEach(() => {
  rz = installFakeRazorpay();
});
afterEach(() => rz.restore());

const me = (token: string) => api().get('/api/v1/subscription/me').set(authHeader(token));
const post = (path: string, token: string, body: Record<string, unknown> = {}) => api().post(`/api/v1${path}`).set(authHeader(token)).send(body);
const balanceOf = async (userId: Types.ObjectId) => (await InterviewCreditBalance.findOne({ userId }))?.balance ?? 0;
const historyCount = (userId: Types.ObjectId, action: string) => UserSubscriptionHistory.countDocuments({ userId, action: action as UserSubscriptionHistoryAction });

async function freeUser(label = 'sub') {
  const { user, token } = await createUserWithToken({ label });
  expect((await me(token)).status).toBe(200);
  return { user, token };
}

async function paidUser(plan: string, label = 'paid') {
  const u = await freeUser(label);
  await purchase(rz, u.token, { plan });
  return u;
}

async function endCurrentPeriod(userId: Types.ObjectId) {
  await UserSubscription.updateOne({ userId, status: 'active' }, { $set: { currentPeriodEnd: new Date(Date.now() - 60_000) } });
}

describe('Plan catalogue and current subscription', () => {
  it('[TC-SUB-001] GET /subscription/plans is public, ordered FREE→PREMIUM, exposes only catalogue fields and hides inactive plans', async () => {
    const res = await api().get('/api/v1/subscription/plans');
    expect(res.status).toBe(200);
    expect(res.body.data.map((p: { code: string }) => p.code)).toEqual(['FREE', 'BASIC', 'PRO', 'PREMIUM']);
    for (const plan of res.body.data) {
      expect(Object.keys(plan).sort()).toEqual(['billingInterval', 'code', 'description', 'features', 'includedInterviews', 'name', 'priceInr', 'priceInrPaise']);
      expect(plan.priceInr).toBe(plan.priceInrPaise / 100);
    }
    expect(res.body.data[0]).toMatchObject({ code: 'FREE', priceInrPaise: 0, billingInterval: 'none', includedInterviews: 1 });
    expect(res.body.data[2]).toMatchObject({ code: 'PRO', priceInrPaise: 59900, billingInterval: 'month', includedInterviews: 10 });

    await SubscriptionPlan.updateOne({ code: 'PREMIUM' }, { $set: { isActive: false } });
    try {
      expect((await api().get('/api/v1/subscription/plans')).body.data.map((p: { code: string }) => p.code)).toEqual(['FREE', 'BASIC', 'PRO']);
    } finally {
      await SubscriptionPlan.updateOne({ code: 'PREMIUM' }, { $set: { isActive: true } });
    }
  });

  it('[TC-SUB-002] GET /subscription/me lazily gives a new account the FREE plan and its single starter credit, exactly once', async () => {
    const { user, token } = await createUserWithToken({ label: 'lazy' });
    expect((await api().get('/api/v1/subscription/me')).status).toBe(401);
    const first = await me(token);
    expect(first.status).toBe(200);
    expect(first.body.data.plan).toMatchObject({ code: 'FREE', priceInrPaise: 0, includedInterviews: 1 });
    expect(first.body.data.subscription).toMatchObject({ status: 'active', autoRenew: false, cancelAtPeriodEnd: false, source: 'system' });
    expect(first.body.data.subscription.currentPeriodEnd).toBeUndefined();

    const second = await me(token);
    expect(second.body.data.credits.balance).toBe(1);
    expect(await UserSubscription.countDocuments({ userId: user._id })).toBe(1);
    expect(await InterviewCreditLedger.countDocuments({ userId: user._id, idempotencyKey: `free-starter-credit:${user._id}` })).toBe(1);
    expect(await historyCount(user._id, 'created')).toBe(1);
  });

  it('[TC-SUB-003] credit history is the caller\'s own, newest first, with correct page/limit/total and validated parameters', async () => {
    const a = await freeUser('history-a');
    const b = await freeUser('history-b');
    for (let i = 1; i <= 24; i++) {
      await interviewCreditService.addCredits({ userId: a.user._id.toString(), amount: i, type: 'ADMIN_ADJUSTMENT', description: `qa grant ${i}` });
    }
    const p1 = await api().get('/api/v1/subscription/credits/history?page=1&limit=10').set(authHeader(a.token));
    expect(p1.status).toBe(200);
    expect(p1.body.data).toMatchObject({ page: 1, limit: 10, total: 25 });
    expect(p1.body.data.transactions).toHaveLength(10);
    expect(p1.body.data.transactions[0]).toMatchObject({ description: 'qa grant 24', amount: 24 });
    const p3 = await api().get('/api/v1/subscription/credits/history?page=3&limit=10').set(authHeader(a.token));
    expect(p3.body.data.transactions).toHaveLength(5);
    expect(p3.body.data.transactions[4]).toMatchObject({ type: 'PLAN_GRANT', amount: 1, balanceAfter: 1 });
    const dflt = await api().get('/api/v1/subscription/credits/history').set(authHeader(a.token));
    expect(dflt.body.data).toMatchObject({ page: 1, limit: 20 });
    expect(dflt.body.data.transactions).toHaveLength(20);
    for (const tx of dflt.body.data.transactions) expect(Object.keys(tx).sort()).toEqual(['amount', 'balanceAfter', 'createdAt', 'description', 'type']);

    const summary = await api().get('/api/v1/subscription/credits').set(authHeader(a.token));
    expect(summary.body.data.balance).toBe(1 + (24 * 25) / 2);
    expect(summary.body.data.recentTransactions).toHaveLength(20);

    const other = await api().get('/api/v1/subscription/credits/history?limit=100').set(authHeader(b.token));
    expect(other.body.data.total).toBe(1);
    for (const qs of ['page=0', 'limit=0', 'limit=101', 'page=x']) {
      expect((await api().get(`/api/v1/subscription/credits/history?${qs}`).set(authHeader(a.token))).status).toBe(400);
    }
    expect((await api().get('/api/v1/subscription/credits')).status).toBe(401);
  });
});

describe('Cancellation and renewal', () => {
  it('[TC-SUB-004] the FREE plan cannot be cancelled or resumed; an account with no subscription gets a harmless no-op', async () => {
    const { token } = await freeUser();
    for (const path of ['/subscription/cancel', '/subscription/me/cancel-at-period-end', '/subscription/me/resume-renewal']) {
      const res = await post(path, token);
      expect(res.status).toBe(400);
    }
    const bare = await createUserWithToken({ label: 'bare' });
    const noop = await post('/subscription/cancel', bare.token);
    expect(noop.status).toBe(200);
    expect(noop.body.message).toBe('No active subscription to cancel');
    expect(noop.body.data).toBeUndefined();
    expect(await UserSubscription.countDocuments({ userId: bare.user._id })).toBe(0);
  });

  it('[TC-SUB-005] cancel-at-period-end keeps the paid plan active until the period ends, is idempotent, and resume-renewal undoes it', async () => {
    const { user, token } = await paidUser('PRO');
    const sched = await post('/subscription/me/cancel-at-period-end', token);
    expect(sched.status).toBe(200);
    expect(sched.body.data).toMatchObject({ status: 'active', cancelAtPeriodEnd: true, autoRenew: false });
    expect(new Date(sched.body.data.currentPeriodEnd).getTime()).toBeGreaterThan(Date.now());
    expect((await post('/subscription/me/cancel-at-period-end', token)).body.data.cancelAtPeriodEnd).toBe(true);
    expect(await historyCount(user._id, 'cancel_scheduled')).toBe(1);
    expect((await me(token)).body.data).toMatchObject({ plan: { code: 'PRO' }, subscription: { status: 'active', cancelAtPeriodEnd: true, autoRenew: false } });

    const resumed = await post('/subscription/me/resume-renewal', token);
    expect(resumed.status).toBe(200);
    expect(resumed.body.data).toMatchObject({ status: 'active', cancelAtPeriodEnd: false, autoRenew: true });
    expect((await post('/subscription/me/resume-renewal', token)).status).toBe(200);
    expect(await historyCount(user._id, 'cancellation_resumed')).toBe(1);
    expect(await UserSubscription.findOne({ userId: user._id, status: 'active' })).toMatchObject({ planCode: 'PRO', cancelAtPeriodEnd: false, autoRenew: true });
  });

  it('[TC-SUB-006] POST /subscription/cancel honours cancelAtPeriodEnd=true and validates it as a boolean', async () => {
    const { user, token } = await paidUser('BASIC');
    const bad = await post('/subscription/cancel', token, { cancelAtPeriodEnd: 'soon' });
    expect(bad.status).toBe(400);
    expect(bad.body.errors[0].field).toBe('cancelAtPeriodEnd');
    const res = await post('/subscription/cancel', token, { cancelAtPeriodEnd: true });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'active', cancelAtPeriodEnd: true, autoRenew: false });
    expect(await UserSubscription.findOne({ userId: user._id, planCode: 'BASIC' })).toMatchObject({ status: 'active', cancelAtPeriodEnd: true });
  });

  it('[TC-SUB-007] immediate cancel ends the paid plan now, falls back to FREE without a second starter credit, and keeps bought credits', async () => {
    const { user, token } = await paidUser('PRO');
    expect(await balanceOf(user._id)).toBe(11);
    const res = await post('/subscription/cancel', token);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'cancelled', cancelAtPeriodEnd: false, autoRenew: false });
    expect(res.body.data.cancelledAt).toEqual(expect.any(String));
    expect(await historyCount(user._id, 'cancelled')).toBe(1);

    const after = await me(token);
    expect(after.body.data.plan.code).toBe('FREE');
    expect(after.body.data.credits.balance).toBe(11);
    expect(await InterviewCreditLedger.countDocuments({ userId: user._id, type: 'PLAN_GRANT', amount: 1 })).toBe(1);
    expect(await UserSubscription.countDocuments({ userId: user._id, status: 'active' })).toBe(1);
    expect((await post('/subscription/cancel', token)).status).toBe(400); // now on FREE
  });

  it('[TC-SUB-008] a paid plan past its period end expires on next read (one expiry record), falls back to FREE and cannot be resumed', async () => {
    const { user, token } = await paidUser('BASIC');
    await post('/subscription/me/cancel-at-period-end', token);
    await endCurrentPeriod(user._id);
    const late = await post('/subscription/me/resume-renewal', token);
    expect(late.status).toBe(400);
    expect(late.body.message).toMatch(/already ended/);

    const first = await me(token);
    const second = await me(token);
    expect(first.body.data.plan.code).toBe('FREE');
    expect(second.body.data.plan.code).toBe('FREE');
    expect(await UserSubscription.findOne({ userId: user._id, planCode: 'BASIC' })).toMatchObject({ status: 'expired', autoRenew: false });
    expect(await historyCount(user._id, 'expired')).toBe(1);
    expect(await balanceOf(user._id)).toBe(5); // 1 starter + 4 BASIC; credits do not expire with the plan and no new starter credit
    expect(await UserSubscription.countDocuments({ userId: user._id, status: 'active' })).toBe(1);
  });
});

describe('Scheduled downgrades', () => {
  it('[TC-SUB-009] a downgrade to a cheaper paid plan is scheduled for the period end, idempotently, without changing the current plan', async () => {
    const { user, token } = await paidUser('PREMIUM');
    const current = await UserSubscription.findOne({ userId: user._id, status: 'active' });
    const res = await post('/billing/subscription/downgrade', token, { planCode: 'basic' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'active', planCode: 'PREMIUM', pendingPlanCode: 'BASIC', cancelAtPeriodEnd: false, autoRenew: true });
    expect(new Date(res.body.data.pendingPlanEffectiveAt).getTime()).toBe(current!.currentPeriodEnd!.getTime());
    expect((await post('/billing/subscription/downgrade', token, { planCode: 'BASIC' })).status).toBe(200);
    expect(await historyCount(user._id, 'downgrade_scheduled')).toBe(1);
    expect((await me(token)).body.data).toMatchObject({ plan: { code: 'PREMIUM' }, subscription: { pendingPlanCode: 'BASIC' }, credits: { balance: 26 } });
  });

  it('[TC-SUB-010] downgrade targets must be real, active and cheaper; FREE accounts cannot downgrade; planCode is required', async () => {
    const basic = await paidUser('BASIC', 'basic');
    for (const planCode of ['PRO', 'BASIC', 'NOPE']) {
      const res = await post('/billing/subscription/downgrade', basic.token, { planCode });
      expect(res.status).toBe(400);
    }
    expect((await post('/billing/subscription/downgrade', basic.token, {})).status).toBe(400);
    const free = await freeUser('free');
    expect((await post('/billing/subscription/downgrade', free.token, { planCode: 'FREE' })).status).toBe(400);
    expect(await UserSubscription.findOne({ userId: basic.user._id, status: 'active' })).toMatchObject({ planCode: 'BASIC' });
    expect((await UserSubscription.findOne({ userId: basic.user._id, status: 'active' }))!.pendingPlanCode).toBeUndefined();
  });

  it('[TC-SUB-011] a scheduled downgrade can be cancelled; with nothing scheduled the call changes and records nothing', async () => {
    const { user, token } = await paidUser('PRO');
    const none = await post('/billing/subscription/downgrade/cancel', token);
    expect(none.status).toBe(200);
    expect(none.body.data.planCode).toBe('PRO');
    expect(await historyCount(user._id, 'downgrade_cancelled')).toBe(0); // nothing was scheduled, nothing recorded
    await post('/billing/subscription/downgrade', token, { planCode: 'BASIC' });
    const res = await post('/billing/subscription/downgrade/cancel', token);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ planCode: 'PRO', status: 'active', autoRenew: true });
    expect(res.body.data.pendingPlanCode).toBeUndefined();
    expect(await historyCount(user._id, 'downgrade_cancelled')).toBe(1);
  });

  it('[TC-SUB-012] a downgrade to FREE is a cancel-at-period-end; cancelling it restores renewal', async () => {
    const { token } = await paidUser('PRO');
    const res = await post('/billing/subscription/downgrade', token, { planCode: 'FREE' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ planCode: 'PRO', pendingPlanCode: 'FREE', cancelAtPeriodEnd: true, autoRenew: false });
    const undo = await post('/billing/subscription/downgrade/cancel', token);
    expect(undo.body.data).toMatchObject({ planCode: 'PRO', cancelAtPeriodEnd: false, autoRenew: true });
  });

  it('[TC-SUB-013] at the period boundary an UNPAID scheduled downgrade to a cheaper paid plan starts no paid period: the plan expires to FREE and no plan credits are granted (QA-BL-117)', async () => {
    const { user, token } = await paidUser('PREMIUM');
    await post('/billing/subscription/downgrade', token, { planCode: 'BASIC' });
    await endCurrentPeriod(user._id);
    const after = await me(token);
    expect(after.status).toBe(200);
    expect(after.body.data).toMatchObject({ plan: { code: 'FREE' }, subscription: { status: 'active' } });
    await me(token);
    expect(await balanceOf(user._id)).toBe(1 + 25);
    expect(await InterviewCreditLedger.countDocuments({ userId: user._id, type: 'PLAN_GRANT', amount: 4 })).toBe(0);
    expect(await historyCount(user._id, 'downgrade_applied')).toBe(0);
    expect(await historyCount(user._id, 'expired')).toBe(1);
    expect(await UserSubscription.countDocuments({ userId: user._id, planCode: 'BASIC' })).toBe(0);
    expect(await UserSubscription.countDocuments({ userId: user._id, status: 'active' })).toBe(1);
  });

  it('[TC-SUB-014] subscription mutations act only on the caller: a userId in the body is ignored', async () => {
    const victim = await paidUser('PRO', 'victim');
    const attacker = await freeUser('attacker');
    const res = await post('/subscription/me/cancel-at-period-end', attacker.token, { userId: victim.user._id.toString() });
    expect(res.status).toBe(400); // the attacker's own FREE plan
    await post('/billing/subscription/downgrade', attacker.token, { planCode: 'BASIC', userId: victim.user._id.toString() });
    expect(await UserSubscription.findOne({ userId: victim.user._id, status: 'active' })).toMatchObject({ planCode: 'PRO', cancelAtPeriodEnd: false });
    expect((await UserSubscription.findOne({ userId: victim.user._id, status: 'active' }))!.pendingPlanCode).toBeUndefined();
  });
});
