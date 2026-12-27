/**
 * QA-BL-128 backfill for employer_candidates.anonymizedAt.
 *
 * Candidates anonymized before Phase 2D carry only placeholder values (name "Deleted Candidate", email
 * `deleted.<id>@deleted.inv` or `@deleted.invalid`); the explicit `anonymizedAt` state did not exist. Until this runs,
 * isAnonymizedCandidate treats such a row as anonymized only when it carries the FULL legacy evidence (see
 * legacyAnonymizationEvidenceGaps); this migration makes that state explicit.
 *
 * Scans rows WITHOUT anonymizedAt whose email is on a reserved placeholder domain and classifies each:
 *  - backfill: the email is exactly the placeholder for the row's own id, the name is the placeholder name and every
 *    always-cleared personal field (phone, notes, linkedin/portfolio/github URLs, tags) is empty. With --apply,
 *    anonymizedAt is set to the completion time of the row's 'candidate_anonymized' privacy audit if one exists,
 *    otherwise to the row's updatedAt (the anonymizing save), otherwise to now. The write is conditional on the row
 *    still lacking anonymizedAt and still having the same email, so a concurrent change is never overwritten.
 *  - ambiguous: anything else (placeholder-looking email but real-looking data, or another row's placeholder). Never
 *    changed; reported with the reasons, for manual review (re-run candidate privacy deletion if it should be
 *    anonymized, or correct the email if it is a real record).
 * Rows that already have anonymizedAt are not touched, so the migration is idempotent. No row is deleted and no
 * other field is written. There is no abort condition: ambiguous rows are skipped and reported, not fatal.
 *
 * Usage:
 *   node dist/migrations/candidateAnonymizationStateBackfill.js            (dry run, default)
 *   node dist/migrations/candidateAnonymizationStateBackfill.js --apply
 * Reads the connection string from MONGODB_URI. Safe to re-run.
 */
import mongoose, { Types } from 'mongoose';
import EmployerCandidate from '../models/EmployerCandidate.model';
import { PrivacyActionAudit } from '../models/PrivacyActionAudit.model';
import { legacyAnonymizationEvidenceGaps } from '../services/CandidateAnonymizationService';

/** Rows listed individually in the report (counts are always complete). */
const MAX_LISTED_ROWS = 500;
const RESERVED_DOMAIN_EMAIL = /@deleted\.inv(alid)?$/i;

export interface CandidateAnonymizationBackfillReport {
  apply: boolean;
  scanned: number;
  backfillCandidates: number;
  /** Rows written by this run (apply only; 0 in a dry run). */
  backfilled: number;
  /** Of the backfill candidates, how many have a 'candidate_anonymized' privacy audit row (corroborating evidence). */
  withPrivacyAudit: number;
  ambiguous: number;
  ambiguousRows: Array<{ id: string; organizationId: string; reasons: string[] }>;
  backfillIds: string[];
  actions: string[];
}

export async function migrateCandidateAnonymizationState(options: { apply?: boolean } = {}): Promise<CandidateAnonymizationBackfillReport> {
  const apply = options.apply === true;
  const collection = EmployerCandidate.collection;

  const rows = await collection
    .find(
      { anonymizedAt: { $exists: false }, email: { $regex: RESERVED_DOMAIN_EMAIL } },
      {
        projection: {
          organizationId: 1,
          email: 1,
          firstName: 1,
          lastName: 1,
          phone: 1,
          notes: 1,
          linkedinUrl: 1,
          portfolioUrl: 1,
          githubUrl: 1,
          tags: 1,
          updatedAt: 1,
        },
      }
    )
    .toArray();

  const report: CandidateAnonymizationBackfillReport = {
    apply,
    scanned: rows.length,
    backfillCandidates: 0,
    backfilled: 0,
    withPrivacyAudit: 0,
    ambiguous: 0,
    ambiguousRows: [],
    backfillIds: [],
    actions: [],
  };

  const backfill: typeof rows = [];
  for (const row of rows) {
    const gaps = legacyAnonymizationEvidenceGaps(row as never);
    if (gaps.length === 0) {
      backfill.push(row);
    } else {
      report.ambiguous += 1;
      if (report.ambiguousRows.length < MAX_LISTED_ROWS) {
        report.ambiguousRows.push({ id: String(row._id), organizationId: String(row.organizationId), reasons: gaps });
      }
    }
  }
  report.backfillCandidates = backfill.length;
  report.backfillIds = backfill.slice(0, MAX_LISTED_ROWS).map((row) => String(row._id));

  const audits = backfill.length
    ? await PrivacyActionAudit.collection
        .find(
          { action: 'candidate_anonymized', candidateId: { $in: backfill.map((row) => row._id as Types.ObjectId) } },
          { projection: { candidateId: 1, completedAt: 1, requestedAt: 1, status: 1 } }
        )
        .sort({ requestedAt: 1 })
        .toArray()
    : [];
  const auditTime = new Map<string, Date>();
  for (const audit of audits) {
    const key = String(audit.candidateId);
    // The earliest audit that reached a terminal anonymized state wins; any audit row still corroborates.
    if (!auditTime.has(key) && (audit.status === 'completed' || audit.status === 'partial') && audit.completedAt) {
      auditTime.set(key, audit.completedAt as Date);
    }
  }
  const audited = new Set(audits.map((a) => String(a.candidateId)));
  report.withPrivacyAudit = backfill.filter((row) => audited.has(String(row._id))).length;

  if (backfill.length > 0) {
    report.actions.push(`set anonymizedAt on ${backfill.length} candidate(s) carrying full legacy anonymization evidence`);
  }
  if (report.ambiguous > 0) {
    report.actions.push(`skip ${report.ambiguous} ambiguous candidate(s) with a placeholder-domain email but no full evidence (manual review)`);
  }

  if (apply) {
    for (const row of backfill) {
      const at = auditTime.get(String(row._id)) ?? (row.updatedAt instanceof Date ? row.updatedAt : new Date());
      // eslint-disable-next-line no-await-in-loop
      const result = await collection.updateOne({ _id: row._id, anonymizedAt: { $exists: false }, email: row.email }, { $set: { anonymizedAt: at } });
      report.backfilled += result.modifiedCount;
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
  mongoose
    .connect(uri, { autoIndex: false })
    .then(() => migrateCandidateAnonymizationState({ apply }))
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
