/**
 * QA Phase 2B — controlled index migrations, exercised ONLY against this test
 * file's own throwaway in-memory database (the api project's setup proves the
 * server is the run's ephemeral mongod, never 27017 and never a shared
 * environment).
 *
 *  - creditLedgerIdempotencyIndex.ts (QA-BL-051): legacy global
 *    {idempotencyKey} unique  →  per-user {userId, idempotencyKey} unique.
 *  - userSubscriptionCurrentIndex.ts (QA-BL-056): legacy non-unique {userId}
 *    →  unique "one current subscription per user" + unique per payment order.
 *
 * Covered: dry run without mutation, existing-index detection, representative
 * history, create/drop ordering, re-runs, recovery after a failed step,
 * concurrent writes during the migration, cross-user key reuse afterwards,
 * conflict/duplicate abort, and the documented rollback limitation.
 */
import { Types } from 'mongoose';
import { createUser } from '../helpers/factories';
import { IUser } from '../../../src/models/user.model';
import {
  InterviewCreditLedger,
  CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME,
  LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME,
} from '../../../src/models/InterviewCreditLedger.model';
import { InterviewCreditBalance } from '../../../src/models/InterviewCreditBalance.model';
import { UserSubscription, UserSubscriptionStatus, CURRENT_SUBSCRIPTION_INDEX_NAME } from '../../../src/models/UserSubscription.model';
import { interviewCreditService } from '../../../src/services/InterviewCreditService';
import { migrateCreditLedgerIdempotencyIndex } from '../../../src/migrations/creditLedgerIdempotencyIndex';
import {
  migrateUserSubscriptionCurrentIndex,
  LEGACY_USER_SUBSCRIPTION_INDEX_NAME,
  PAYMENT_ORDER_INDEX_NAME,
  USER_CREATED_INDEX_NAME,
} from '../../../src/migrations/userSubscriptionCurrentIndex';

const ledger = InterviewCreditLedger.collection;
const subscriptions = UserSubscription.collection;
const indexNames = async (collection: typeof ledger): Promise<string[]> => (await collection.indexes()).map((i) => i.name as string).sort();
const snapshot = async (collection: typeof ledger) => ({
  docs: await collection.find({}).sort({ _id: 1 }).toArray(),
  indexes: await collection.indexes(),
});
const balanceOf = (u: IUser) => interviewCreditService.getBalance(u._id.toString());

/** Puts the ledger back into the pre-QA-BL-051 index state (legacy global unique index only). */
const restoreLegacyLedgerIndexes = async (): Promise<void> => {
  const names = await indexNames(ledger);
  if (names.includes(CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME)) await ledger.dropIndex(CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME);
  if (!names.includes(LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME)) {
    await ledger.createIndex({ idempotencyKey: 1 }, { unique: true, sparse: true, name: LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME });
  }
};

/** Representative pre-migration history: grants, consumption, refunds and adjustments, with and without keys. */
const seedLedgerHistory = async (users: IUser[]): Promise<void> => {
  for (const [i, user] of users.entries()) {
    const id = user._id.toString();
    /* eslint-disable no-await-in-loop */
    await interviewCreditService.addCredits({ userId: id, amount: 5, type: 'PLAN_GRANT', idempotencyKey: `plan-grant:${id}` });
    await interviewCreditService.addCredits({ userId: id, amount: 3, type: 'PACK_GRANT' });
    await interviewCreditService.consumeCredits({ userId: id, amount: 1, idempotencyKey: `consume:${id}:1` });
    await interviewCreditService.consumeCredits({ userId: id, amount: 1 });
    await interviewCreditService.refundCredits({ userId: id, amount: 1, idempotencyKey: `refund:${id}:1` });
    await interviewCreditService.addCredits({ userId: id, amount: 2 + i, type: 'ADMIN_ADJUSTMENT', idempotencyKey: `ticket-${i}` });
    /* eslint-enable no-await-in-loop */
  }
};

afterEach(() => {
  jest.restoreAllMocks();
});

describe('creditLedgerIdempotencyIndex migration (QA-BL-051)', () => {
  let users: IUser[];

  beforeAll(async () => {
    users = [await createUser({ label: 'mig-hist-a' }), await createUser({ label: 'mig-hist-b' }), await createUser({ label: 'mig-hist-c' })];
    await restoreLegacyLedgerIndexes();
    await seedLedgerHistory(users);
  });

  it('[TC-MIG-CRD-001] a dry run reports the plan and changes nothing (documents and indexes byte-identical)', async () => {
    const before = await snapshot(ledger);

    const report = await migrateCreditLedgerIdempotencyIndex();

    expect(report).toMatchObject({ apply: false, legacyIndexPresent: true, scopedIndexPresent: false, conflictingKeyGroups: 0 });
    expect(report.actions).toEqual([`create ${CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME}`, `drop ${LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME}`]);
    expect(await snapshot(ledger)).toEqual(before);
  });

  it('[TC-MIG-CRD-002] a failed create leaves the legacy index in place (still protected) and a re-run completes', async () => {
    jest.spyOn(ledger, 'createIndex').mockRejectedValueOnce(new Error('simulated createIndex failure'));
    const dropSpy = jest.spyOn(ledger, 'dropIndex');

    await expect(migrateCreditLedgerIdempotencyIndex({ apply: true })).rejects.toThrow('simulated createIndex failure');
    expect(dropSpy).not.toHaveBeenCalled();
    expect(await indexNames(ledger)).toContain(LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME);
    jest.restoreAllMocks();

    const report = await migrateCreditLedgerIdempotencyIndex({ apply: true });
    expect(report.actions).toHaveLength(2);
    expect(await indexNames(ledger)).toContain(CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME);
    expect(await indexNames(ledger)).not.toContain(LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME);
  });

  it('[TC-MIG-CRD-003] the scoped index is always created before the legacy one is dropped; a failed drop leaves both (stricter, never weaker) and a re-run only drops', async () => {
    await restoreLegacyLedgerIndexes();
    const order: string[] = [];
    const realCreate = ledger.createIndex.bind(ledger);
    jest.spyOn(ledger, 'createIndex').mockImplementation(((...args: Parameters<typeof ledger.createIndex>) => {
      order.push('create');
      return realCreate(...args);
    }) as never);
    jest.spyOn(ledger, 'dropIndex').mockImplementationOnce((() => {
      order.push('drop');
      return Promise.reject(new Error('simulated dropIndex failure'));
    }) as never);

    await expect(migrateCreditLedgerIdempotencyIndex({ apply: true })).rejects.toThrow('simulated dropIndex failure');
    expect(order).toEqual(['create', 'drop']);
    const names = await indexNames(ledger);
    expect(names).toEqual(expect.arrayContaining([CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME, LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME]));
    jest.restoreAllMocks();

    const detected = await migrateCreditLedgerIdempotencyIndex();
    expect(detected).toMatchObject({ legacyIndexPresent: true, scopedIndexPresent: true });
    expect(detected.actions).toEqual([`drop ${LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME}`]);
    await migrateCreditLedgerIdempotencyIndex({ apply: true });
    expect((await migrateCreditLedgerIdempotencyIndex({ apply: true })).actions).toEqual(['nothing to do']);
  });

  it('[TC-MIG-CRD-004] credit operations running concurrently with the migration stay exactly-once and the ledger reconciles with every balance', async () => {
    await restoreLegacyLedgerIndexes();
    const ops: Array<Promise<unknown>> = [];
    for (const [i, user] of users.entries()) {
      const id = user._id.toString();
      for (let n = 0; n < 4; n++) {
        // Each operation is sent twice (a client retry) with the same key.
        ops.push(interviewCreditService.addCredits({ userId: id, amount: 2, type: 'PACK_GRANT', idempotencyKey: `during-mig:${id}:${n}` }));
        ops.push(interviewCreditService.addCredits({ userId: id, amount: 2, type: 'PACK_GRANT', idempotencyKey: `during-mig:${id}:${n}` }));
      }
      ops.push(interviewCreditService.consumeCredits({ userId: id, amount: 1, idempotencyKey: `during-mig-consume:${i}:${id}` }));
    }
    const [migration, ...results] = await Promise.allSettled([migrateCreditLedgerIdempotencyIndex({ apply: true }), ...ops]);

    expect(migration.status).toBe('fulfilled');
    // A same-key retry may be told to retry (409) while the first is in flight; nothing may fail otherwise.
    for (const r of results) {
      if (r.status === 'rejected') expect((r.reason as { statusCode?: number }).statusCode).toBe(409);
    }
    for (const user of users) {
      const id = user._id.toString();
      // eslint-disable-next-line no-await-in-loop
      const rows = await InterviewCreditLedger.find({ userId: user._id }).lean();
      const keys = rows.filter((r) => r.idempotencyKey).map((r) => r.idempotencyKey);
      expect(new Set(keys).size).toBe(keys.length);
      expect(rows.filter((r) => String(r.idempotencyKey).startsWith(`during-mig:${id}:`))).toHaveLength(4);
      // eslint-disable-next-line no-await-in-loop
      expect(await balanceOf(user)).toBe(rows.reduce((sum, r) => sum + r.amount, 0));
    }
    expect(await indexNames(ledger)).not.toContain(LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME);
  });

  it('[TC-MIG-CRD-005] after the migration another user can reuse a key; rolling back to the global index is then impossible (documented limitation)', async () => {
    const [a, b] = users;
    const reused = await interviewCreditService.addCredits({ userId: b._id.toString(), amount: 4, type: 'ADMIN_ADJUSTMENT', idempotencyKey: `plan-grant:${a._id}` });
    expect(String(reused.userId)).toBe(String(b._id));

    // Rollback limitation: once two users share a key, the legacy global unique index can no longer be built.
    await expect(
      ledger.createIndex({ idempotencyKey: 1 }, { unique: true, sparse: true, name: LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME })
    ).rejects.toMatchObject({ code: 11000 });

    // Undo this test's own cross-user reuse so later tests can recreate the legacy state.
    await InterviewCreditLedger.deleteOne({ _id: reused._id });
    await InterviewCreditBalance.updateOne({ userId: b._id }, { $inc: { balance: -4 } });
  });

  it('[TC-MIG-CRD-006] duplicate (userId, key) rows make the migration abort without touching any index', async () => {
    await restoreLegacyLedgerIndexes();
    // Only possible with neither unique index present (e.g. a hand-edited database).
    await ledger.dropIndex(LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME);
    const userId = new Types.ObjectId();
    const row = { userId, type: 'ADMIN_ADJUSTMENT', amount: 1, balanceAfter: 1, idempotencyKey: 'dup-key', createdAt: new Date(), updatedAt: new Date() };
    await ledger.insertMany([{ ...row }, { ...row }]);
    const before = await indexNames(ledger);

    const report = await migrateCreditLedgerIdempotencyIndex({ apply: true });

    expect(report.conflictingKeyGroups).toBe(1);
    expect(report.actions[0]).toMatch(/^abort/);
    expect(await indexNames(ledger)).toEqual(before);
    await ledger.deleteMany({ userId });
    await migrateCreditLedgerIdempotencyIndex({ apply: true });
    expect(await indexNames(ledger)).toContain(CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME);
  });

  it('[TC-MIG-CRD-007] the claim-first credit path leaves no balance and no ledger row when the legacy index refuses a cross-user key (pre-migration window)', async () => {
    await restoreLegacyLedgerIndexes();
    const [a] = users;
    const fresh = await createUser({ label: 'mig-fresh' });
    await expect(
      interviewCreditService.addCredits({ userId: fresh._id.toString(), amount: 9, type: 'ADMIN_ADJUSTMENT', idempotencyKey: `consume:${a._id}:1` })
    ).rejects.toBeDefined();
    expect(await balanceOf(fresh)).toBe(0);
    expect(await InterviewCreditLedger.countDocuments({ userId: fresh._id })).toBe(0);
    expect(await InterviewCreditBalance.countDocuments({ userId: fresh._id, balance: { $ne: 0 } })).toBe(0);
    await migrateCreditLedgerIdempotencyIndex({ apply: true });
  });
});

describe('userSubscriptionCurrentIndex migration (QA-BL-056)', () => {
  const sub = (userId: Types.ObjectId, status: UserSubscriptionStatus, extra: Record<string, unknown> = {}) => ({
    userId,
    planId: new Types.ObjectId(),
    planCode: 'PRO',
    status,
    currentPeriodStart: new Date(),
    startedAt: new Date(),
    source: 'admin' as const,
    cancelAtPeriodEnd: false,
    autoRenew: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...extra,
  });

  /** The pre-QA-BL-056 state: only the non-unique {userId} lookup index. */
  const restoreLegacySubscriptionIndexes = async (): Promise<void> => {
    for (const name of [CURRENT_SUBSCRIPTION_INDEX_NAME, PAYMENT_ORDER_INDEX_NAME, USER_CREATED_INDEX_NAME]) {
      // eslint-disable-next-line no-await-in-loop
      if ((await indexNames(subscriptions)).includes(name)) await subscriptions.dropIndex(name);
    }
    if (!(await indexNames(subscriptions)).includes(LEGACY_USER_SUBSCRIPTION_INDEX_NAME)) {
      await subscriptions.createIndex({ userId: 1 }, { name: LEGACY_USER_SUBSCRIPTION_INDEX_NAME });
    }
  };

  beforeAll(async () => {
    await UserSubscription.init();
    await restoreLegacySubscriptionIndexes();
    // Representative history: several cancelled/expired periods and at most one current one per user.
    const docs = [];
    for (let u = 0; u < 5; u++) {
      const userId = new Types.ObjectId();
      docs.push(sub(userId, 'cancelled'), sub(userId, 'expired'), sub(userId, u % 2 ? 'active' : 'trial', { paymentOrderId: new Types.ObjectId() }));
    }
    docs.push(sub(new Types.ObjectId(), 'past_due'));
    await subscriptions.insertMany(docs);
  });

  it('[TC-MIG-SUB-001] a dry run on legacy indexes reports the plan and changes nothing', async () => {
    const before = await snapshot(subscriptions);

    const report = await migrateUserSubscriptionCurrentIndex();

    expect(report).toMatchObject({
      apply: false,
      legacyIndexPresent: true,
      currentIndexPresent: false,
      paymentOrderIndexPresent: false,
      usersWithMultipleCurrentSubscriptions: 0,
      duplicatePaymentOrderGroups: 0,
    });
    expect(report.actions).toEqual([
      `create ${USER_CREATED_INDEX_NAME}`,
      `drop ${LEGACY_USER_SUBSCRIPTION_INDEX_NAME}`,
      `create ${CURRENT_SUBSCRIPTION_INDEX_NAME}`,
      `create ${PAYMENT_ORDER_INDEX_NAME}`,
    ]);
    expect(await snapshot(subscriptions)).toEqual(before);
  });

  it('[TC-MIG-SUB-002] a user with two current subscriptions aborts the migration with the affected user listed and nothing changed; once resolved it completes', async () => {
    const userId = new Types.ObjectId();
    const second = (await subscriptions.insertMany([sub(userId, 'active'), sub(userId, 'active')])).insertedIds[1];
    const before = await indexNames(subscriptions);

    const report = await migrateUserSubscriptionCurrentIndex({ apply: true });

    expect(report.usersWithMultipleCurrentSubscriptions).toBe(1);
    expect(report.sampleUserIds).toEqual([userId.toString()]);
    expect(report.actions[0]).toMatch(/^abort/);
    expect(await indexNames(subscriptions)).toEqual(before);

    // The operator resolves the duplicate (the script never picks one).
    await subscriptions.updateOne({ _id: second }, { $set: { status: 'cancelled' } });
    const applied = await migrateUserSubscriptionCurrentIndex({ apply: true });
    expect(applied.actions).toHaveLength(4);
    const names = await indexNames(subscriptions);
    expect(names).toEqual(expect.arrayContaining([CURRENT_SUBSCRIPTION_INDEX_NAME, PAYMENT_ORDER_INDEX_NAME, USER_CREATED_INDEX_NAME]));
    expect(names).not.toContain(LEGACY_USER_SUBSCRIPTION_INDEX_NAME);
    expect((await migrateUserSubscriptionCurrentIndex({ apply: true })).actions).toEqual(['nothing to do']);
  });

  it('[TC-MIG-SUB-003] after the migration the database itself refuses a second current subscription or a second subscription for one payment order', async () => {
    const userId = new Types.ObjectId();
    const orderId = new Types.ObjectId();
    await UserSubscription.create(sub(userId, 'active', { paymentOrderId: orderId }));
    await expect(UserSubscription.create(sub(userId, 'trial'))).rejects.toMatchObject({ code: 11000 });
    await expect(UserSubscription.create(sub(new Types.ObjectId(), 'active', { paymentOrderId: orderId }))).rejects.toMatchObject({ code: 11000 });
    // History rows are unrestricted.
    await UserSubscription.create(sub(userId, 'cancelled'));
    await UserSubscription.create(sub(userId, 'expired'));
  });

  it('[TC-MIG-SUB-004] a failure part-way through is recovered by re-running (each step is skipped once done)', async () => {
    await restoreLegacySubscriptionIndexes();
    const realCreate = subscriptions.createIndex.bind(subscriptions);
    let calls = 0;
    jest.spyOn(subscriptions, 'createIndex').mockImplementation(((...args: Parameters<typeof subscriptions.createIndex>) => {
      calls += 1;
      if (calls === 2) return Promise.reject(new Error('simulated failure building the unique index'));
      return realCreate(...args);
    }) as never);

    await expect(migrateUserSubscriptionCurrentIndex({ apply: true })).rejects.toThrow('simulated failure');
    jest.restoreAllMocks();
    const partial = await migrateUserSubscriptionCurrentIndex();
    expect(partial.actions).toEqual([`create ${CURRENT_SUBSCRIPTION_INDEX_NAME}`, `create ${PAYMENT_ORDER_INDEX_NAME}`]);

    await migrateUserSubscriptionCurrentIndex({ apply: true });
    expect((await migrateUserSubscriptionCurrentIndex()).actions).toEqual(['nothing to do']);
  });
});
