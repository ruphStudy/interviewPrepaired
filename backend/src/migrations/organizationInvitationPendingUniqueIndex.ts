/**
 * QA-BL-092 index migration for organization_invitations.
 *
 * Adds the partial unique index { organizationId: 1, email: 1 } where
 * status = 'pending' ("at most one live invitation per organization and
 * email"). Mongoose builds it on startup (autoIndex), but the build FAILS if
 * the collection already holds two pending rows for one organization/email
 * (possible before this fix: simultaneous invitations each inserted a row).
 *
 * Dry run (default) only reports. With --apply:
 *  - if duplicate pending groups exist and --revoke-duplicates is NOT given,
 *    nothing is changed and the duplicates are reported (abort);
 *  - with --revoke-duplicates, every group keeps its most recently updated
 *    pending row (the link most recently emailed) and the older rows become
 *    'revoked' (revokedAt = now) — the audit trail is kept, no row is
 *    deleted. Then the index is created.
 *
 * Usage:
 *   node dist/migrations/organizationInvitationPendingUniqueIndex.js
 *   node dist/migrations/organizationInvitationPendingUniqueIndex.js --apply [--revoke-duplicates]
 * Reads the connection string from MONGODB_URI. Safe to re-run.
 */
import mongoose, { Types } from 'mongoose';
import OrganizationInvitation, { PENDING_INVITATION_UNIQUE_INDEX } from '../models/OrganizationInvitation.model';
import { OrganizationInvitationStatus } from '../constants/organizationInvitation';

export interface PendingInvitationIndexMigrationReport {
  apply: boolean;
  revokeDuplicates: boolean;
  indexPresent: boolean;
  duplicateGroups: number;
  /** Older pending rows that would be (dry run) or were (apply) revoked. */
  duplicateRows: number;
  actions: string[];
}

export async function migrateOrganizationInvitationPendingUniqueIndex(
  options: { apply?: boolean; revokeDuplicates?: boolean } = {}
): Promise<PendingInvitationIndexMigrationReport> {
  const apply = options.apply === true;
  const revokeDuplicates = options.revokeDuplicates === true;
  const collection = OrganizationInvitation.collection;
  const db = OrganizationInvitation.db.db;
  if (!db) throw new Error('MongoDB connection is not open');
  const exists = (await db.listCollections({ name: collection.collectionName }).toArray()).length > 0;
  const indexes = exists ? await collection.indexes() : [];

  const groups = exists
    ? await collection
        .aggregate<{ _id: unknown; ids: Types.ObjectId[] }>([
          { $match: { status: OrganizationInvitationStatus.PENDING } },
          { $sort: { updatedAt: -1, _id: -1 } },
          { $group: { _id: { organizationId: '$organizationId', email: '$email' }, ids: { $push: '$_id' }, count: { $sum: 1 } } },
          { $match: { count: { $gt: 1 } } },
        ])
        .toArray()
    : [];
  const olderIds = groups.flatMap((g) => g.ids.slice(1));

  const report: PendingInvitationIndexMigrationReport = {
    apply,
    revokeDuplicates,
    indexPresent: indexes.some((i) => i.name === PENDING_INVITATION_UNIQUE_INDEX),
    duplicateGroups: groups.length,
    duplicateRows: olderIds.length,
    actions: [],
  };

  if (groups.length > 0) {
    if (!revokeDuplicates) {
      report.actions.push(
        `abort: ${groups.length} (organizationId, email) group(s) have several pending invitations; re-run with --revoke-duplicates to keep the newest of each`
      );
      return report;
    }
    report.actions.push(`revoke ${olderIds.length} older duplicate pending invitation(s)`);
    if (apply) {
      await collection.updateMany(
        { _id: { $in: olderIds }, status: OrganizationInvitationStatus.PENDING },
        { $set: { status: OrganizationInvitationStatus.REVOKED, revokedAt: new Date(), updatedAt: new Date() } }
      );
    }
  }

  if (!report.indexPresent) {
    report.actions.push(`create ${PENDING_INVITATION_UNIQUE_INDEX}`);
    if (apply) {
      await collection.createIndex(
        { organizationId: 1, email: 1 },
        {
          unique: true,
          name: PENDING_INVITATION_UNIQUE_INDEX,
          partialFilterExpression: { status: OrganizationInvitationStatus.PENDING },
        }
      );
    }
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
  const revokeDuplicates = process.argv.includes('--revoke-duplicates');
  mongoose
    .connect(uri, { autoIndex: false })
    .then(() => migrateOrganizationInvitationPendingUniqueIndex({ apply, revokeDuplicates }))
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
