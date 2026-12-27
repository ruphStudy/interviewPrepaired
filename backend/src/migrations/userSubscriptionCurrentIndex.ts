/**
 * QA-BL-056 index migration for user_subscriptions.
 *
 * Before: { userId: 1 } (non-unique, `userId_1`). "One current subscription
 * per user" was enforced only by a read-then-write in the service, so two
 * concurrent plan changes could both create an active subscription (and grant
 * the plan credits twice).
 * After:
 *   - `userId_current_subscription_unique`: { userId: 1 } unique, partial on
 *     status in (active, trial, past_due) — at most one current subscription
 *     per user, enforced by the database.
 *   - `paymentOrderId_1`: unique, partial on paymentOrderId existing — one
 *     subscription per activating payment order (exactly-once fulfillment).
 *   - `userId_1_createdAt_-1`: replaces `userId_1` for per-user lookups.
 *
 * Mongoose builds the new indexes on startup (autoIndex) but never drops the
 * legacy one, and the unique build FAILS (logged, not fatal) while any user
 * still has more than one current subscription. This script reports such
 * users and aborts without changing anything: which duplicate to keep is a
 * business decision (refund? merge credits?) and must be resolved by an
 * operator, never guessed by a script.
 *
 * Order (apply): build the replacement lookup index, drop the non-unique
 * legacy index (it never provided uniqueness, so nothing is lost), then build
 * the two unique indexes. Every step is skipped when already done, so the
 * script is safe to re-run after a partial failure.
 *
 * Requires MongoDB 6.0+ ($in inside a partial filter expression).
 *
 * Usage (dry run by default; nothing is changed without --apply):
 *   node dist/migrations/userSubscriptionCurrentIndex.js            # report
 *   node dist/migrations/userSubscriptionCurrentIndex.js --apply    # migrate
 * Reads the connection string from MONGODB_URI.
 */
import mongoose from 'mongoose';
import {
  UserSubscription,
  CURRENT_SUBSCRIPTION_INDEX_NAME,
  CURRENT_SUBSCRIPTION_STATUSES,
} from '../models/UserSubscription.model';

export const LEGACY_USER_SUBSCRIPTION_INDEX_NAME = 'userId_1';
export const PAYMENT_ORDER_INDEX_NAME = 'paymentOrderId_1';
export const USER_CREATED_INDEX_NAME = 'userId_1_createdAt_-1';

export interface UserSubscriptionIndexMigrationReport {
  apply: boolean;
  legacyIndexPresent: boolean;
  currentIndexPresent: boolean;
  paymentOrderIndexPresent: boolean;
  /** Users holding more than one active/trial/past_due subscription. */
  usersWithMultipleCurrentSubscriptions: number;
  /** Up to 20 affected user ids, for the operator to resolve. */
  sampleUserIds: string[];
  duplicatePaymentOrderGroups: number;
  actions: string[];
}

export async function migrateUserSubscriptionCurrentIndex(
  options: { apply?: boolean } = {}
): Promise<UserSubscriptionIndexMigrationReport> {
  const apply = options.apply === true;
  const collection = UserSubscription.collection;
  const db = UserSubscription.db.db;
  if (!db) throw new Error('MongoDB connection is not open');
  const exists = (await db.listCollections({ name: collection.collectionName }).toArray()).length > 0;
  const indexes = exists ? await collection.indexes() : [];
  const names = new Set(indexes.map((index) => index.name));

  const duplicates = exists
    ? await collection
        .aggregate<{ _id: unknown }>([
          { $match: { status: { $in: [...CURRENT_SUBSCRIPTION_STATUSES] } } },
          { $group: { _id: '$userId', count: { $sum: 1 } } },
          { $match: { count: { $gt: 1 } } },
        ])
        .toArray()
    : [];
  const duplicateOrders = exists
    ? await collection
        .aggregate([
          { $match: { paymentOrderId: { $exists: true } } },
          { $group: { _id: '$paymentOrderId', count: { $sum: 1 } } },
          { $match: { count: { $gt: 1 } } },
          { $count: 'groups' },
        ])
        .toArray()
    : [];

  const report: UserSubscriptionIndexMigrationReport = {
    apply,
    legacyIndexPresent: names.has(LEGACY_USER_SUBSCRIPTION_INDEX_NAME),
    currentIndexPresent: names.has(CURRENT_SUBSCRIPTION_INDEX_NAME),
    paymentOrderIndexPresent: names.has(PAYMENT_ORDER_INDEX_NAME),
    usersWithMultipleCurrentSubscriptions: duplicates.length,
    sampleUserIds: duplicates.slice(0, 20).map((d) => String(d._id)),
    duplicatePaymentOrderGroups: (duplicateOrders[0]?.groups as number | undefined) ?? 0,
    actions: [],
  };

  if (report.usersWithMultipleCurrentSubscriptions > 0 || report.duplicatePaymentOrderGroups > 0) {
    report.actions.push(
      `abort: ${report.usersWithMultipleCurrentSubscriptions} user(s) with more than one current subscription and ` +
        `${report.duplicatePaymentOrderGroups} payment order(s) linked to more than one subscription; resolve them manually, then re-run`
    );
    return report;
  }

  if (!names.has(USER_CREATED_INDEX_NAME)) {
    report.actions.push(`create ${USER_CREATED_INDEX_NAME}`);
    if (apply) await collection.createIndex({ userId: 1, createdAt: -1 }, { name: USER_CREATED_INDEX_NAME });
  }
  if (report.legacyIndexPresent) {
    report.actions.push(`drop ${LEGACY_USER_SUBSCRIPTION_INDEX_NAME}`);
    if (apply) await collection.dropIndex(LEGACY_USER_SUBSCRIPTION_INDEX_NAME);
  }
  if (!report.currentIndexPresent) {
    report.actions.push(`create ${CURRENT_SUBSCRIPTION_INDEX_NAME}`);
    if (apply) {
      await collection.createIndex(
        { userId: 1 },
        {
          unique: true,
          name: CURRENT_SUBSCRIPTION_INDEX_NAME,
          partialFilterExpression: { status: { $in: [...CURRENT_SUBSCRIPTION_STATUSES] } },
        }
      );
    }
  }
  if (!report.paymentOrderIndexPresent) {
    report.actions.push(`create ${PAYMENT_ORDER_INDEX_NAME}`);
    if (apply) {
      await collection.createIndex(
        { paymentOrderId: 1 },
        { unique: true, name: PAYMENT_ORDER_INDEX_NAME, partialFilterExpression: { paymentOrderId: { $exists: true } } }
      );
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
    .then(() => migrateUserSubscriptionCurrentIndex({ apply }))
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
