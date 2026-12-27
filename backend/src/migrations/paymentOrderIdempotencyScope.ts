/**
 * QA-BL-121 index migration for paymentorders.
 *
 * Before: `userId_1_idempotencyKey_1` — { userId, idempotencyKey } unique over
 * EVERY order. Organization orders also carry the acting user's userId, so a
 * person who used a key for a personal checkout could not use it for an
 * organization checkout (409 DUPLICATE_RECORD), and vice versa.
 * After: `userId_1_idempotencyKey_1_personal` — the same key, unique only
 * among personal orders (partial: buyerType 'user'). Organization orders stay
 * unique per { organizationId, idempotencyKey } (unchanged index).
 *
 * Steps (apply), each skipped when already done, so a re-run after a partial
 * failure is safe:
 *   1. backfill buyerType 'user' on legacy orders that have neither
 *      buyerType nor organizationId (they predate organization billing and
 *      are personal by construction);
 *   2. build the scoped index (while the legacy index still exists, so
 *      duplicate-payment protection never lapses);
 *   3. drop the legacy unscoped index.
 * Aborts without changing anything when an order has an organizationId but
 * no buyerType (cannot be classified safely), or when personal orders already
 * share a key (impossible under the legacy index; reported, never guessed).
 *
 * Usage (dry run by default; nothing is changed without --apply):
 *   node dist/migrations/paymentOrderIdempotencyScope.js            # report
 *   node dist/migrations/paymentOrderIdempotencyScope.js --apply    # migrate
 * Reads the connection string from MONGODB_URI.
 */
import mongoose from 'mongoose';
import { PaymentOrder, PERSONAL_IDEMPOTENCY_INDEX_NAME } from '../models/PaymentOrder.model';

export const LEGACY_PAYMENT_ORDER_KEY_INDEX_NAME = 'userId_1_idempotencyKey_1';

export interface PaymentOrderKeyScopeReport {
  apply: boolean;
  legacyIndexPresent: boolean;
  scopedIndexPresent: boolean;
  ordersMissingBuyerType: number;
  unclassifiableOrders: number;
  duplicatePersonalKeyGroups: number;
  actions: string[];
}

export async function migratePaymentOrderIdempotencyScope(options: { apply?: boolean } = {}): Promise<PaymentOrderKeyScopeReport> {
  const apply = options.apply === true;
  const collection = PaymentOrder.collection;
  const db = PaymentOrder.db.db;
  if (!db) throw new Error('MongoDB connection is not open');
  const exists = (await db.listCollections({ name: collection.collectionName }).toArray()).length > 0;
  const names = new Set((exists ? await collection.indexes() : []).map((index) => index.name));

  const missingBuyerType = { buyerType: { $exists: false }, organizationId: { $exists: false } };
  const unclassifiable = { buyerType: { $exists: false }, organizationId: { $exists: true } };
  const duplicates = exists
    ? await collection
        .aggregate([
          { $match: { buyerType: { $ne: 'organization' } } },
          { $group: { _id: { userId: '$userId', idempotencyKey: '$idempotencyKey' }, count: { $sum: 1 } } },
          { $match: { count: { $gt: 1 } } },
          { $count: 'groups' },
        ])
        .toArray()
    : [];

  const report: PaymentOrderKeyScopeReport = {
    apply,
    legacyIndexPresent: names.has(LEGACY_PAYMENT_ORDER_KEY_INDEX_NAME),
    scopedIndexPresent: names.has(PERSONAL_IDEMPOTENCY_INDEX_NAME),
    ordersMissingBuyerType: exists ? await collection.countDocuments(missingBuyerType) : 0,
    unclassifiableOrders: exists ? await collection.countDocuments(unclassifiable) : 0,
    duplicatePersonalKeyGroups: (duplicates[0]?.groups as number | undefined) ?? 0,
    actions: [],
  };

  if (report.unclassifiableOrders > 0 || report.duplicatePersonalKeyGroups > 0) {
    report.actions.push(
      `abort: ${report.unclassifiableOrders} order(s) with an organizationId but no buyerType and ` +
        `${report.duplicatePersonalKeyGroups} personal key(s) used by more than one order; resolve them manually, then re-run`
    );
    return report;
  }

  if (report.ordersMissingBuyerType > 0) {
    report.actions.push(`backfill buyerType 'user' on ${report.ordersMissingBuyerType} legacy order(s)`);
    if (apply) await collection.updateMany(missingBuyerType, { $set: { buyerType: 'user' } });
  }
  if (!report.scopedIndexPresent) {
    report.actions.push(`create ${PERSONAL_IDEMPOTENCY_INDEX_NAME}`);
    if (apply) {
      await collection.createIndex(
        { userId: 1, idempotencyKey: 1 },
        { unique: true, name: PERSONAL_IDEMPOTENCY_INDEX_NAME, partialFilterExpression: { buyerType: 'user' } }
      );
    }
  }
  if (report.legacyIndexPresent) {
    report.actions.push(`drop ${LEGACY_PAYMENT_ORDER_KEY_INDEX_NAME}`);
    if (apply) await collection.dropIndex(LEGACY_PAYMENT_ORDER_KEY_INDEX_NAME);
  }
  if (report.actions.length === 0) report.actions.push('nothing to do');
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
    .then(() => migratePaymentOrderIdempotencyScope({ apply }))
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
