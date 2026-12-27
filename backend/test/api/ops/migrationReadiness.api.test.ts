/**
 * QA Phase 2D — operational readiness of the four controlled index migrations,
 * exercised ONLY against this test file's own throwaway in-memory database
 * (test/setup/apiDatabase.setup.ts proves the server is the run's ephemeral
 * mongod via the run marker, refuses 27017 and any non-`_qa` database; this
 * file never reads MONGODB_URI and never opens a connection of its own).
 *
 *   1. creditLedgerIdempotencyIndex.ts          (QA-BL-051)  interviewcreditledgers
 *   2. userSubscriptionCurrentIndex.ts          (QA-BL-056/084) usersubscriptions
 *   3. paymentOrderIdempotencyScope.ts          (QA-BL-121)  paymentorders
 *   4. organizationInvitationPendingUniqueIndex (QA-BL-092)  organization_invitations
 *
 * "Legacy" means the index set the models declared at the last commit (HEAD)
 * before the migrations existed, recreated here by name and key exactly as
 * Mongoose would have built it. For every migration: dry run is a no-op (full
 * documents + index lists, and no write command reaches the driver), apply
 * performs the documented actions and leaves exactly what the model declares,
 * a re-run says "nothing to do", conflicting data aborts without partial
 * changes, a failure injected at EVERY write step is recovered by re-running
 * and protection is never weaker in between, and the interaction with
 * Mongoose autoIndex (application start-up) before and after the migration.
 * Then: ordering (all 24 permutations on one legacy database), final index
 * set equals the models' declarations, the read-only reconciliation report
 * writes nothing, and every partial filter is checked against the operators a
 * real MongoDB server accepts (mongodb-memory-server 7.0.21 cannot reveal
 * version floors below 7.0, so the operator audit is static).
 *
 * Phase 2D adds a fifth, data-only script and the five-script checks:
 *   5. candidateAnonymizationStateBackfill.ts   (QA-BL-128)  employer_candidates (reads privacy_action_audits)
 * dry run without any write, apply/timestamp precedence, idempotent re-run,
 * failure at every write recovered by re-running, the conditional write never
 * overwrites a concurrent change, compatibility with new and old (HEAD) code,
 * the rollback path and its 500-id report limit; then read/write isolation of
 * every script (the reason order cannot matter), the full 1 -> 5 sequence on
 * one legacy database with reconciliation, and out-of-order runs.
 */
import fs from 'fs';
import path from 'path';
import mongoose, { Types } from 'mongoose';
import {
  InterviewCreditLedger,
  CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME,
  LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME,
} from '../../../src/models/InterviewCreditLedger.model';
import { UserSubscription, CURRENT_SUBSCRIPTION_INDEX_NAME } from '../../../src/models/UserSubscription.model';
import { PaymentOrder, PERSONAL_IDEMPOTENCY_INDEX_NAME } from '../../../src/models/PaymentOrder.model';
import OrganizationInvitation, { PENDING_INVITATION_UNIQUE_INDEX } from '../../../src/models/OrganizationInvitation.model';
import { migrateCreditLedgerIdempotencyIndex } from '../../../src/migrations/creditLedgerIdempotencyIndex';
import {
  migrateUserSubscriptionCurrentIndex,
  LEGACY_USER_SUBSCRIPTION_INDEX_NAME,
  PAYMENT_ORDER_INDEX_NAME,
  USER_CREATED_INDEX_NAME,
} from '../../../src/migrations/userSubscriptionCurrentIndex';
import {
  migratePaymentOrderIdempotencyScope,
  LEGACY_PAYMENT_ORDER_KEY_INDEX_NAME,
} from '../../../src/migrations/paymentOrderIdempotencyScope';
import { migrateOrganizationInvitationPendingUniqueIndex } from '../../../src/migrations/organizationInvitationPendingUniqueIndex';
import { buildFinancialReconciliationReport } from '../../../src/migrations/financialReconciliationReport';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import { PrivacyActionAudit } from '../../../src/models/PrivacyActionAudit.model';
import { InterviewCreditBalance } from '../../../src/models/InterviewCreditBalance.model';
import { migrateCandidateAnonymizationState } from '../../../src/migrations/candidateAnonymizationStateBackfill';
import { isAnonymizedCandidate } from '../../../src/services/CandidateAnonymizationService';

jest.setTimeout(180000);

type Coll = typeof InterviewCreditLedger.collection;
type IndexSpec = [Record<string, 1 | -1>, Record<string, unknown>];
type Key = 'ledger' | 'subs' | 'orders' | 'invites';
type Report = { actions: string[] };

const db = () => {
  const d = mongoose.connection.db;
  if (!d) throw new Error('no database');
  return d;
};

// ---------------------------------------------------------------------------
// Legacy (HEAD) index sets — exactly what the pre-migration models declared.
// ---------------------------------------------------------------------------
const LEGACY: Record<Key, IndexSpec[]> = {
  ledger: [
    [{ userId: 1, createdAt: -1 }, {}],
    [{ userId: 1, type: 1 }, {}],
    [{ interviewId: 1 }, {}],
    [{ subscriptionId: 1 }, {}],
    [{ idempotencyKey: 1 }, { unique: true, sparse: true }], // idempotencyKey_1
  ],
  subs: [
    [{ userId: 1 }, {}], // userId_1
    [{ userId: 1, status: 1 }, {}],
    [{ planCode: 1 }, {}],
    [{ status: 1, currentPeriodEnd: 1 }, {}],
  ],
  orders: [
    [{ userId: 1, idempotencyKey: 1 }, { unique: true }], // userId_1_idempotencyKey_1
    [{ provider: 1, providerOrderId: 1 }, { unique: true, partialFilterExpression: { providerOrderId: { $exists: true } } }],
    [{ provider: 1, providerPaymentId: 1 }, { unique: true, partialFilterExpression: { providerPaymentId: { $exists: true } } }],
    [{ userId: 1, createdAt: -1 }, {}],
    [{ status: 1 }, {}],
    [{ organizationId: 1, idempotencyKey: 1 }, { unique: true, partialFilterExpression: { organizationId: { $exists: true } } }],
    [{ organizationId: 1, createdAt: -1 }, {}],
  ],
  invites: [
    [{ tokenHash: 1 }, { unique: true }],
    [{ organizationId: 1, email: 1, status: 1 }, {}],
    [{ organizationId: 1, status: 1, createdAt: -1 }, {}],
    [{ expiresAt: 1 }, {}],
  ],
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- heterogeneous model map; only collection/schema/index APIs are used
const MODELS: Record<Key, mongoose.Model<any>> = {
  ledger: InterviewCreditLedger,
  subs: UserSubscription,
  orders: PaymentOrder,
  invites: OrganizationInvitation,
};
const coll = (k: Key): Coll => MODELS[k].collection as Coll;

const RUN: Record<Key, (apply: boolean) => Promise<Report>> = {
  ledger: (apply) => migrateCreditLedgerIdempotencyIndex({ apply }),
  subs: (apply) => migrateUserSubscriptionCurrentIndex({ apply }),
  orders: (apply) => migratePaymentOrderIdempotencyScope({ apply }),
  invites: (apply) => migrateOrganizationInvitationPendingUniqueIndex({ apply, revokeDuplicates: true }),
};
/** Documented execution order (docs/qa/README.md, "Required controlled migrations" + "Phase 2C additions"). */
const DOCUMENTED_ORDER: Key[] = ['ledger', 'subs', 'orders', 'invites'];

// ---------------------------------------------------------------------------
// Fixed legacy-shaped data (raw documents, as the pre-migration code wrote them).
// ---------------------------------------------------------------------------
const id = () => new Types.ObjectId();
const U = { a: id(), b: id(), c: id(), d: id() };
const ORG = { one: id(), two: id() };
const PO = { one: id(), two: id() };
const T0 = new Date('2026-01-01T00:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60000);
const IDS = Array.from({ length: 40 }, id);

const seedRows = (): Record<Key, Record<string, unknown>[]> => ({
  ledger: [
    { _id: IDS[0], userId: U.a, amount: 5, type: 'PLAN_GRANT', idempotencyKey: 'grant-1', createdAt: at(1) },
    { _id: IDS[1], userId: U.a, amount: -1, type: 'CONSUME', createdAt: at(2) }, // no key
    { _id: IDS[2], userId: U.b, amount: 3, type: 'PACK_GRANT', idempotencyKey: 'grant-2', createdAt: at(3) },
    { _id: IDS[3], userId: U.b, amount: 2, type: 'ADMIN_ADJUSTMENT', idempotencyKey: null, createdAt: at(4) }, // null key: indexed by the legacy sparse index, excluded by the new $type filter
  ],
  subs: [
    { _id: IDS[4], userId: U.a, planCode: 'PRO', status: 'active', paymentOrderId: PO.one, createdAt: at(1) },
    { _id: IDS[5], userId: U.a, planCode: 'FREE', status: 'cancelled', createdAt: at(0) },
    { _id: IDS[6], userId: U.b, planCode: 'PRO', status: 'trial', paymentOrderId: PO.two, createdAt: at(2) },
    { _id: IDS[7], userId: U.c, planCode: 'PRO', status: 'expired', createdAt: at(3) },
    { _id: IDS[8], userId: U.c, planCode: 'PRO', status: 'expired', createdAt: at(4) },
    { _id: IDS[9], userId: U.d, planCode: 'PRO', status: 'past_due', createdAt: at(5) },
  ],
  orders: [
    { _id: IDS[10], userId: U.a, provider: 'razorpay', idempotencyKey: 'k1', status: 'paid', amountPaise: 100, createdAt: at(1) },
    { _id: IDS[11], userId: U.a, provider: 'razorpay', idempotencyKey: 'k2', status: 'created', amountPaise: 100, createdAt: at(2) },
    { _id: IDS[12], userId: U.b, provider: 'razorpay', idempotencyKey: 'k1', status: 'paid', amountPaise: 100, createdAt: at(3) },
    { _id: IDS[13], userId: U.a, provider: 'razorpay', idempotencyKey: 'k3', buyerType: 'user', status: 'paid', amountPaise: 100, createdAt: at(4) },
    { _id: IDS[14], userId: U.a, provider: 'razorpay', idempotencyKey: 'org-k1', buyerType: 'organization', organizationId: ORG.one, status: 'paid', amountPaise: 100, createdAt: at(5) },
  ],
  invites: [
    { _id: IDS[20], organizationId: ORG.one, email: 'x@qa.example.com', role: 'member', status: 'pending', tokenHash: 't20', invitedByUserId: U.a, expiresAt: at(9000), createdAt: at(1), updatedAt: at(1) },
    { _id: IDS[21], organizationId: ORG.one, email: 'y@qa.example.com', role: 'member', status: 'accepted', tokenHash: 't21', invitedByUserId: U.a, expiresAt: at(9000), createdAt: at(1), updatedAt: at(1) },
    { _id: IDS[22], organizationId: ORG.one, email: 'y@qa.example.com', role: 'member', status: 'pending', tokenHash: 't22', invitedByUserId: U.a, expiresAt: at(9000), createdAt: at(2), updatedAt: at(2) },
    { _id: IDS[23], organizationId: ORG.two, email: 'x@qa.example.com', role: 'member', status: 'pending', tokenHash: 't23', invitedByUserId: U.a, expiresAt: at(9000), createdAt: at(2), updatedAt: at(2) },
    { _id: IDS[24], organizationId: ORG.one, email: 'z@qa.example.com', role: 'member', status: 'revoked', tokenHash: 't24', invitedByUserId: U.a, expiresAt: at(9000), createdAt: at(1), updatedAt: at(1) },
    { _id: IDS[25], organizationId: ORG.one, email: 'z@qa.example.com', role: 'member', status: 'revoked', tokenHash: 't25', invitedByUserId: U.a, expiresAt: at(9000), createdAt: at(2), updatedAt: at(2) },
  ],
});

/** Duplicate pending invitations as the pre-QA-BL-092 race produced them (possible under the legacy indexes). */
const duplicateInvites = (): Record<string, unknown>[] => [
  // group A (org one, dup@): three pending rows — newest by updatedAt is IDS[32]
  { _id: IDS[30], organizationId: ORG.one, email: 'dup@qa.example.com', role: 'member', status: 'pending', tokenHash: 't30', invitedByUserId: U.a, expiresAt: at(9000), createdAt: at(1), updatedAt: at(1) },
  { _id: IDS[31], organizationId: ORG.one, email: 'dup@qa.example.com', role: 'member', status: 'pending', tokenHash: 't31', invitedByUserId: U.a, expiresAt: at(9000), createdAt: at(1), updatedAt: at(3) },
  { _id: IDS[32], organizationId: ORG.one, email: 'dup@qa.example.com', role: 'admin', status: 'pending', tokenHash: 't32', invitedByUserId: U.b, expiresAt: at(9000), createdAt: at(1), updatedAt: at(7) },
  // group B (org two, dup@): equal updatedAt — the larger _id wins the tie
  { _id: IDS[33], organizationId: ORG.two, email: 'dup@qa.example.com', role: 'member', status: 'pending', tokenHash: 't33', invitedByUserId: U.a, expiresAt: at(9000), createdAt: at(1), updatedAt: at(5) },
  { _id: IDS[34], organizationId: ORG.two, email: 'dup@qa.example.com', role: 'member', status: 'pending', tokenHash: 't34', invitedByUserId: U.a, expiresAt: at(9000), createdAt: at(1), updatedAt: at(5) },
  // an accepted row for the same org/email is not part of any group and must stay untouched
  { _id: IDS[35], organizationId: ORG.one, email: 'dup@qa.example.com', role: 'member', status: 'accepted', tokenHash: 't35', invitedByUserId: U.a, expiresAt: at(9000), createdAt: at(0), updatedAt: at(0) },
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const collExists = async (c: Coll) => (await db().listCollections({ name: c.collectionName }).toArray()).length > 0;

const idxView = (i: Record<string, unknown>) => ({
  name: i.name as string,
  key: i.key as Record<string, number>,
  unique: Boolean(i.unique),
  sparse: Boolean(i.sparse),
  partialFilterExpression: i.partialFilterExpression ?? null,
});
const indexesOf = async (c: Coll) =>
  (await collExists(c)) ? (await c.indexes()).map(idxView).sort((x, y) => x.name.localeCompare(y.name)) : [];
const indexNames = async (c: Coll) => (await indexesOf(c)).map((i) => i.name);

const docsOf = async (c: Coll) => c.find({}).sort({ _id: 1 }).toArray();

/** Full database snapshot: every collection's documents and raw index list. */
const dbSnapshot = async () => {
  // Wait for every registered model's start-up index build (Mongoose builds lazily in the background). Without this,
  // under a heavily loaded parallel run an unrelated model's autoIndex could finish between the "before" and "after"
  // snapshots and look like a write by the migration. Build errors are ignored only for the wait (some tests make a
  // legacy build fail on purpose); the comparison itself is unchanged.
  await Promise.all(Object.values(mongoose.connection.models).map((m) => m.init().catch(() => undefined)));
  const names = (await db().listCollections().toArray()).map((c) => c.name).filter((n) => !n.startsWith('system.')).sort();
  const out: Record<string, unknown> = {};
  for (const n of names) {
    /* eslint-disable no-await-in-loop */
    const c = db().collection(n);
    out[n] = { docs: await c.find({}).sort({ _id: 1 }).toArray(), indexes: (await c.indexes()).sort((x, y) => String(x.name).localeCompare(String(y.name))) };
    /* eslint-enable no-await-in-loop */
  }
  return out;
};

const resetLegacy = async (k: Key) => {
  const c = coll(k);
  if (await collExists(c)) await c.drop();
  await db().createCollection(c.collectionName);
  for (const [keys, opts] of LEGACY[k]) await c.createIndex(keys, opts); // eslint-disable-line no-await-in-loop
};
const seed = async (k: Key, extra: Record<string, unknown>[] = []) => {
  const rows = [...seedRows()[k], ...extra];
  if (rows.length) await coll(k).insertMany(rows);
};
const legacyWithData = async (k: Key, extra: Record<string, unknown>[] = []) => {
  await resetLegacy(k);
  await seed(k, extra);
};

/** Every write path a migration (or the reconciliation report) could take, spied at the driver level. */
const WRITE_METHODS = [
  'insertOne', 'insertMany', 'updateOne', 'updateMany', 'replaceOne', 'deleteOne', 'deleteMany', 'bulkWrite',
  'findOneAndUpdate', 'findOneAndReplace', 'findOneAndDelete', 'createIndex', 'createIndexes', 'dropIndex', 'dropIndexes', 'drop', 'rename',
] as const;
const spyDriverWrites = () => {
  const proto = mongoose.mongo.Collection.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  return WRITE_METHODS.filter((m) => typeof proto[m] === 'function').map((m) => jest.spyOn(proto, m as never));
};
const writeCalls = (spies: jest.SpyInstance[]) => spies.reduce((n, s) => n + s.mock.calls.length, 0);

/** Makes the k-th write operation (createIndex / dropIndex / updateMany) of a migration throw. */
const failAtWrite = (c: Coll, k: number) => {
  let n = 0;
  for (const m of ['createIndex', 'dropIndex', 'updateMany'] as const) {
    const original = (c[m] as (...a: unknown[]) => Promise<unknown>).bind(c);
    jest.spyOn(c, m).mockImplementation(((...args: unknown[]) => {
      n += 1;
      if (n === k) return Promise.reject(new Error(`simulated failure at write ${k}`));
      return original(...args);
    }) as never);
  }
};

/** Normalised final state for comparisons across runs (migration-generated revocation timestamps removed). */
const stateOf = async (k: Key) => ({
  indexes: await indexesOf(coll(k)),
  docs: (await docsOf(coll(k))).map((d) => {
    // Seeded rows never carry revokedAt; only the invitation migration sets it (with "now").
    if (!('revokedAt' in d)) return d;
    const rest: Record<string, unknown> = { ...d };
    delete rest.revokedAt;
    delete rest.updatedAt;
    return { ...rest, revokedByMigration: true };
  }),
});

/** Expected post-migration index views, derived from the model's own declarations. */
const declaredIndexes = (k: Key) =>
  MODELS[k].schema
    .indexes()
    .map(([keys, opts]: [Record<string, unknown>, Record<string, unknown>]) => idxView({
      key: keys,
      name: (opts.name as string) ?? Object.entries(keys).map(([f, d]) => `${f}_${d}`).join('_'),
      unique: opts.unique,
      sparse: opts.sparse,
      partialFilterExpression: opts.partialFilterExpression,
    }))
    .concat([idxView({ key: { _id: 1 }, name: '_id_' })])
    .sort((x: { name: string }, y: { name: string }) => x.name.localeCompare(y.name));

const hasUniqueOn = async (c: Coll, fields: string[]) =>
  (await indexesOf(c)).some((i) => i.unique && JSON.stringify(Object.keys(i.key)) === JSON.stringify(fields));

afterEach(() => {
  jest.restoreAllMocks();
});

// ===========================================================================
// 1. creditLedgerIdempotencyIndex (QA-BL-051)
// ===========================================================================
describe('Migration readiness — creditLedgerIdempotencyIndex (QA-BL-051)', () => {
  const c = () => coll('ledger');

  it('[TC-MIG-P2D-001] dry run on a legacy database issues no write and leaves every collection and index byte-identical', async () => {
    await legacyWithData('ledger');
    const before = await dbSnapshot();
    const spies = spyDriverWrites();
    const report = await migrateCreditLedgerIdempotencyIndex();
    expect(writeCalls(spies)).toBe(0);
    expect(report).toMatchObject({ apply: false, legacyIndexPresent: true, scopedIndexPresent: false, conflictingKeyGroups: 0 });
    expect(report.actions).toEqual([`create ${CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME}`, `drop ${LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME}`]);
    expect(await dbSnapshot()).toEqual(before);
  });

  it('[TC-MIG-P2D-002] apply leaves exactly the model-declared indexes, keeps every document, re-run is "nothing to do", and the new index scopes keys per user', async () => {
    await legacyWithData('ledger');
    const docs = await docsOf(c());
    const report = await migrateCreditLedgerIdempotencyIndex({ apply: true });
    expect(report.actions).toEqual([`create ${CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME}`, `drop ${LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME}`]);
    expect(await indexesOf(c())).toEqual(declaredIndexes('ledger'));
    expect(await docsOf(c())).toEqual(docs);
    expect((await migrateCreditLedgerIdempotencyIndex({ apply: true })).actions).toEqual(['nothing to do']);
    await c().insertOne({ userId: U.b, amount: 1, type: 'PACK_GRANT', idempotencyKey: 'grant-1' }); // other user, same key
    await c().insertOne({ userId: U.a, amount: 1, type: 'PACK_GRANT', idempotencyKey: null }); // second null key now allowed
    await expect(c().insertOne({ userId: U.a, amount: 1, type: 'PACK_GRANT', idempotencyKey: 'grant-1' })).rejects.toMatchObject({ code: 11000 });
  });

  it('[TC-MIG-P2D-003] duplicate (userId, key) rows (a database whose legacy index never built) abort apply with no index or document change', async () => {
    await resetLegacy('ledger');
    await c().dropIndex(LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME);
    await seed('ledger', [{ _id: IDS[36], userId: U.a, amount: 5, type: 'PLAN_GRANT', idempotencyKey: 'grant-1', createdAt: at(9) }]);
    const before = await dbSnapshot();
    const report = await migrateCreditLedgerIdempotencyIndex({ apply: true });
    expect(report.conflictingKeyGroups).toBe(1);
    expect(report.actions).toHaveLength(1);
    expect(report.actions[0]).toMatch(/^abort: 1 /);
    expect(await dbSnapshot()).toEqual(before);
  });

  it('[TC-MIG-P2D-004] a failure injected at every write step leaves a unique idempotency index in place at all times, and a re-run converges to the clean-run state', async () => {
    await legacyWithData('ledger');
    await migrateCreditLedgerIdempotencyIndex({ apply: true });
    const reference = await stateOf('ledger');
    for (const step of [1, 2]) {
      /* eslint-disable no-await-in-loop */
      await legacyWithData('ledger');
      failAtWrite(c(), step);
      await expect(migrateCreditLedgerIdempotencyIndex({ apply: true })).rejects.toThrow(`simulated failure at write ${step}`);
      const names = await indexNames(c());
      expect(names.includes(LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME) || names.includes(CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME)).toBe(true);
      // still protected: the same user cannot reuse a key in between
      await expect(c().insertOne({ userId: U.a, amount: 1, type: 'X', idempotencyKey: 'grant-1' })).rejects.toMatchObject({ code: 11000 });
      jest.restoreAllMocks();
      expect((await migrateCreditLedgerIdempotencyIndex({ apply: true })).actions[0]).not.toMatch(/^abort/);
      expect(await stateOf('ledger')).toEqual(reference);
      /* eslint-enable no-await-in-loop */
    }
  });

  it('[TC-MIG-P2D-005] application start-up (autoIndex) before the migration builds the scoped index next to the legacy one (stricter, never weaker); the migration then only drops the legacy index', async () => {
    await legacyWithData('ledger');
    await InterviewCreditLedger.ensureIndexes();
    const names = await indexNames(c());
    expect(names).toEqual(expect.arrayContaining([LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME, CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME]));
    // stricter: the legacy global index still refuses another user's reuse of a key
    await expect(c().insertOne({ userId: U.b, amount: 1, type: 'X', idempotencyKey: 'grant-1' })).rejects.toMatchObject({ code: 11000 });
    const report = await migrateCreditLedgerIdempotencyIndex({ apply: true });
    expect(report).toMatchObject({ legacyIndexPresent: true, scopedIndexPresent: true });
    expect(report.actions).toEqual([`drop ${LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME}`]);
    expect(await indexesOf(c())).toEqual(declaredIndexes('ledger'));
  });

  it('[TC-MIG-P2D-006] start-up after the migration never recreates the legacy index; old code (legacy autoIndex) after cross-user key reuse fails its legacy build and keeps the scoped index', async () => {
    await legacyWithData('ledger');
    await migrateCreditLedgerIdempotencyIndex({ apply: true });
    await InterviewCreditLedger.ensureIndexes();
    expect(await InterviewCreditLedger.diffIndexes()).toEqual({ toDrop: [], toCreate: [] });
    expect(await indexNames(c())).not.toContain(LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME);
    await c().insertOne({ userId: U.b, amount: 1, type: 'X', idempotencyKey: 'grant-1' });
    // what the HEAD model's autoIndex would attempt after a rollback of the code:
    await expect(c().createIndex({ idempotencyKey: 1 }, { unique: true, sparse: true })).rejects.toMatchObject({ code: 11000 });
    expect(await indexNames(c())).toContain(CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME);
  });
});

// ===========================================================================
// 2. userSubscriptionCurrentIndex (QA-BL-056 / QA-BL-084)
// ===========================================================================
describe('Migration readiness — userSubscriptionCurrentIndex (QA-BL-056, QA-BL-084)', () => {
  const c = () => coll('subs');
  const ALL_ACTIONS = [
    `create ${USER_CREATED_INDEX_NAME}`,
    `drop ${LEGACY_USER_SUBSCRIPTION_INDEX_NAME}`,
    `create ${CURRENT_SUBSCRIPTION_INDEX_NAME}`,
    `create ${PAYMENT_ORDER_INDEX_NAME}`,
  ];

  it('[TC-MIG-P2D-011] dry run on a legacy database issues no write and leaves every collection and index byte-identical', async () => {
    await legacyWithData('subs');
    const before = await dbSnapshot();
    const spies = spyDriverWrites();
    const report = await migrateUserSubscriptionCurrentIndex();
    expect(writeCalls(spies)).toBe(0);
    expect(report).toMatchObject({ apply: false, legacyIndexPresent: true, currentIndexPresent: false, paymentOrderIndexPresent: false, usersWithMultipleCurrentSubscriptions: 0, duplicatePaymentOrderGroups: 0 });
    expect(report.actions).toEqual(ALL_ACTIONS);
    expect(await dbSnapshot()).toEqual(before);
  });

  it('[TC-MIG-P2D-012] apply leaves exactly the model-declared indexes, keeps every document, re-run is "nothing to do", and the database refuses a second current subscription', async () => {
    await legacyWithData('subs');
    const docs = await docsOf(c());
    expect((await migrateUserSubscriptionCurrentIndex({ apply: true })).actions).toEqual(ALL_ACTIONS);
    expect(await indexesOf(c())).toEqual(declaredIndexes('subs'));
    expect(await docsOf(c())).toEqual(docs);
    expect((await migrateUserSubscriptionCurrentIndex({ apply: true })).actions).toEqual(['nothing to do']);
    await expect(c().insertOne({ userId: U.a, planCode: 'PRO', status: 'trial' })).rejects.toMatchObject({ code: 11000 });
    await expect(c().insertOne({ userId: U.c, planCode: 'PRO', status: 'cancelled', paymentOrderId: PO.one })).rejects.toMatchObject({ code: 11000 });
    await c().insertOne({ userId: U.a, planCode: 'PRO', status: 'expired' }); // history is unrestricted
  });

  it('[TC-MIG-P2D-013] two current subscriptions for one user, or one payment order on two subscriptions, abort apply with no index or document change', async () => {
    for (const extra of [
      [{ _id: IDS[37], userId: U.a, planCode: 'PRO', status: 'past_due', createdAt: at(9) }],
      [{ _id: IDS[38], userId: U.c, planCode: 'PRO', status: 'cancelled', paymentOrderId: PO.one, createdAt: at(9) }],
    ]) {
      /* eslint-disable no-await-in-loop */
      await legacyWithData('subs', extra);
      const before = await dbSnapshot();
      const report = await migrateUserSubscriptionCurrentIndex({ apply: true });
      expect(report.actions).toHaveLength(1);
      expect(report.actions[0]).toMatch(/^abort:/);
      expect(report.usersWithMultipleCurrentSubscriptions + report.duplicatePaymentOrderGroups).toBe(1);
      expect(await dbSnapshot()).toEqual(before);
      /* eslint-enable no-await-in-loop */
    }
  });

  it('[TC-MIG-P2D-014] a failure injected at every write step is recovered by re-running; a per-user lookup index exists at every point and the re-run converges to the clean-run state', async () => {
    await legacyWithData('subs');
    await migrateUserSubscriptionCurrentIndex({ apply: true });
    const reference = await stateOf('subs');
    for (const step of [1, 2, 3, 4]) {
      /* eslint-disable no-await-in-loop */
      await legacyWithData('subs');
      failAtWrite(c(), step);
      await expect(migrateUserSubscriptionCurrentIndex({ apply: true })).rejects.toThrow(`simulated failure at write ${step}`);
      const names = await indexNames(c());
      expect(names.includes(LEGACY_USER_SUBSCRIPTION_INDEX_NAME) || names.includes(USER_CREATED_INDEX_NAME)).toBe(true);
      jest.restoreAllMocks();
      expect((await migrateUserSubscriptionCurrentIndex({ apply: true })).actions[0]).not.toMatch(/^abort/);
      expect(await stateOf('subs')).toEqual(reference);
      /* eslint-enable no-await-in-loop */
    }
  });

  it('[TC-MIG-P2D-015] start-up (autoIndex) before the migration: with clean data it builds the new indexes beside legacy userId_1; with a duplicate current subscription the unique build fails SILENTLY (no app listener, no crash) and the rest still build', async () => {
    // clean data
    await legacyWithData('subs');
    await UserSubscription.ensureIndexes();
    const names = await indexNames(c());
    expect(names).toEqual(expect.arrayContaining([LEGACY_USER_SUBSCRIPTION_INDEX_NAME, CURRENT_SUBSCRIPTION_INDEX_NAME, PAYMENT_ORDER_INDEX_NAME, USER_CREATED_INDEX_NAME]));
    const report = await migrateUserSubscriptionCurrentIndex({ apply: true });
    expect(report.actions).toEqual([`drop ${LEGACY_USER_SUBSCRIPTION_INDEX_NAME}`]);
    expect(await indexesOf(c())).toEqual(declaredIndexes('subs'));

    // conflicting data
    await legacyWithData('subs', [{ _id: IDS[37], userId: U.a, planCode: 'PRO', status: 'past_due', createdAt: at(9) }]);
    // the application registers no 'index'/'error' listener on the model, and Mongoose marks the automatic init as caught
    expect(UserSubscription.listenerCount('index')).toBe(0);
    expect(UserSubscription.listenerCount('error')).toBe(0);
    expect((UserSubscription as unknown as { $caught?: boolean }).$caught).toBe(true);
    const events: unknown[] = [];
    UserSubscription.on('index', (e: unknown) => events.push(e));
    try {
      await expect(UserSubscription.ensureIndexes()).rejects.toMatchObject({ code: 11000 });
    } finally {
      UserSubscription.removeAllListeners('index');
    }
    expect(events).toEqual([expect.objectContaining({ code: 11000 })]);
    const after = await indexNames(c());
    expect(after).not.toContain(CURRENT_SUBSCRIPTION_INDEX_NAME);
    expect(after).toEqual(expect.arrayContaining([LEGACY_USER_SUBSCRIPTION_INDEX_NAME, PAYMENT_ORDER_INDEX_NAME, USER_CREATED_INDEX_NAME]));
    // the migration reports the conflict and changes nothing
    expect((await migrateUserSubscriptionCurrentIndex({ apply: true })).actions[0]).toMatch(/^abort:/);
    expect(await indexNames(c())).toEqual(after);
  });

  it('[TC-MIG-P2D-016] start-up after the migration is a no-op; old code (legacy autoIndex) after the migration only re-adds the harmless non-unique userId_1 and keeps the unique indexes', async () => {
    await legacyWithData('subs');
    await migrateUserSubscriptionCurrentIndex({ apply: true });
    await UserSubscription.ensureIndexes();
    expect(await UserSubscription.diffIndexes()).toEqual({ toDrop: [], toCreate: [] });
    for (const [keys, opts] of LEGACY.subs) await c().createIndex(keys, opts); // eslint-disable-line no-await-in-loop
    const names = await indexNames(c());
    expect(names).toEqual(expect.arrayContaining([LEGACY_USER_SUBSCRIPTION_INDEX_NAME, CURRENT_SUBSCRIPTION_INDEX_NAME, PAYMENT_ORDER_INDEX_NAME]));
    // re-running the migration after such a rollback/roll-forward drops userId_1 again
    expect((await migrateUserSubscriptionCurrentIndex({ apply: true })).actions).toEqual([`drop ${LEGACY_USER_SUBSCRIPTION_INDEX_NAME}`]);
  });
});

// ===========================================================================
// 3. paymentOrderIdempotencyScope (QA-BL-121)
// ===========================================================================
describe('Migration readiness — paymentOrderIdempotencyScope (QA-BL-121)', () => {
  const c = () => coll('orders');
  const ALL_ACTIONS = ["backfill buyerType 'user' on 3 legacy order(s)", `create ${PERSONAL_IDEMPOTENCY_INDEX_NAME}`, `drop ${LEGACY_PAYMENT_ORDER_KEY_INDEX_NAME}`];
  /** Indexes this migration owns; the remaining Phase 2C model indexes are created by autoIndex, not by the script. */
  const AUTOINDEX_ONLY = ['provider_1_previousProviderOrderIds_1', 'fulfillmentStatus_1_fulfillmentClaimedAt_1'];

  it('[TC-MIG-P2D-021] dry run on a legacy database issues no write and leaves every collection and index byte-identical', async () => {
    await legacyWithData('orders');
    const before = await dbSnapshot();
    const spies = spyDriverWrites();
    const report = await migratePaymentOrderIdempotencyScope();
    expect(writeCalls(spies)).toBe(0);
    expect(report).toMatchObject({ apply: false, legacyIndexPresent: true, scopedIndexPresent: false, ordersMissingBuyerType: 3, unclassifiableOrders: 0, duplicatePersonalKeyGroups: 0 });
    expect(report.actions).toEqual(ALL_ACTIONS);
    expect(await dbSnapshot()).toEqual(before);
  });

  it('[TC-MIG-P2D-022] apply backfills only the unclassified personal orders, leaves the model-declared key indexes (others come from autoIndex), and re-run is "nothing to do"', async () => {
    await legacyWithData('orders');
    const docs = await docsOf(c());
    expect((await migratePaymentOrderIdempotencyScope({ apply: true })).actions).toEqual(ALL_ACTIONS);
    const after = await docsOf(c());
    expect(after.map((d) => d.buyerType)).toEqual(['user', 'user', 'user', 'user', 'organization']);
    const withoutBuyerType = (d: Record<string, unknown>) => Object.fromEntries(Object.entries(d).filter(([field]) => field !== 'buyerType'));
    expect(after.map(withoutBuyerType)).toEqual(docs.map(withoutBuyerType)); // nothing else changed
    expect(await indexesOf(c())).toEqual(declaredIndexes('orders').filter((i) => !AUTOINDEX_ONLY.includes(i.name)));
    expect((await migratePaymentOrderIdempotencyScope({ apply: true })).actions).toEqual(['nothing to do']);
    await c().insertOne({ userId: U.a, provider: 'razorpay', idempotencyKey: 'k1', buyerType: 'organization', organizationId: ORG.two, status: 'created' });
    await expect(c().insertOne({ userId: U.a, provider: 'razorpay', idempotencyKey: 'k1', buyerType: 'user', status: 'created' })).rejects.toMatchObject({ code: 11000 });
  });

  it('[TC-MIG-P2D-023] an unclassifiable order or two personal orders sharing a key abort apply with no backfill, index or document change', async () => {
    const unclassifiable = { _id: IDS[37], userId: U.c, provider: 'razorpay', idempotencyKey: 'z', organizationId: ORG.one, status: 'paid' };
    await legacyWithData('orders', [unclassifiable]);
    let before = await dbSnapshot();
    let report = await migratePaymentOrderIdempotencyScope({ apply: true });
    expect(report).toMatchObject({ unclassifiableOrders: 1, ordersMissingBuyerType: 3 });
    expect(report.actions).toHaveLength(1);
    expect(report.actions[0]).toMatch(/^abort:/);
    expect(await dbSnapshot()).toEqual(before);

    // personal duplicates are impossible under the legacy index; simulate a database where it never built
    await resetLegacy('orders');
    await c().dropIndex(LEGACY_PAYMENT_ORDER_KEY_INDEX_NAME);
    await seed('orders', [{ _id: IDS[38], userId: U.a, provider: 'razorpay', idempotencyKey: 'k1', status: 'failed' }]);
    before = await dbSnapshot();
    report = await migratePaymentOrderIdempotencyScope({ apply: true });
    expect(report.duplicatePersonalKeyGroups).toBe(1);
    expect(report.actions[0]).toMatch(/^abort:/);
    expect(await dbSnapshot()).toEqual(before);
  });

  it('[TC-MIG-P2D-024] a failure injected at every write step (backfill, create, drop) keeps a unique personal-key index at all times, and a re-run converges to the clean-run state', async () => {
    await legacyWithData('orders');
    await migratePaymentOrderIdempotencyScope({ apply: true });
    const reference = await stateOf('orders');
    for (const step of [1, 2, 3]) {
      /* eslint-disable no-await-in-loop */
      await legacyWithData('orders');
      failAtWrite(c(), step);
      await expect(migratePaymentOrderIdempotencyScope({ apply: true })).rejects.toThrow(`simulated failure at write ${step}`);
      expect(await hasUniqueOn(c(), ['userId', 'idempotencyKey'])).toBe(true);
      await expect(c().insertOne({ userId: U.a, provider: 'razorpay', idempotencyKey: 'k1', buyerType: 'user', status: 'created' })).rejects.toMatchObject({ code: 11000 });
      jest.restoreAllMocks();
      expect((await migratePaymentOrderIdempotencyScope({ apply: true })).actions[0]).not.toMatch(/^abort/);
      expect(await stateOf('orders')).toEqual(reference);
      /* eslint-enable no-await-in-loop */
    }
  });

  it('[TC-MIG-P2D-025] start-up (autoIndex) before the migration builds the scoped partial index beside the legacy index with the same key (MongoDB 7.0 accepts it); legacy orders without buyerType are not covered until the backfill, the legacy index still protects them', async () => {
    await legacyWithData('orders');
    await PaymentOrder.ensureIndexes();
    const names = await indexNames(c());
    expect(names).toEqual(expect.arrayContaining([LEGACY_PAYMENT_ORDER_KEY_INDEX_NAME, PERSONAL_IDEMPOTENCY_INDEX_NAME, ...AUTOINDEX_ONLY]));
    // stricter in between: the same person cannot yet reuse a personal key for an organization order
    await expect(c().insertOne({ userId: U.a, provider: 'razorpay', idempotencyKey: 'k1', buyerType: 'organization', organizationId: ORG.two, status: 'created' })).rejects.toMatchObject({ code: 11000 });
    const report = await migratePaymentOrderIdempotencyScope({ apply: true });
    expect(report.actions).toEqual(["backfill buyerType 'user' on 3 legacy order(s)", `drop ${LEGACY_PAYMENT_ORDER_KEY_INDEX_NAME}`]);
    await PaymentOrder.ensureIndexes();
    expect(await indexesOf(c())).toEqual(declaredIndexes('orders'));
  });

  it('[TC-MIG-P2D-026] start-up after the migration is a no-op; old code (legacy autoIndex) after a person reused a key across personal and organization orders fails its legacy build and keeps the scoped indexes', async () => {
    await legacyWithData('orders');
    await migratePaymentOrderIdempotencyScope({ apply: true });
    await PaymentOrder.ensureIndexes();
    expect(await PaymentOrder.diffIndexes()).toEqual({ toDrop: [], toCreate: [] });
    await c().insertOne({ userId: U.a, provider: 'razorpay', idempotencyKey: 'k1', buyerType: 'organization', organizationId: ORG.two, status: 'created' });
    await expect(c().createIndex({ userId: 1, idempotencyKey: 1 }, { unique: true })).rejects.toMatchObject({ code: 11000 });
    expect(await indexNames(c())).toEqual(expect.arrayContaining([PERSONAL_IDEMPOTENCY_INDEX_NAME, 'organizationId_1_idempotencyKey_1']));
  });
});

// ===========================================================================
// 4. organizationInvitationPendingUniqueIndex (QA-BL-092)
// ===========================================================================
describe('Migration readiness — organizationInvitationPendingUniqueIndex (QA-BL-092)', () => {
  const c = () => coll('invites');
  const run = (o: { apply?: boolean; revokeDuplicates?: boolean } = {}) => migrateOrganizationInvitationPendingUniqueIndex(o);

  it('[TC-MIG-P2D-031] dry run (with and without --revoke-duplicates) issues no write and leaves every collection and index byte-identical', async () => {
    await legacyWithData('invites', duplicateInvites());
    const before = await dbSnapshot();
    const spies = spyDriverWrites();
    const plain = await run();
    const withRevoke = await run({ revokeDuplicates: true });
    expect(writeCalls(spies)).toBe(0);
    expect(plain).toMatchObject({ apply: false, indexPresent: false, duplicateGroups: 2, duplicateRows: 3 });
    expect(plain.actions[0]).toMatch(/^abort: 2 /);
    expect(withRevoke.actions).toEqual(['revoke 3 older duplicate pending invitation(s)', `create ${PENDING_INVITATION_UNIQUE_INDEX}`]);
    expect(await dbSnapshot()).toEqual(before);
  });

  it('[TC-MIG-P2D-032] apply on clean legacy data only creates the index, leaves the model-declared index set, and re-run is "nothing to do"', async () => {
    await legacyWithData('invites');
    const docs = await docsOf(c());
    expect((await run({ apply: true })).actions).toEqual([`create ${PENDING_INVITATION_UNIQUE_INDEX}`]);
    expect(await indexesOf(c())).toEqual(declaredIndexes('invites'));
    expect(await docsOf(c())).toEqual(docs);
    expect((await run({ apply: true })).actions).toEqual(['nothing to do']);
    await expect(c().insertOne({ organizationId: ORG.one, email: 'x@qa.example.com', status: 'pending', tokenHash: 'n1' })).rejects.toMatchObject({ code: 11000 });
    await c().insertOne({ organizationId: ORG.one, email: 'x@qa.example.com', status: 'revoked', tokenHash: 'n2' });
  });

  it('[TC-MIG-P2D-033] duplicate pending groups abort apply without --revoke-duplicates (nothing changed); with it the newest row per group survives, older rows become revoked (none deleted, other rows untouched) and the index builds', async () => {
    await legacyWithData('invites', duplicateInvites());
    const before = await dbSnapshot();
    const aborted = await run({ apply: true });
    expect(aborted.actions).toHaveLength(1);
    expect(aborted.actions[0]).toMatch(/^abort:/);
    expect(await dbSnapshot()).toEqual(before);

    const docsBefore = await docsOf(c());
    const started = new Date();
    const report = await run({ apply: true, revokeDuplicates: true });
    expect(report.actions).toEqual(['revoke 3 older duplicate pending invitation(s)', `create ${PENDING_INVITATION_UNIQUE_INDEX}`]);
    const docsAfter = await docsOf(c());
    expect(docsAfter).toHaveLength(docsBefore.length); // no deletion
    const byId = new Map(docsAfter.map((d) => [String(d._id), d]));
    for (const kept of [IDS[32], IDS[34]]) expect(byId.get(String(kept))?.status).toBe('pending'); // newest by updatedAt; _id breaks the tie
    for (const revoked of [IDS[30], IDS[31], IDS[33]]) {
      const d = byId.get(String(revoked))!;
      expect(d.status).toBe('revoked');
      expect((d.revokedAt as Date).getTime()).toBeGreaterThanOrEqual(started.getTime() - 1000);
      expect((d.updatedAt as Date).getTime()).toBeGreaterThanOrEqual(started.getTime() - 1000);
      expect(d.tokenHash).toBe(docsBefore.find((x) => String(x._id) === String(revoked))!.tokenHash); // audit trail kept
    }
    const untouched = new Set([IDS[30], IDS[31], IDS[33]].map(String));
    expect(docsAfter.filter((d) => !untouched.has(String(d._id)))).toEqual(docsBefore.filter((d) => !untouched.has(String(d._id))));
    expect(await indexNames(c())).toContain(PENDING_INVITATION_UNIQUE_INDEX);
    expect((await run({ apply: true, revokeDuplicates: true })).actions).toEqual(['nothing to do']);
  });

  it('[TC-MIG-P2D-034] a failure injected at the revoke or the index build is recovered by re-running; no row is ever deleted and the re-run converges to the clean-run state', async () => {
    await legacyWithData('invites', duplicateInvites());
    await run({ apply: true, revokeDuplicates: true });
    const reference = await stateOf('invites');
    const total = (await docsOf(c())).length;
    for (const step of [1, 2]) {
      /* eslint-disable no-await-in-loop */
      await legacyWithData('invites', duplicateInvites());
      failAtWrite(c(), step);
      await expect(run({ apply: true, revokeDuplicates: true })).rejects.toThrow(`simulated failure at write ${step}`);
      expect(await c().countDocuments()).toBe(total);
      jest.restoreAllMocks();
      // after a failed build the duplicates are already revoked, so even a plain --apply now completes
      expect((await run({ apply: true, revokeDuplicates: step === 1 })).actions[0]).not.toMatch(/^abort/);
      expect(await stateOf('invites')).toEqual(reference);
      /* eslint-enable no-await-in-loop */
    }
  });

  it('[TC-MIG-P2D-035] start-up (autoIndex) before the migration: clean data builds the index (the migration then has nothing to do); duplicate pending rows make the build fail silently and the index stays absent until the migration runs', async () => {
    await legacyWithData('invites');
    await OrganizationInvitation.ensureIndexes();
    expect(await indexNames(c())).toContain(PENDING_INVITATION_UNIQUE_INDEX);
    expect((await run({ apply: true })).actions).toEqual(['nothing to do']);

    await legacyWithData('invites', duplicateInvites());
    expect(OrganizationInvitation.listenerCount('error')).toBe(0);
    expect((OrganizationInvitation as unknown as { $caught?: boolean }).$caught).toBe(true);
    await expect(OrganizationInvitation.ensureIndexes()).rejects.toMatchObject({ code: 11000 });
    expect(await indexNames(c())).not.toContain(PENDING_INVITATION_UNIQUE_INDEX);
    await run({ apply: true, revokeDuplicates: true });
    await OrganizationInvitation.ensureIndexes();
    expect(await OrganizationInvitation.diffIndexes()).toEqual({ toDrop: [], toCreate: [] });
  });

  it('[TC-MIG-P2D-036] old code after the migration keeps the pending unique index (its schema never drops it); old autoIndex re-creates nothing conflicting', async () => {
    await legacyWithData('invites');
    await run({ apply: true });
    for (const [keys, opts] of LEGACY.invites) await c().createIndex(keys, opts); // eslint-disable-line no-await-in-loop
    expect(await indexesOf(c())).toEqual(declaredIndexes('invites'));
  });
});

// ===========================================================================
// Ordering, final index set, reconciliation report, partial-filter audit
// ===========================================================================
describe('Migration readiness — ordering and whole-database checks', () => {
  const ALL: Key[] = ['ledger', 'subs', 'orders', 'invites'];
  const legacyDatabase = async () => {
    for (const k of ALL) await legacyWithData(k, k === 'invites' ? duplicateInvites() : []); // eslint-disable-line no-await-in-loop
  };
  const runInOrder = async (order: Key[]) => {
    for (const k of order) {
      /* eslint-disable no-await-in-loop */
      const report = await RUN[k](true);
      expect(report.actions.join('|')).not.toMatch(/abort/);
      /* eslint-enable no-await-in-loop */
    }
  };
  const wholeState = async () => Object.fromEntries(await Promise.all(ALL.map(async (k) => [k, await stateOf(k)])));
  const permutations = (xs: Key[]): Key[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])));

  it('[TC-MIG-P2D-041] all four migrations in the documented order on one legacy database, followed by application start-up, leave exactly the index set the current models declare', async () => {
    await legacyDatabase();
    await runInOrder(DOCUMENTED_ORDER);
    // what is still missing before start-up is only the autoIndex-owned Phase 2C payment order indexes
    const missing: Record<string, string[]> = {};
    for (const k of ALL) {
      /* eslint-disable no-await-in-loop */
      const diff = await MODELS[k].diffIndexes();
      expect(diff.toDrop).toEqual([]);
      missing[k] = diff.toCreate.map((spec: unknown) => JSON.stringify(spec));
      /* eslint-enable no-await-in-loop */
    }
    expect(missing.ledger).toEqual([]);
    expect(missing.subs).toEqual([]);
    expect(missing.invites).toEqual([]);
    expect(missing.orders).toHaveLength(2);
    expect(missing.orders.join(' ')).toMatch(/previousProviderOrderIds/);
    expect(missing.orders.join(' ')).toMatch(/fulfillmentStatus/);
    for (const k of ALL) await MODELS[k].ensureIndexes(); // eslint-disable-line no-await-in-loop
    for (const k of ALL) {
      /* eslint-disable no-await-in-loop */
      expect(await MODELS[k].diffIndexes()).toEqual({ toDrop: [], toCreate: [] });
      expect(await indexesOf(coll(k))).toEqual(declaredIndexes(k));
      /* eslint-enable no-await-in-loop */
    }
  });

  it('[TC-MIG-P2D-042] order does not matter: every one of the 24 permutations yields the same documents and indexes as the documented order, and a second pass in any order has nothing to do', async () => {
    await legacyDatabase();
    await runInOrder(DOCUMENTED_ORDER);
    const reference = await wholeState();
    const orders = permutations(ALL);
    expect(orders).toHaveLength(24);
    for (const order of orders) {
      /* eslint-disable no-await-in-loop */
      await legacyDatabase();
      await runInOrder(order);
      expect(await wholeState()).toEqual(reference);
      for (const k of [...order].reverse()) expect((await RUN[k](true)).actions).toEqual(['nothing to do']);
      /* eslint-enable no-await-in-loop */
    }
  }, 600000); // 24 full legacy rebuilds: generous for a loaded full parallel run

  it('[TC-MIG-P2D-043] the financial reconciliation report on the migrated database issues no write command and changes no document, index or collection', async () => {
    await legacyDatabase();
    await runInOrder(DOCUMENTED_ORDER);
    for (const k of ALL) await MODELS[k].ensureIndexes(); // eslint-disable-line no-await-in-loop
    const before = await dbSnapshot();
    const spies = spyDriverWrites();
    const report = await buildFinancialReconciliationReport({ now: new Date('2027-01-01T00:00:00Z') });
    expect(writeCalls(spies)).toBe(0);
    expect(typeof report.attentionRequired).toBe('boolean');
    expect(await dbSnapshot()).toEqual(before);
  });

  it('[TC-MIG-P2D-044] every partial filter declared by any model or built by a migration uses only operators a MongoDB server accepts in partialFilterExpression; $in/$or (6.0+) are confined to the known indexes', async () => {
    // Accepted in partialFilterExpression: equality/$eq, $exists: true, $gt/$gte/$lt/$lte, $type, top-level $and,
    // and — only from MongoDB 6.0 — $or and $in. $ne, $nin, $not, $exists: false, $regex, $elemMatch etc. are rejected.
    const BASE = new Set(['$eq', '$exists', '$gt', '$gte', '$lt', '$lte', '$type', '$and']);
    const V6 = new Set(['$in', '$or']);
    const operators = (filter: Record<string, unknown>, out: string[] = []): string[] => {
      for (const [field, cond] of Object.entries(filter)) {
        if (field.startsWith('$')) {
          out.push(field);
          for (const sub of cond as Record<string, unknown>[]) operators(sub, out);
        } else if (cond && typeof cond === 'object' && !(cond instanceof Date) && !Array.isArray(cond) && !(cond instanceof Types.ObjectId)) {
          for (const [op, v] of Object.entries(cond as Record<string, unknown>)) {
            out.push(op === '$exists' && v !== true ? '$exists:false' : op);
          }
        } else {
          out.push('$eq');
        }
      }
      return out;
    };

    // Register EVERY model in src/models, not only those this file imports.
    const modelsDir = path.resolve(__dirname, '../../../src/models');
    for (const file of fs.readdirSync(modelsDir).filter((f) => f.endsWith('.model.ts'))) {
      require(path.join(modelsDir, file)); // eslint-disable-line @typescript-eslint/no-var-requires, global-require
    }
    expect(mongoose.modelNames().length).toBeGreaterThan(50);
    const filters: { source: string; filter: Record<string, unknown> }[] = [];
    for (const name of mongoose.modelNames()) {
      for (const [keys, opts] of mongoose.model(name).schema.indexes() as [Record<string, unknown>, { partialFilterExpression?: Record<string, unknown> }][]) {
        if (opts.partialFilterExpression) filters.push({ source: `${name} ${JSON.stringify(keys)}`, filter: opts.partialFilterExpression });
      }
    }
    // the filters the migration scripts pass to createIndex
    for (const k of ALL) {
      /* eslint-disable no-await-in-loop */
      await legacyWithData(k);
      const spy = jest.spyOn(coll(k), 'createIndex');
      await RUN[k](true);
      for (const call of spy.mock.calls) {
        const opts = call[1] as { name?: string; partialFilterExpression?: Record<string, unknown> } | undefined;
        if (opts?.partialFilterExpression) filters.push({ source: `migration ${k} ${opts.name}`, filter: opts.partialFilterExpression });
      }
      jest.restoreAllMocks();
      /* eslint-enable no-await-in-loop */
    }

    const rejected = filters.filter((f) => operators(f.filter).some((op) => !BASE.has(op) && !V6.has(op)));
    expect(rejected).toEqual([]);
    const needs6 = [...new Set(filters.filter((f) => operators(f.filter).some((op) => V6.has(op))).map((f) => f.source.replace(/^migration subs .*/, 'migration subs')))].sort();
    expect(needs6).toEqual([
      'OrganizationSubscription {"organizationId":1}',
      'PaymentOrder {"fulfillmentStatus":1,"fulfillmentClaimedAt":1}',
      'PrivacyExportRequest {"userId":1}',
      'UserSubscription {"userId":1}',
      'migration subs',
    ].sort());
  });
});

// ===========================================================================
// 5. candidateAnonymizationStateBackfill (QA-BL-128) — data-only, no index
// ===========================================================================
const candColl = () => EmployerCandidate.collection as unknown as Coll;
const auditColl = () => PrivacyActionAudit.collection as unknown as Coll;
const MEMBER = id();
const C = Array.from({ length: 10 }, id);
const placeholder = (cid: Types.ObjectId, domain = 'deleted.inv') => `deleted.${cid}@${domain}`;
const legacyCandidate = (cid: Types.ObjectId, overrides: Record<string, unknown> = {}) => ({
  _id: cid,
  organizationId: ORG.one,
  firstName: 'Deleted',
  lastName: 'Candidate',
  email: placeholder(cid),
  headline: 'kept by the legacy anonymization',
  source: 'manual',
  status: 'active',
  createdByMembershipId: MEMBER,
  createdAt: at(0),
  updatedAt: at(10),
  ...overrides,
});

/**
 * Pre-Phase-2D candidate rows. Expected outcome per row:
 *   C0 .inv, full evidence                        -> backfill, anonymizedAt = updatedAt at(10)
 *   C1 .invalid, two completed audits             -> backfill, anonymizedAt = earliest-requested completed audit at(20)
 *   C2 full evidence, only a FAILED audit         -> backfill, anonymizedAt = updatedAt at(12) (audit corroborates only)
 *   C3 full evidence, PARTIAL audit               -> backfill, anonymizedAt = audit at(25)
 *   C4 full evidence, no updatedAt (optional)     -> backfill, anonymizedAt = now
 *   C5 own placeholder but tags present           -> ambiguous, untouched
 *   C6 own placeholder but a real name            -> ambiguous, untouched
 *   C7 already anonymizedAt (and a phone)         -> not scanned, untouched
 *   C8 real candidate, real email                 -> not scanned, untouched
 *   C9 upper-case legacy placeholder, full evid.  -> backfill, anonymizedAt = updatedAt at(13)
 */
const candidateRows = (withNowRow: boolean) => [
  legacyCandidate(C[0]),
  legacyCandidate(C[1], { email: placeholder(C[1], 'deleted.invalid'), updatedAt: at(11) }),
  legacyCandidate(C[2], { updatedAt: at(12) }),
  legacyCandidate(C[3], { updatedAt: at(14) }),
  ...(withNowRow ? [(() => { const r: Record<string, unknown> = legacyCandidate(C[4]); delete r.updatedAt; return r; })()] : []),
  legacyCandidate(C[5], { tags: ['python'] }),
  legacyCandidate(C[6], { firstName: 'Asha', lastName: 'Rao' }),
  legacyCandidate(C[7], { phone: '+1 555 010 7777', anonymizedAt: at(40) }),
  legacyCandidate(C[8], { firstName: 'Ravi', lastName: 'Kumar', email: 'ravi.kumar@qa.example.com' }),
  legacyCandidate(C[9], { email: placeholder(C[9]).toUpperCase(), updatedAt: at(13) }),
];
const auditRows = () => [
  { _id: IDS[26], action: 'candidate_anonymized', organizationId: ORG.one, candidateId: C[1], status: 'completed', requestedAt: at(29), completedAt: at(30) },
  { _id: IDS[27], action: 'candidate_anonymized', organizationId: ORG.one, candidateId: C[1], status: 'completed', requestedAt: at(19), completedAt: at(20) },
  { _id: IDS[28], action: 'candidate_anonymized', organizationId: ORG.one, candidateId: C[2], status: 'failed', requestedAt: at(5), completedAt: at(6) },
  { _id: IDS[29], action: 'candidate_anonymized', organizationId: ORG.one, candidateId: C[3], status: 'partial', requestedAt: at(24), completedAt: at(25) },
  // another action for a backfill row never supplies the timestamp
  { _id: IDS[39], action: 'deletion_completed', organizationId: ORG.one, candidateId: C[0], status: 'completed', requestedAt: at(1), completedAt: at(2) },
];
/** employer_candidates with the model's (unchanged since HEAD) indexes, and privacy_action_audits, freshly seeded. */
const legacyCandidates = async (withNowRow = false) => {
  for (const [c, model] of [[candColl(), EmployerCandidate], [auditColl(), PrivacyActionAudit]] as const) {
    /* eslint-disable no-await-in-loop */
    if (await collExists(c)) await c.drop();
    await db().createCollection(c.collectionName);
    await (model as mongoose.Model<unknown>).createIndexes();
    /* eslint-enable no-await-in-loop */
  }
  await candColl().insertMany(candidateRows(withNowRow));
  await auditColl().insertMany(auditRows());
};
const BACKFILL_EXPECTED: Array<[Types.ObjectId, Date]> = [
  [C[0], at(10)],
  [C[1], at(20)],
  [C[2], at(12)],
  [C[3], at(25)],
  [C[9], at(13)],
];
const candState = async () => ({ indexes: await indexesOf(candColl()), docs: await docsOf(candColl()), audits: await docsOf(auditColl()) });
const anonymizedAtOf = async (cid: Types.ObjectId) => (await candColl().findOne({ _id: cid }))?.anonymizedAt as Date | undefined;

describe('Migration readiness — candidateAnonymizationStateBackfill (QA-BL-128)', () => {
  it('[TC-MIG-P2D-051] dry run on a legacy database issues no write command and leaves every collection and index byte-identical, while reporting backfill and ambiguous rows', async () => {
    await legacyCandidates(true);
    const before = await dbSnapshot();
    const spies = spyDriverWrites();
    const report = await migrateCandidateAnonymizationState();
    expect(writeCalls(spies)).toBe(0);
    expect(report).toMatchObject({ apply: false, scanned: 8, backfillCandidates: 6, backfilled: 0, withPrivacyAudit: 3, ambiguous: 2 });
    expect([...report.backfillIds].sort()).toEqual([C[0], C[1], C[2], C[3], C[4], C[9]].map(String).sort());
    expect(Object.fromEntries(report.ambiguousRows.map((r) => [r.id, r.reasons]))).toEqual({ [String(C[5])]: ['tags_present'], [String(C[6])]: ['name_not_placeholder'] });
    expect(await dbSnapshot()).toEqual(before);
  });

  it('[TC-MIG-P2D-052] apply writes ONLY anonymizedAt on evidenced rows with the documented timestamp precedence (completed/partial audit, then updatedAt, then now), changes no index, and a re-run issues no write', async () => {
    await legacyCandidates(true);
    const before = await candState();
    const started = Date.now();
    const report = await migrateCandidateAnonymizationState({ apply: true });
    expect(report).toMatchObject({ apply: true, backfillCandidates: 6, backfilled: 6, ambiguous: 2 });
    for (const [cid, expected] of BACKFILL_EXPECTED) expect((await anonymizedAtOf(cid))?.toISOString()).toBe(expected.toISOString()); // eslint-disable-line no-await-in-loop
    const nowStamp = (await anonymizedAtOf(C[4]))!.getTime();
    expect(nowStamp).toBeGreaterThanOrEqual(started - 1000);
    expect(nowStamp).toBeLessThanOrEqual(Date.now() + 1000);
    for (const cid of [C[5], C[6], C[8]]) expect(await anonymizedAtOf(cid)).toBeUndefined(); // eslint-disable-line no-await-in-loop
    expect((await anonymizedAtOf(C[7]))!.toISOString()).toBe(at(40).toISOString());
    // nothing but anonymizedAt changed, on no other row, and no index or audit row changed
    const after = await candState();
    const strip = (d: Record<string, unknown>) => Object.fromEntries(Object.entries(d).filter(([f]) => f !== 'anonymizedAt' || String(d._id) === String(C[7])));
    expect(after.docs.map(strip)).toEqual(before.docs.map(strip));
    expect(after.indexes).toEqual(before.indexes);
    expect(after.audits).toEqual(before.audits);

    const spies = spyDriverWrites();
    const rerun = await migrateCandidateAnonymizationState({ apply: true });
    expect(writeCalls(spies)).toBe(0);
    expect(rerun).toMatchObject({ scanned: 2, backfillCandidates: 0, backfilled: 0, ambiguous: 2 });
    expect(rerun.actions).toEqual([expect.stringMatching(/^skip 2 ambiguous/)]);
    expect(await candState()).toEqual(after);
  });

  it('[TC-MIG-P2D-053] a failure injected at every row write leaves earlier rows written and later rows untouched, and a re-run converges to the clean-run state', async () => {
    await legacyCandidates();
    await migrateCandidateAnonymizationState({ apply: true });
    const reference = await candState();
    const writes = BACKFILL_EXPECTED.length;
    for (let step = 1; step <= writes; step += 1) {
      /* eslint-disable no-await-in-loop */
      await legacyCandidates();
      let n = 0;
      const original = candColl().updateOne.bind(candColl());
      jest.spyOn(candColl(), 'updateOne').mockImplementation(((...args: unknown[]) => {
        n += 1;
        if (n === step) return Promise.reject(new Error(`simulated failure at write ${step}`));
        return (original as (...a: unknown[]) => Promise<unknown>)(...args);
      }) as never);
      await expect(migrateCandidateAnonymizationState({ apply: true })).rejects.toThrow(`simulated failure at write ${step}`);
      expect(await candColl().countDocuments({ _id: { $in: BACKFILL_EXPECTED.map(([cid]) => cid) }, anonymizedAt: { $exists: true } })).toBe(step - 1);
      expect(await candColl().countDocuments()).toBe(reference.docs.length);
      jest.restoreAllMocks();
      const recovered = await migrateCandidateAnonymizationState({ apply: true });
      expect(recovered.backfilled).toBe(writes - (step - 1));
      expect(await candState()).toEqual(reference);
      /* eslint-enable no-await-in-loop */
    }
  });

  it('[TC-MIG-P2D-054] a change made by the application between the scan and the write (email corrected, or anonymized with its own timestamp) is never overwritten by the conditional write', async () => {
    await legacyCandidates();
    const original = candColl().updateOne.bind(candColl()) as (...a: unknown[]) => Promise<{ modifiedCount: number }>;
    let raced = false;
    jest.spyOn(candColl(), 'updateOne').mockImplementation((async (...args: unknown[]) => {
      if (!raced) {
        raced = true;
        await original({ _id: C[2] }, { $set: { email: 'restored.real@qa.example.com', firstName: 'Restored' } });
        await original({ _id: C[3] }, { $set: { anonymizedAt: at(99) } });
      }
      return original(...args);
    }) as never);
    const report = await migrateCandidateAnonymizationState({ apply: true });
    expect(report.backfillCandidates).toBe(5);
    expect(report.backfilled).toBe(3); // only rows still matching the scanned state
    expect(await anonymizedAtOf(C[2])).toBeUndefined();
    expect((await anonymizedAtOf(C[3]))!.toISOString()).toBe(at(99).toISOString());
    for (const cid of [C[0], C[1], C[9]]) expect(await anonymizedAtOf(cid)).toBeInstanceOf(Date); // eslint-disable-line no-await-in-loop
  });

  it('[TC-MIG-P2D-055] compatibility: new code treats evidenced legacy rows as anonymized before AND after the backfill and ambiguous rows as not anonymized; start-up indexes are unaffected; old (HEAD) code saving a backfilled row preserves anonymizedAt', async () => {
    await legacyCandidates();
    const decide = async () => Object.fromEntries((await docsOf(candColl())).map((d) => [String(d._id), isAnonymizedCandidate(d as never)]));
    const expected = { ...Object.fromEntries(C.filter((_, i) => i !== 4).map((cid) => [String(cid), true])), [String(C[5])]: false, [String(C[6])]: false, [String(C[8])]: false };
    expect(await decide()).toEqual(expected);
    expect(await EmployerCandidate.diffIndexes()).toEqual({ toDrop: [], toCreate: [] });
    await migrateCandidateAnonymizationState({ apply: true });
    expect(await decide()).toEqual(expected);
    expect(await EmployerCandidate.diffIndexes()).toEqual({ toDrop: [], toCreate: [] });
    // after the backfill the explicit state decides even if the legacy evidence is later disturbed
    await candColl().updateOne({ _id: C[0] }, { $set: { tags: ['re-added by a later import'] } });
    expect(isAnonymizedCandidate((await candColl().findOne({ _id: C[0] })) as never)).toBe(true);

    // HEAD schema: identical minus anonymizedAt. Mongoose writes only modified paths, so the field survives a save.
    const legacySchema = EmployerCandidate.schema.clone();
    legacySchema.remove('anonymizedAt');
    const Legacy = mongoose.model('QaHeadEmployerCandidate', legacySchema);
    try {
      await Legacy.init(); // let its (identical) autoIndex finish inside this test
      const doc = await Legacy.findById(C[1]);
      expect(Legacy.schema.path('anonymizedAt')).toBeUndefined(); // old code does not declare (or use) the field
      doc!.set('headline', 'edited by old code');
      await doc!.save();
      const raw = await candColl().findOne({ _id: C[1] });
      expect(raw).toMatchObject({ headline: 'edited by old code' });
      expect((raw!.anonymizedAt as Date).toISOString()).toBe(at(20).toISOString());
    } finally {
      mongoose.deleteModel('QaHeadEmployerCandidate');
    }
  });

  it('[TC-MIG-P2D-056] rollback: unsetting anonymizedAt on the reported backfillIds restores the pre-migration documents exactly; the report lists at most 500 ids, so a larger backfill can only be rolled back from a backup', async () => {
    await legacyCandidates();
    const before = await candState();
    const report = await migrateCandidateAnonymizationState({ apply: true });
    await candColl().updateMany({ _id: { $in: report.backfillIds.map((x) => new Types.ObjectId(x)) } }, { $unset: { anonymizedAt: '' } });
    expect(await candState()).toEqual(before);

    const many = Array.from({ length: 501 }, () => legacyCandidate(id(), { organizationId: ORG.two }));
    for (const row of many) row.email = placeholder(row._id);
    await candColl().insertMany(many);
    const big = await migrateCandidateAnonymizationState();
    expect(big.backfillCandidates).toBe(501 + BACKFILL_EXPECTED.length);
    expect(big.backfillIds).toHaveLength(500);
  });
});

// ===========================================================================
// Five-script checks: isolation, full 1 -> 5 sequence, out-of-order runs
// ===========================================================================
describe('Migration readiness — all five controlled migrations', () => {
  type Key5 = Key | 'cands';
  const ALL5: Key5[] = ['ledger', 'subs', 'orders', 'invites', 'cands'];
  const RUN5: Record<Key5, (apply: boolean) => Promise<Report>> = { ...RUN, cands: (apply) => migrateCandidateAnonymizationState({ apply }) };
  const legacyDatabase5 = async () => {
    for (const k of ALL5.slice(0, 4) as Key[]) await legacyWithData(k, k === 'invites' ? duplicateInvites() : []); // eslint-disable-line no-await-in-loop
    await legacyCandidates();
    // balances consistent with the seeded ledger rows (U.a: 5 - 1, U.b: 3 + 2)
    const balances = InterviewCreditBalance.collection;
    if (await collExists(balances as unknown as Coll)) await balances.drop();
    await balances.insertMany([{ userId: U.a, balance: 4 }, { userId: U.b, balance: 5 }]);
  };
  const runAll = async (order: Key5[]) => {
    const reports: Record<string, Report> = {};
    for (const k of order) {
      /* eslint-disable no-await-in-loop */
      reports[k] = await RUN5[k](true);
      expect(reports[k].actions.join('|')).not.toMatch(/abort/);
      /* eslint-enable no-await-in-loop */
    }
    return reports;
  };
  const wholeState5 = async () => ({
    ...Object.fromEntries(await Promise.all((ALL5.slice(0, 4) as Key[]).map(async (k) => [k, await stateOf(k)]))),
    cands: await candState(),
  });

  it('[TC-MIG-P2D-045] each script reads and writes only its own collections (the write sets are disjoint and no script reads another\'s write set), which is why execution order cannot change the outcome', async () => {
    await legacyDatabase5();
    const proto = mongoose.mongo.Collection.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
    const READS = ['find', 'findOne', 'aggregate', 'countDocuments', 'estimatedDocumentCount', 'distinct', 'indexes', 'listIndexes', 'indexInformation', 'indexExists'];
    const touched: Record<string, { reads: Set<string>; writes: Set<string> }> = {};
    for (const k of ALL5) {
      /* eslint-disable no-await-in-loop */
      const writeSpies = WRITE_METHODS.filter((m) => typeof proto[m] === 'function').map((m) => jest.spyOn(proto, m as never) as jest.SpyInstance);
      const readSpies = READS.filter((m) => typeof proto[m] === 'function').map((m) => jest.spyOn(proto, m as never) as jest.SpyInstance);
      await RUN5[k](true);
      const names = (spies: jest.SpyInstance[]) => new Set(spies.flatMap((s) => s.mock.contexts.map((c: { collectionName: string }) => c.collectionName)));
      touched[k] = { reads: names(readSpies), writes: names(writeSpies) };
      jest.restoreAllMocks();
      /* eslint-enable no-await-in-loop */
    }
    const own = (k: Key) => MODELS[k].collection.collectionName;
    for (const k of ALL5.slice(0, 4) as Key[]) {
      expect([...touched[k].writes]).toEqual([own(k)]);
      expect([...touched[k].reads]).toEqual([own(k)]);
    }
    expect([...touched.cands.writes]).toEqual([EmployerCandidate.collection.collectionName]);
    expect([...touched.cands.reads].sort()).toEqual([EmployerCandidate.collection.collectionName, PrivacyActionAudit.collection.collectionName].sort());
    const allWrites = ALL5.flatMap((k) => [...touched[k].writes]);
    expect(new Set(allWrites).size).toBe(allWrites.length); // disjoint
    for (const k of ALL5) {
      const othersWrites = new Set(ALL5.filter((o) => o !== k).flatMap((o) => [...touched[o].writes]));
      expect([...touched[k].reads].filter((r) => othersWrites.has(r))).toEqual([]);
    }
  });

  it('[TC-MIG-P2D-046] the documented order 1 -> 5 on one legacy database, then application start-up: every model\'s index set matches its declaration, a second pass changes nothing, and the read-only reconciliation report finds no balance mismatch and writes nothing', async () => {
    await legacyDatabase5();
    const reports = await runAll(ALL5);
    expect(reports.cands).toMatchObject({ backfilled: BACKFILL_EXPECTED.length, ambiguous: 2 });
    for (const k of ALL5.slice(0, 4) as Key[]) await MODELS[k].ensureIndexes(); // eslint-disable-line no-await-in-loop
    await EmployerCandidate.ensureIndexes();
    for (const k of ALL5.slice(0, 4) as Key[]) expect(await indexesOf(coll(k))).toEqual(declaredIndexes(k)); // eslint-disable-line no-await-in-loop
    expect(await EmployerCandidate.diffIndexes()).toEqual({ toDrop: [], toCreate: [] });
    const settled = await dbSnapshot();
    const spies = spyDriverWrites();
    for (const k of ALL5.slice(0, 4) as Key[]) expect((await RUN5[k](true)).actions).toEqual(['nothing to do']); // eslint-disable-line no-await-in-loop
    expect(await migrateCandidateAnonymizationState({ apply: true })).toMatchObject({ backfillCandidates: 0, backfilled: 0 });
    const report = await buildFinancialReconciliationReport({ now: new Date('2027-01-01T00:00:00Z') });
    expect(writeCalls(spies)).toBe(0);
    expect(report.summary.userBalanceMismatches).toBe(0);
    expect(report.summary.organizationBalanceMismatches).toBe(0);
    expect(await dbSnapshot()).toEqual(settled);
  });

  it('[TC-MIG-P2D-047] out-of-order runs are safe: reverse order 5 -> 1, script 5 first, and script 5 interleaved all reach the same documents and indexes as the documented order', async () => {
    await legacyDatabase5();
    await runAll(ALL5);
    const reference = await wholeState5();
    for (const order of [
      [...ALL5].reverse(),
      ['cands', 'ledger', 'subs', 'orders', 'invites'],
      ['invites', 'cands', 'orders', 'ledger', 'subs'],
    ] as Key5[][]) {
      /* eslint-disable no-await-in-loop */
      await legacyDatabase5();
      await runAll(order);
      expect(await wholeState5()).toEqual(reference);
      /* eslint-enable no-await-in-loop */
    }
  });
});
