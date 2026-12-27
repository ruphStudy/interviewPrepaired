/**
 * QA-BL-051 index migration for interview_credit_ledgers.
 *
 * Before: { idempotencyKey: 1 } unique (sparse) — one key string was global
 * across every user, so user B's request with a key user A already used was
 * swallowed and answered with user A's ledger row.
 * After:  { userId: 1, idempotencyKey: 1 } unique, partial on string keys.
 *
 * Mongoose builds the new index on startup (autoIndex), but it never drops
 * an index, so the legacy global one must be removed explicitly. While both
 * exist the system is merely stricter than intended (a cross-user key reuse
 * fails instead of succeeding) — never less safe — so deploy-then-migrate is
 * a safe order.
 *
 * Every existing row set is already unique per (userId, idempotencyKey)
 * because it was unique per idempotencyKey alone, so building the compound
 * index cannot fail on legacy data; conflicts are still counted and reported.
 *
 * Usage (dry run by default; nothing is changed without --apply):
 *   node dist/migrations/creditLedgerIdempotencyIndex.js            # report
 *   node dist/migrations/creditLedgerIdempotencyIndex.js --apply    # migrate
 * Reads the connection string from MONGODB_URI. Safe to re-run.
 */
import mongoose from 'mongoose';
import {
  InterviewCreditLedger,
  CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME,
  LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME,
} from '../models/InterviewCreditLedger.model';

export interface CreditLedgerIndexMigrationReport {
  apply: boolean;
  legacyIndexPresent: boolean;
  scopedIndexPresent: boolean;
  conflictingKeyGroups: number;
  actions: string[];
}

export async function migrateCreditLedgerIdempotencyIndex(
  options: { apply?: boolean } = {}
): Promise<CreditLedgerIndexMigrationReport> {
  const apply = options.apply === true;
  const collection = InterviewCreditLedger.collection;
  const db = InterviewCreditLedger.db.db;
  if (!db) throw new Error('MongoDB connection is not open');
  const exists = (await db.listCollections({ name: collection.collectionName }).toArray()).length > 0;
  const indexes = exists ? await collection.indexes() : [];
  const names = new Set(indexes.map((index) => index.name));

  const conflicts = exists
    ? await collection
        .aggregate([
          { $match: { idempotencyKey: { $type: 'string' } } },
          { $group: { _id: { userId: '$userId', idempotencyKey: '$idempotencyKey' }, count: { $sum: 1 } } },
          { $match: { count: { $gt: 1 } } },
          { $count: 'groups' },
        ])
        .toArray()
    : [];
  const conflictingKeyGroups = (conflicts[0]?.groups as number | undefined) ?? 0;

  const report: CreditLedgerIndexMigrationReport = {
    apply,
    legacyIndexPresent: names.has(LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME),
    scopedIndexPresent: names.has(CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME),
    conflictingKeyGroups,
    actions: [],
  };

  if (conflictingKeyGroups > 0) {
    report.actions.push(`abort: ${conflictingKeyGroups} (userId, idempotencyKey) group(s) have duplicates; resolve them manually`);
    return report;
  }

  // Create the scoped index first so there is never a moment without
  // duplicate protection, then drop the legacy global index.
  if (!report.scopedIndexPresent) {
    report.actions.push(`create ${CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME}`);
    if (apply) {
      await collection.createIndex(
        { userId: 1, idempotencyKey: 1 },
        {
          unique: true,
          name: CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME,
          partialFilterExpression: { idempotencyKey: { $type: 'string' } },
        }
      );
    }
  }
  if (report.legacyIndexPresent) {
    report.actions.push(`drop ${LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME}`);
    if (apply) {
      await collection.dropIndex(LEGACY_CREDIT_LEDGER_IDEMPOTENCY_INDEX_NAME);
    }
  }
  if (report.actions.length === 0) {
    report.actions.push('nothing to do');
  }
  return report;
}

/* istanbul ignore next -- CLI entry point; the migration itself is covered by tests. */
if (require.main === module) {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('MONGODB_URI is required');
    process.exit(1);
  }
  const apply = process.argv.includes('--apply');
  mongoose
    .connect(uri, { autoIndex: false })
    .then(() => migrateCreditLedgerIdempotencyIndex({ apply }))
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      if (!apply) console.log('Dry run only. Re-run with --apply to make these changes.');
    })
    .catch((error) => {
      console.error('Migration failed:', error);
      process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
}
