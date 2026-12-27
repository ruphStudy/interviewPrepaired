/**
 * QA Phase 2, group A: Super Admin B2C subscription and interview-credit controls over real HTTP.
 * /api/v1/admin/users/:userId/subscription[/plan|/cancel] and /credits[/adjust]. Balances are checked against the
 * credit projection AND the ledger after every operation.
 */
import { api } from '../helpers/app';
import { createUser, authHeader } from '../helpers/factories';
import { UserSubscription } from '../../../src/models/UserSubscription.model';
import { InterviewCreditLedger } from '../../../src/models/InterviewCreditLedger.model';
import { InterviewCreditBalance } from '../../../src/models/InterviewCreditBalance.model';
import { interviewCreditService } from '../../../src/services/InterviewCreditService';
import { userSubscriptionService } from '../../../src/services/UserSubscriptionService';
import { IUser } from '../../../src/models/user.model';
import { ADMIN_BASE, createSuperAdmin, oid } from './fixtures';

const userPath = (u: IUser | string, suffix: string) => `${ADMIN_BASE}/users/${typeof u === 'string' ? u : u._id}${suffix}`;

/** Ledger sum must equal the projected balance: the two never drift. */
async function expectLedgerMatchesBalance(user: IUser): Promise<number> {
  const rows = await InterviewCreditLedger.find({ userId: user._id });
  const sum = rows.reduce((s, r) => s + r.amount, 0);
  const balance = await interviewCreditService.getBalance(user._id.toString());
  expect(sum).toBe(balance);
  return balance;
}

describe('Super Admin view of a user subscription', () => {
  it('[TC-ADM-BIL-001] a user with no subscription is lazily given FREE with its one starter credit, and the view reports both', async () => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'sub-view' });
    expect(await UserSubscription.countDocuments({ userId: user._id })).toBe(0);

    const res = await api().get(userPath(user, '/subscription')).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data.user).toEqual({ id: user._id.toString(), name: user.name, email: user.email });
    expect(res.body.data.plan).toMatchObject({ code: 'FREE', priceInrPaise: 0, billingInterval: 'none', includedInterviews: 1 });
    expect(res.body.data.subscription.status).toBe('active');
    expect(res.body.data.credits).toEqual({ balance: 1 });
    expect(await UserSubscription.countDocuments({ userId: user._id, status: 'active' })).toBe(1);
    await expectLedgerMatchesBalance(user);

    // Viewing again never re-grants the lifetime FREE starter credit.
    const again = await api().get(userPath(user, '/subscription')).set(authHeader(token));
    expect(again.body.data.credits).toEqual({ balance: 1 });
    expect(await UserSubscription.countDocuments({ userId: user._id })).toBe(1);
  });

  it('[TC-ADM-BIL-002] unknown user ids are 404 and malformed ids are 400 on every subscription/credit route', async () => {
    const { token } = await createSuperAdmin();
    const ghost = oid();
    expect((await api().get(userPath(ghost, '/subscription')).set(authHeader(token))).status).toBe(404);
    expect((await api().post(userPath(ghost, '/subscription/plan')).set(authHeader(token)).send({ planCode: 'PRO' })).status).toBe(404);
    expect((await api().post(userPath(ghost, '/subscription/cancel')).set(authHeader(token)).send({})).status).toBe(404);
    expect((await api().post(userPath(ghost, '/credits/adjust')).set(authHeader(token)).send({ amount: 1, reason: 'Ghost user probe', idempotencyKey: 'qa-ghost-0001' })).status).toBe(404);
    expect((await api().get(userPath(ghost, '/credits')).set(authHeader(token))).status).toBe(404);
    expect((await api().get(userPath('bad-id', '/subscription')).set(authHeader(token))).status).toBe(400);
    expect(await UserSubscription.countDocuments({ userId: ghost })).toBe(0);
  });
});

describe('Super Admin plan changes', () => {
  it('[TC-ADM-BIL-003] assigning PRO cancels the previous subscription, starts a monthly period and grants PRO credits on top of the balance', async () => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'to-pro' });
    await userSubscriptionService.ensureFreeSubscription(user._id.toString());
    await interviewCreditService.grantPlanCredits(user._id.toString(), (await userSubscriptionService.getCurrentSubscription(user._id.toString()))!);
    expect(await interviewCreditService.getBalance(user._id.toString())).toBe(1);

    const res = await api().post(userPath(user, '/subscription/plan')).set(authHeader(token)).send({ planCode: 'PRO' });
    expect(res.status).toBe(200);
    expect(res.body.data.subscription).toMatchObject({ planCode: 'PRO', status: 'active', source: 'admin' });
    const start = new Date(res.body.data.subscription.currentPeriodStart);
    const end = new Date(res.body.data.subscription.currentPeriodEnd);
    expect(end.getTime()).toBeGreaterThan(start.getTime() + 27 * 24 * 3600 * 1000);
    expect(res.body.data.credits).toEqual({ balance: 11 });

    const subs = await UserSubscription.find({ userId: user._id }).sort({ createdAt: 1 });
    expect(subs.map((s) => [s.planCode, s.status])).toEqual([
      ['FREE', 'cancelled'],
      ['PRO', 'active'],
    ]);
    expect(await expectLedgerMatchesBalance(user)).toBe(11);
    const grant = await InterviewCreditLedger.findOne({ userId: user._id, type: 'PLAN_GRANT', amount: 10 });
    expect(grant).not.toBeNull();

    const view = await api().get(userPath(user, '/subscription')).set(authHeader(token));
    expect(view.body.data.plan.code).toBe('PRO');
    expect(view.body.data.subscription.source).toBe('admin');
  });

  it('[TC-ADM-BIL-004] an unknown or missing plan code is rejected with 400 and the current subscription is untouched', async () => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'bad-plan' });
    await userSubscriptionService.ensureFreeSubscription(user._id.toString());
    for (const body of [{ planCode: 'PLATINUM' }, {}, { planCode: '' }]) {
      const res = await api().post(userPath(user, '/subscription/plan')).set(authHeader(token)).send(body);
      expect(res.status).toBe(400);
    }
    const subs = await UserSubscription.find({ userId: user._id });
    expect(subs.map((s) => [s.planCode, s.status])).toEqual([['FREE', 'active']]);
  });

  it('[TC-ADM-BIL-005] cancelling FREE is refused; cancelling a paid plan at period end keeps it active, an immediate cancel ends it', async () => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'cancel' });
    await userSubscriptionService.ensureFreeSubscription(user._id.toString());
    const free = await api().post(userPath(user, '/subscription/cancel')).set(authHeader(token)).send({});
    expect(free.status).toBe(400);
    expect(free.body.message).toBe('The Free plan cannot be cancelled');

    expect((await api().post(userPath(user, '/subscription/plan')).set(authHeader(token)).send({ planCode: 'BASIC' })).status).toBe(200);
    const atEnd = await api().post(userPath(user, '/subscription/cancel')).set(authHeader(token)).send({ cancelAtPeriodEnd: true });
    expect(atEnd.status).toBe(200);
    expect(atEnd.body.data).toMatchObject({ status: 'active', cancelAtPeriodEnd: true });
    expect(await UserSubscription.findOne({ userId: user._id, planCode: 'BASIC' })).toMatchObject({ status: 'active', cancelAtPeriodEnd: true, autoRenew: false });

    const now = await api().post(userPath(user, '/subscription/cancel')).set(authHeader(token)).send({ cancelAtPeriodEnd: false });
    expect(now.status).toBe(200);
    expect(now.body.data.status).toBe('cancelled');
    expect(now.body.data.cancelledAt).toBeTruthy();
    expect(await UserSubscription.findOne({ userId: user._id, planCode: 'BASIC' })).toMatchObject({ status: 'cancelled' });

    // Credits already granted are not clawed back by a cancellation.
    expect(await expectLedgerMatchesBalance(user)).toBe(5);

    const nothingLeft = await api().post(userPath(user, '/subscription/cancel')).set(authHeader(token)).send({});
    expect(nothingLeft.status).toBe(200);
    expect(nothingLeft.body.message).toBe('No active subscription to cancel');

    const bad = await api().post(userPath(user, '/subscription/cancel')).set(authHeader(token)).send({ cancelAtPeriodEnd: 'soon' });
    expect(bad.status).toBe(400);
  });
});

describe('Super Admin credit adjustments and ledger', () => {
  it('[TC-ADM-BIL-006] positive and negative adjustments move the balance, are ledgered with the admin as reference, and the history pages correctly', async () => {
    const { user: admin, token } = await createSuperAdmin();
    const user = await createUser({ label: 'adjust' });

    const add = await api().post(userPath(user, '/credits/adjust')).set(authHeader(token)).send({ amount: 5, reason: 'Goodwill top-up', idempotencyKey: `qa-bil-006-add-${user._id}` });
    expect(add.status).toBe(200);
    expect(add.body.data).toMatchObject({ type: 'ADMIN_ADJUSTMENT', amount: 5, balanceAfter: 5, description: 'Goodwill top-up' });

    const remove = await api().post(userPath(user, '/credits/adjust')).set(authHeader(token)).send({ amount: -2, reason: 'Correction', idempotencyKey: `qa-bil-006-remove-${user._id}` });
    expect(remove.status).toBe(200);
    expect(remove.body.data).toMatchObject({ amount: -2, balanceAfter: 3 });

    const rows = await InterviewCreditLedger.find({ userId: user._id, type: 'ADMIN_ADJUSTMENT' });
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.referenceType === 'admin' && r.referenceId === admin._id.toString())).toBe(true);
    expect(await expectLedgerMatchesBalance(user)).toBe(3);

    const page1 = await api().get(`${userPath(user, '/credits')}?page=1&limit=1`).set(authHeader(token));
    expect(page1.status).toBe(200);
    expect(page1.body.data).toMatchObject({ balance: 3, page: 1, limit: 1, total: 2 });
    expect(page1.body.data.transactions).toHaveLength(1);
    expect(page1.body.data.transactions[0]).toMatchObject({ type: 'ADMIN_ADJUSTMENT', amount: -2, balanceAfter: 3, referenceType: 'admin' });
    const page2 = await api().get(`${userPath(user, '/credits')}?page=2&limit=1`).set(authHeader(token));
    expect(page2.body.data.transactions[0]).toMatchObject({ amount: 5, balanceAfter: 5 });
    expect(JSON.stringify(page2.body)).not.toMatch(/idempotencyKey|metadata/);
  });

  it('[TC-ADM-BIL-007] a removal larger than the balance is refused with 402 INSUFFICIENT_INTERVIEW_CREDITS (QA-BL-317, was 400) and leaves balance and ledger unchanged', async () => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'overdraw' });
    await api().post(userPath(user, '/credits/adjust')).set(authHeader(token)).send({ amount: 2, reason: 'Seed credits', idempotencyKey: `qa-bil-007-seed-${user._id}` });
    const res = await api().post(userPath(user, '/credits/adjust')).set(authHeader(token)).send({ amount: -3, reason: 'Too much', idempotencyKey: `qa-bil-007-over-${user._id}` });
    expect(res.status).toBe(402);
    expect(res.body.message).toBe('Insufficient interview credit balance');
    expect(res.body.code).toBe('INSUFFICIENT_INTERVIEW_CREDITS');
    expect(await expectLedgerMatchesBalance(user)).toBe(2);
    expect(await InterviewCreditLedger.countDocuments({ userId: user._id })).toBe(1);
  });

  it.each([
    ['zero amount', { amount: 0, reason: 'zero' }, 'amount must not be zero'],
    ['fractional amount', { amount: 1.5, reason: 'fraction' }, 'amount must be an integer'],
    ['text amount', { amount: 'ten', reason: 'text' }, 'amount must be an integer'],
    ['missing reason', { amount: 1 }, 'reason is required'],
    ['blank reason', { amount: 1, reason: '   ' }, 'reason must be 5-300 characters'],
    ['301-character reason', { amount: 1, reason: 'r'.repeat(301) }, 'reason must be 5-300 characters'],
  ])('[TC-ADM-BIL-008] invalid adjustment (%s) is a 400 and writes nothing', async (_label, body, message) => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'bad-adjust' });
    const res = await api().post(userPath(user, '/credits/adjust')).set(authHeader(token)).send(body);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain(message);
    expect(await InterviewCreditLedger.countDocuments({ userId: user._id })).toBe(0);
    expect(await InterviewCreditBalance.countDocuments({ userId: user._id })).toBe(0);
  });

  it('[TC-ADM-BIL-009] a retried adjustment with the same idempotency key is applied once, even when both requests race', async () => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'idem' });
    const body = { amount: 4, reason: 'Support ticket QA-1', idempotencyKey: `qa-idem-${user._id}` };
    const [a, b] = await Promise.all([
      api().post(userPath(user, '/credits/adjust')).set(authHeader(token)).send(body),
      api().post(userPath(user, '/credits/adjust')).set(authHeader(token)).send(body),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.data.balanceAfter).toBe(4);
    expect(b.body.data.balanceAfter).toBe(4);
    const c = await api().post(userPath(user, '/credits/adjust')).set(authHeader(token)).send(body);
    expect(c.status).toBe(200);
    expect(await InterviewCreditLedger.countDocuments({ userId: user._id })).toBe(1);
    expect(await expectLedgerMatchesBalance(user)).toBe(4);
  });

  it('[TC-ADM-BIL-010] concurrent removals never take the balance below zero', async () => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'race-remove' });
    await api().post(userPath(user, '/credits/adjust')).set(authHeader(token)).send({ amount: 3, reason: 'Seed credits', idempotencyKey: `qa-bil-010-seed-${user._id}` });
    const results = await Promise.all(
      [0, 1, 2, 3, 4].map((i) => api().post(userPath(user, '/credits/adjust')).set(authHeader(token)).send({ amount: -1, reason: 'Race removal', idempotencyKey: `qa-bil-010-race-${i}-${user._id}` }))
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 200, 200, 402, 402]); // QA-BL-317 (QA-5B): insufficient balance is 402, was 400
    expect(await expectLedgerMatchesBalance(user)).toBe(0);
  });

  it('[TC-ADM-BIL-011] credit history query bounds are validated', async () => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'hist-bounds' });
    expect((await api().get(`${userPath(user, '/credits')}?limit=101`).set(authHeader(token))).status).toBe(400);
    expect((await api().get(`${userPath(user, '/credits')}?page=0`).set(authHeader(token))).status).toBe(400);
    const empty = await api().get(userPath(user, '/credits')).set(authHeader(token));
    expect(empty.body.data).toEqual({ balance: 0, page: 1, limit: 20, total: 0, transactions: [] });
  });
});
