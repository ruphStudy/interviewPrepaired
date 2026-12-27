/**
 * QA-BL-051 — interview-credit idempotency is scoped to the owning user and operation.
 *
 * Before the fix the ledger idempotency lookup and its unique index were global: a key another user had
 * already used swallowed this user's mutation and answered with the other user's ledger row (amount,
 * balanceAfter, description). These tests pin the scoped behaviour, the preserved duplicate-request
 * protection (including the concurrent insert race, forced deterministically) and the index migration.
 */
import { api } from '../helpers/app';
import { createUser, authHeader } from '../helpers/factories';
import { ADMIN_BASE, createSuperAdmin } from '../admin/fixtures';
import { IUser } from '../../../src/models/user.model';
import {
  InterviewCreditLedger,
  CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME,
  LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME,
} from '../../../src/models/InterviewCreditLedger.model';
import { interviewCreditService } from '../../../src/services/InterviewCreditService';
import { migrateCreditLedgerIdempotencyIndex } from '../../../src/migrations/creditLedgerIdempotencyIndex';

const adjustPath = (u: IUser) => `${ADMIN_BASE}/users/${u._id}/credits/adjust`;
const creditsPath = (u: IUser) => `${ADMIN_BASE}/users/${u._id}/credits`;
const balanceOf = (u: IUser) => interviewCreditService.getBalance(u._id.toString());

/**
 * Forces the next `misses` idempotency pre-check lookups to miss, so concurrent callers all reach the
 * balance mutation and the ledger insert: the outcome is then decided by the unique index alone, not by
 * which request happened to run its pre-check first.
 */
function forcePrecheckMisses(misses: number): jest.SpyInstance {
  const original = InterviewCreditLedger.findOne.bind(InterviewCreditLedger);
  let remaining = misses;
  return jest.spyOn(InterviewCreditLedger, 'findOne').mockImplementation(((filter: Record<string, unknown>) => {
    if (remaining > 0 && filter && 'idempotencyKey' in filter) {
      remaining -= 1;
      return Promise.resolve(null);
    }
    return original(filter);
  }) as never);
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('Interview credit idempotency isolation (QA-BL-051)', () => {
  it('[TC-CRD-IDEM-001] a key already used for one user is refused with 409 for another user (QA-BL-318, was: applied) and discloses nothing of the first user', async () => {
    const { token } = await createSuperAdmin();
    const a = await createUser({ label: 'idem-iso-a' });
    const b = await createUser({ label: 'idem-iso-b' });
    const first = await api().post(adjustPath(a)).set(authHeader(token)).send({ amount: 7, reason: 'Ticket A private note', idempotencyKey: 'support-ticket-1' });
    expect(first.status).toBe(200);

    // QA-BL-318 (QA-5B): one key identifies one adjustment, so reuse for another user is an explicit 409 —
    // never A's transaction (the QA-BL-051 leak) and never a silent drop.
    const second = await api().post(adjustPath(b)).set(authHeader(token)).send({ amount: 2, reason: 'Ticket B', idempotencyKey: 'support-ticket-1' });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(second.body.data).toBeUndefined();
    expect(JSON.stringify(second.body)).not.toContain('Ticket A private note');

    expect(await balanceOf(a)).toBe(7);
    expect(await balanceOf(b)).toBe(0);
    expect(await InterviewCreditLedger.countDocuments({ userId: a._id })).toBe(1);
    expect(await InterviewCreditLedger.countDocuments({ userId: b._id })).toBe(0);
    const fresh = await api().post(adjustPath(b)).set(authHeader(token)).send({ amount: 2, reason: 'Ticket B', idempotencyKey: 'support-ticket-2' });
    expect(fresh.status).toBe(200);
    expect(fresh.body.data).toMatchObject({ amount: 2, balanceAfter: 2 });

    const bHistory = await api().get(creditsPath(b)).set(authHeader(token));
    expect(bHistory.status).toBe(200);
    expect(JSON.stringify(bHistory.body)).not.toContain('Ticket A private note');
  });

  it('[TC-CRD-IDEM-002] a retried request with the same key for the same user is still applied exactly once', async () => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'idem-retry' });
    const body = { amount: 3, reason: 'Goodwill', idempotencyKey: 'goodwill-retry-1' };
    const first = await api().post(adjustPath(user)).set(authHeader(token)).send(body);
    const retry = await api().post(adjustPath(user)).set(authHeader(token)).send(body);
    expect([first.status, retry.status]).toEqual([200, 200]);
    expect(retry.body.data).toMatchObject({ amount: 3, balanceAfter: 3 });
    expect(await balanceOf(user)).toBe(3);
    expect(await InterviewCreditLedger.countDocuments({ userId: user._id })).toBe(1);
  });

  it('[TC-CRD-IDEM-003] the same user reusing a key for a different credit operation is rejected with 409 and changes nothing', async () => {
    const user = await createUser({ label: 'idem-op' });
    const userId = user._id.toString();
    await interviewCreditService.addCredits({ userId, amount: 5, type: 'PACK_GRANT', idempotencyKey: 'op-key-1' });
    await expect(interviewCreditService.consumeCredits({ userId, amount: 1, idempotencyKey: 'op-key-1' })).rejects.toMatchObject({ statusCode: 409 });
    expect(await balanceOf(user)).toBe(5);
    expect(await InterviewCreditLedger.countDocuments({ userId: user._id })).toBe(1);
  });

  it('[TC-CRD-IDEM-004] concurrent same-user requests that all miss the pre-check still credit once (unique index + compensation)', async () => {
    const user = await createUser({ label: 'idem-race' });
    const userId = user._id.toString();
    forcePrecheckMisses(3);
    const rows = await Promise.all(
      [0, 1, 2].map(() => interviewCreditService.addCredits({ userId, amount: 4, type: 'ADMIN_ADJUSTMENT', idempotencyKey: 'race-key-1' }))
    );
    const ids = new Set(rows.map((row) => String(row._id)));
    expect(ids.size).toBe(1);
    expect(await balanceOf(user)).toBe(4);
    expect(await InterviewCreditLedger.countDocuments({ userId: user._id })).toBe(1);
  });

  it('[TC-CRD-IDEM-005] concurrent requests for different users with the same key each apply to their own account', async () => {
    const users = await Promise.all([0, 1, 2].map((i) => createUser({ label: `idem-xrace-${i}` })));
    forcePrecheckMisses(3);
    const rows = await Promise.all(
      users.map((u, i) => interviewCreditService.addCredits({ userId: u._id.toString(), amount: i + 1, type: 'ADMIN_ADJUSTMENT', idempotencyKey: 'shared-key' }))
    );
    rows.forEach((row, i) => {
      expect(String(row.userId)).toBe(String(users[i]._id));
      expect(row.amount).toBe(i + 1);
    });
    expect(await Promise.all(users.map(balanceOf))).toEqual([1, 2, 3]);
  });

  it('[TC-CRD-IDEM-006] concurrent consumes with one key debit once and never go below zero', async () => {
    const user = await createUser({ label: 'idem-consume' });
    const userId = user._id.toString();
    await interviewCreditService.addCredits({ userId, amount: 1, type: 'PACK_GRANT' });
    forcePrecheckMisses(2);
    const results = await Promise.allSettled(
      [0, 1].map(() => interviewCreditService.consumeCredits({ userId, amount: 1, idempotencyKey: 'interview-consume:x' }))
    );
    expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
    expect(await balanceOf(user)).toBe(0);
    expect(await InterviewCreditLedger.countDocuments({ userId: user._id, type: 'CONSUME' })).toBe(1);
  });

  it('[TC-CRD-IDEM-007] the ledger carries the per-user unique index and not the legacy global one', async () => {
    const indexes = await InterviewCreditLedger.collection.indexes();
    const scoped = indexes.find((i) => i.name === CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME);
    expect(scoped).toMatchObject({ key: { userId: 1, idempotencyKey: 1 }, unique: true });
    expect(indexes.some((i) => i.name === LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME)).toBe(false);
  });

  it('[TC-CRD-IDEM-008] the index migration dry-runs by default, then replaces the legacy index, and is safe to re-run', async () => {
    const collection = InterviewCreditLedger.collection;
    // This file's own throwaway database: earlier tests legitimately reused keys across users, which the
    // legacy global index could not even be built over.
    await InterviewCreditLedger.deleteMany({});
    const a = await createUser({ label: 'mig-a' });
    const b = await createUser({ label: 'mig-b' });
    await interviewCreditService.addCredits({ userId: a._id.toString(), amount: 1, type: 'ADMIN_ADJUSTMENT', idempotencyKey: 'legacy-key' });
    // Recreate the pre-fix database state.
    await collection.dropIndex(CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME);
    await collection.createIndex({ idempotencyKey: 1 }, { unique: true, sparse: true, name: LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME });

    const dry = await migrateCreditLedgerIdempotencyIndex();
    expect(dry).toMatchObject({ apply: false, legacyIndexPresent: true, scopedIndexPresent: false, conflictingKeyGroups: 0 });
    expect(dry.actions).toEqual([`create ${CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME}`, `drop ${LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME}`]);
    expect((await collection.indexes()).some((i) => i.name === LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME)).toBe(true);
    // Under the legacy index, another user's reuse of the key is still refused, never applied to the wrong account.
    await expect(
      interviewCreditService.addCredits({ userId: b._id.toString(), amount: 2, type: 'ADMIN_ADJUSTMENT', idempotencyKey: 'legacy-key' })
    ).rejects.toBeDefined();
    expect(await balanceOf(b)).toBe(0);
    expect(await balanceOf(a)).toBe(1);

    const applied = await migrateCreditLedgerIdempotencyIndex({ apply: true });
    expect(applied.actions).toHaveLength(2);
    const names = (await collection.indexes()).map((i) => i.name);
    expect(names).toContain(CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME);
    expect(names).not.toContain(LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME);

    const again = await migrateCreditLedgerIdempotencyIndex({ apply: true });
    expect(again.actions).toEqual(['nothing to do']);

    const row = await interviewCreditService.addCredits({ userId: b._id.toString(), amount: 2, type: 'ADMIN_ADJUSTMENT', idempotencyKey: 'legacy-key' });
    expect(String(row.userId)).toBe(String(b._id));
    expect(await balanceOf(b)).toBe(2);
  });
});
