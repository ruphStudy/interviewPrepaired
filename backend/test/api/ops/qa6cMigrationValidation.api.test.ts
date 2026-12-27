/**
 * QA-6C — migration and index validation across the WHOLE application (module M18), on this file's own isolated
 * in-memory database (never 27017). Complements the per-script Phase 2D suite (migrationReadiness.api.test.ts):
 *
 *  - every index declared by every registered model is built on a database holding legacy-shaped data (rows written
 *    before the new unique indexes existed, and rows missing the new fields); exactly the index builds that the data
 *    violates fail, and each failure is resolved by a controlled migration (or the documented manual step);
 *  - the documented order 1 -> 5, then application start-up, leaves every model's index set equal to its declaration;
 *  - the three report-only scripts (financial reconciliation, organization role/type mismatch, candidate identity
 *    link report) issue no write command at all.
 * The results are recorded in qa/evidence/QA-6/migration-validation.md.
 */
import mongoose, { Types } from 'mongoose';
// Loads the real app so every model the application registers is part of the index sweep.
import '../helpers/app';
import { UserSubscription } from '../../../src/models/UserSubscription.model';
import { PaymentOrder } from '../../../src/models/PaymentOrder.model';
import { InterviewCreditLedger } from '../../../src/models/InterviewCreditLedger.model';
import OrganizationInvitation from '../../../src/models/OrganizationInvitation.model';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import EmployerIntegrationEvent from '../../../src/models/EmployerIntegrationEvent.model';
import { migrateCreditLedgerIdempotencyIndex } from '../../../src/migrations/creditLedgerIdempotencyIndex';
import { migrateUserSubscriptionCurrentIndex } from '../../../src/migrations/userSubscriptionCurrentIndex';
import { migratePaymentOrderIdempotencyScope } from '../../../src/migrations/paymentOrderIdempotencyScope';
import { migrateOrganizationInvitationPendingUniqueIndex } from '../../../src/migrations/organizationInvitationPendingUniqueIndex';
import { migrateCandidateAnonymizationState } from '../../../src/migrations/candidateAnonymizationStateBackfill';
import { migrateCandidateIdentityLinks } from '../../../src/migrations/candidateIdentityLinkBackfill';
import { buildFinancialReconciliationReport } from '../../../src/migrations/financialReconciliationReport';
import { buildOrganizationRoleTypeMismatchReport } from '../../../src/migrations/organizationRoleTypeMismatchReport';

jest.setTimeout(180000);

const id = () => new Types.ObjectId();
const U = { a: id(), b: id() };
const ORG = id();
const MEMBER = id();
const T0 = new Date('2026-01-01T00:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60000);
const OLDER_CURRENT_SUBSCRIPTION = id();

/** Raw documents as the pre-QA code wrote them: no new fields, and duplicates the new unique indexes forbid. */
async function seedLegacyData(): Promise<void> {
  await InterviewCreditLedger.collection.insertMany([
    { userId: U.a, amount: 5, type: 'PLAN_GRANT', idempotencyKey: 'grant-1', createdAt: at(1) },
    { userId: U.a, amount: -1, type: 'CONSUME', idempotencyKey: null, createdAt: at(2) }, // legacy null key
    { userId: U.b, amount: 3, type: 'PACK_GRANT', idempotencyKey: 'grant-2', createdAt: at(3) },
  ]);
  await UserSubscription.collection.insertMany([
    // Two CURRENT subscriptions for one user: violates userId_current_subscription_unique.
    { _id: OLDER_CURRENT_SUBSCRIPTION, userId: U.a, planCode: 'PRO', status: 'active', createdAt: at(1) },
    { userId: U.a, planCode: 'PRO', status: 'past_due', createdAt: at(5) },
    { userId: U.b, planCode: 'FREE', status: 'cancelled', createdAt: at(2) },
  ]);
  await PaymentOrder.collection.insertMany([
    // Legacy personal orders without buyerType: the new partial index builds, but does not cover them until backfill.
    { userId: U.a, provider: 'razorpay', idempotencyKey: 'k1', status: 'paid', amountPaise: 100, createdAt: at(1) },
    { userId: U.b, provider: 'razorpay', idempotencyKey: 'k1', status: 'created', amountPaise: 100, createdAt: at(2) },
  ]);
  await OrganizationInvitation.collection.insertMany([
    // Duplicate PENDING invitations for one organization and email: violates organization_email_pending_unique.
    { organizationId: ORG, email: 'dup@qa.example.com', role: 'member', status: 'pending', tokenHash: 'qa6c-t1', invitedByUserId: U.a, expiresAt: at(90000), createdAt: at(1), updatedAt: at(1) },
    { organizationId: ORG, email: 'dup@qa.example.com', role: 'member', status: 'pending', tokenHash: 'qa6c-t2', invitedByUserId: U.a, expiresAt: at(90000), createdAt: at(2), updatedAt: at(3) },
  ]);
  await EmployerCandidate.collection.insertMany([
    // No linkedUserId / anonymizedAt (fields added later).
    { organizationId: ORG, firstName: 'Legacy', lastName: 'Candidate', email: 'legacy.candidate@qa.example.com', status: 'active', createdByMembershipId: MEMBER, createdAt: at(1), updatedAt: at(1) },
  ]);
  await EmployerIntegrationEvent.collection.insertMany([
    // The same milestone emitted twice before QA-BL-097: no dedupeKey, so the new partial unique index still builds.
    { organizationId: ORG, eventType: 'candidate.shortlisted', sourceArtifactType: 'decision', sourceArtifactId: 'd1', createdAt: at(1) },
    { organizationId: ORG, eventType: 'candidate.shortlisted', sourceArtifactType: 'decision', sourceArtifactId: 'd1', createdAt: at(2) },
  ]);
}

type IndexSpec = [Record<string, unknown>, Record<string, unknown>];
const indexName = (keys: Record<string, unknown>, opts: Record<string, unknown>) =>
  (opts.name as string) ?? Object.entries(keys).map(([field, dir]) => `${field}_${dir}`).join('_');

/** Builds every index every registered model declares, one by one; returns "<Model>:<index>" for each failed build. */
async function buildEveryDeclaredIndex(): Promise<string[]> {
  const failures = new Set<string>();
  for (const name of mongoose.modelNames().sort()) {
    const model = mongoose.model(name);
    for (const [keys, opts] of model.schema.indexes() as IndexSpec[]) {
      try {
        // eslint-disable-next-line no-await-in-loop
        await model.collection.createIndex(keys as never, opts as never);
      } catch {
        failures.add(`${name}:${indexName(keys, opts)}`);
      }
    }
  }
  return [...failures].sort();
}

const WRITE_METHODS = [
  'insertOne', 'insertMany', 'updateOne', 'updateMany', 'replaceOne', 'deleteOne', 'deleteMany', 'bulkWrite',
  'findOneAndUpdate', 'findOneAndReplace', 'findOneAndDelete', 'createIndex', 'createIndexes', 'dropIndex', 'dropIndexes', 'drop', 'rename',
] as const;
const spyDriverWrites = () => {
  const proto = mongoose.mongo.Collection.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  return WRITE_METHODS.filter((m) => typeof proto[m] === 'function').map((m) => jest.spyOn(proto, m as never));
};

afterEach(() => {
  jest.restoreAllMocks();
});

describe('QA-6C whole-application index build on legacy-shaped data', () => {
  beforeAll(async () => {
    // Start from an empty database (the Jest setup built every index on an empty one; that state is not legacy).
    await mongoose.connection.dropDatabase();
  });

  it('[TC-QA6C-OPS-031] on an empty database every index of all registered models builds; on legacy-shaped data exactly the two unique indexes the data violates fail, and nothing else', async () => {
    expect(mongoose.modelNames().length).toBeGreaterThan(100);
    expect(await buildEveryDeclaredIndex()).toEqual([]);

    await mongoose.connection.dropDatabase();
    await seedLegacyData();
    expect(await buildEveryDeclaredIndex()).toEqual([
      'OrganizationInvitation:organization_email_pending_unique',
      'UserSubscription:userId_current_subscription_unique',
    ]);
    // Builds that succeed but do not yet protect legacy rows: personal orders without buyerType.
    expect(await PaymentOrder.collection.countDocuments({ buyerType: { $exists: false } })).toBe(2);
  });

  it('[TC-QA6C-OPS-032] the documented order resolves every failure: 1 ledger, 2 subscriptions (aborts until the duplicate current subscription is resolved by the operator), 3 orders, 4 invitations (--revoke-duplicates), 5 candidates; then start-up leaves every model\'s index set exactly as declared', async () => {
    const actions = (report: { actions: string[] }) => report.actions.join(' | ');

    expect(actions(await migrateCreditLedgerIdempotencyIndex({ apply: true }))).not.toMatch(/abort/);

    const subsAborted = await migrateUserSubscriptionCurrentIndex({ apply: true });
    expect(subsAborted.actions[0]).toMatch(/^abort:/);
    // Manual operator step (no script resolves it): end the older duplicate current subscription.
    await UserSubscription.collection.updateOne({ _id: OLDER_CURRENT_SUBSCRIPTION }, { $set: { status: 'cancelled' } });
    expect(actions(await migrateUserSubscriptionCurrentIndex({ apply: true }))).not.toMatch(/abort/);

    expect(actions(await migratePaymentOrderIdempotencyScope({ apply: true }))).not.toMatch(/abort/);
    expect(await PaymentOrder.collection.countDocuments({ buyerType: { $exists: false } })).toBe(0);

    expect(actions(await migrateOrganizationInvitationPendingUniqueIndex({ apply: true }))).toMatch(/^abort:/);
    expect(actions(await migrateOrganizationInvitationPendingUniqueIndex({ apply: true, revokeDuplicates: true }))).not.toMatch(/abort/);
    expect(await OrganizationInvitation.collection.countDocuments({ status: 'pending' })).toBe(1);
    expect(await OrganizationInvitation.collection.countDocuments({})).toBe(2); // revoked, never deleted

    expect(actions(await migrateCandidateAnonymizationState({ apply: true }))).not.toMatch(/abort/);

    // Application start-up (autoIndex) after the migrations: nothing fails and nothing differs from the declarations.
    expect(await buildEveryDeclaredIndex()).toEqual([]);
    const drift: Record<string, unknown> = {};
    for (const name of mongoose.modelNames()) {
      // eslint-disable-next-line no-await-in-loop
      const diff = await mongoose.model(name).diffIndexes();
      if (diff.toCreate.length || diff.toDrop.length) drift[name] = diff;
    }
    expect(drift).toEqual({});

    // Second pass: every controlled migration has nothing to do.
    for (const run of [
      () => migrateCreditLedgerIdempotencyIndex({ apply: true }),
      () => migrateUserSubscriptionCurrentIndex({ apply: true }),
      () => migratePaymentOrderIdempotencyScope({ apply: true }),
      () => migrateOrganizationInvitationPendingUniqueIndex({ apply: true, revokeDuplicates: true }),
      () => migrateCandidateAnonymizationState({ apply: true }),
    ]) {
      // eslint-disable-next-line no-await-in-loop
      expect((await run()).actions).toEqual(['nothing to do']);
    }
  });

  it('[TC-QA6C-OPS-033] the report-only scripts (financial reconciliation, role/type mismatch, candidate identity link report) issue no write command and repeat identically', async () => {
    const spies = spyDriverWrites();
    const now = new Date('2026-12-01T00:00:00Z');
    const first = {
      reconciliation: (await buildFinancialReconciliationReport()).summary,
      roles: (await buildOrganizationRoleTypeMismatchReport({ now })).summary,
      links: await migrateCandidateIdentityLinks(),
    };
    const second = {
      reconciliation: (await buildFinancialReconciliationReport()).summary,
      roles: (await buildOrganizationRoleTypeMismatchReport({ now })).summary,
      links: await migrateCandidateIdentityLinks(),
    };
    expect(spies.reduce((n, s) => n + s.mock.calls.length, 0)).toBe(0);
    expect(second).toEqual(first);
    expect(first.links).toMatchObject({ reportOnly: true, scanned: 1, emailMatches: 0, noAccount: 1 });
    await expect(migrateCandidateIdentityLinks({ apply: true })).rejects.toThrow(/report-only/);
  });
});
