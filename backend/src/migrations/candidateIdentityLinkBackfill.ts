/**
 * QA-BL-046/047 (QA-6B) operator report for EmployerCandidate.linkedUserId
 * (docs/design/candidate-identity-linking.md section 13.3).
 *
 * QA-6C (approved rule): a candidate record is NEVER linked to an account from an email match alone. The data model
 * holds no other proof of ownership for unlinked records (public assessment sessions are token-based and record no
 * user id; the only user-bound evidence is the link written by the token claim itself), so this script is
 * REPORT-ONLY: it writes nothing, and `--apply` is refused. Linking happens only through the invitation-token claim
 * flow (CandidateIdentityLinkService.claimByInvitationToken, linkMethod "invitation_token").
 *
 * Why the report still matters: the candidate portal shows an UNLINKED record by email only when its first invitation
 * is at or after the user's emailVerifiedAt (rule b). EmailVerificationService.backfillLegacyUsersAsVerified stamped
 * emailVerifiedAt at backfill time, so legacy users' older records stay hidden until they claim them. The report lists
 * those records so operators can re-send invitation links (or support can explain the claim flow).
 *
 * Scans ACTIVE, non-anonymized candidate records without a link and classifies each:
 *  - emailMatch: exactly one active, verified, non-deleted user has the record's email, created BEFORE the record's
 *    first invitation (sentAt, else the invitation's createdAt; the record's createdAt when it has no invitation), and
 *    holding no other linked record in the same organization. Reported, NOT linked: an email match is not proof.
 *  - ambiguous: a user has the address but is unverified, inactive or deleted, was created at or after the first
 *    invitation (a possible new holder of a recycled address), or already holds a link in that organization.
 *  - noAccount: nobody has the address.
 * No document, index or audit event is ever written.
 *
 * QA-BL-453 (QA-6C2, approved option b: recruiters re-send invitation links): for every email-matched record the report
 * also says whether its owner can claim it today or needs a reissued invitation (`emailMatchInvitations`):
 *  - live_invitation: an invitation whose link still claims (active or accepted, not expired) — the owner claims with
 *    the link already sent;
 *  - reissue_needed: no claimable link, but an expired or revoked invitation the recruiter can regenerate
 *    (POST .../applications/:applicationId/interview-invitation/regenerate) — `applicationIds` says where;
 *  - reissue_unavailable: only accepted (already started) invitations whose link expired — regenerating would reopen
 *    the assessment, so it is refused; no claim path exists today (QA-BL-471);
 *  - no_invitation: the record was never invited — a recruiter must create an invitation.
 * Lazy expiry is evaluated in memory only (an `active` invitation past `expiresAt` counts as expired); nothing is saved.
 *
 * Usage:
 *   node dist/migrations/candidateIdentityLinkBackfill.js            (report)
 * Reads the connection string from MONGODB_URI. Safe to re-run.
 */
import mongoose, { Types } from 'mongoose';
import EmployerCandidate from '../models/EmployerCandidate.model';
import EmployerInterviewInvitation from '../models/EmployerInterviewInvitation.model';
import { User } from '../models/user.model';
import { EmployerCandidateStatus } from '../constants/employerCandidate';
import { EmployerInterviewInvitationStatus } from '../constants/employerInterviewInvitation';

/** Rows listed individually in the report (counts are always complete). */
const MAX_LISTED_ROWS = 500;

export type CandidateLinkBackfillAmbiguity =
  | 'user_not_verified'
  | 'user_inactive_or_deleted'
  | 'user_created_after_first_invitation'
  | 'user_already_linked_in_organization';

/** QA-BL-453: how the owner of an email-matched record can claim it. */
export type CandidateClaimInvitationState = 'live_invitation' | 'reissue_needed' | 'reissue_unavailable' | 'no_invitation';

export interface CandidateClaimInvitationRow {
  /** Candidate record id. */
  id: string;
  organizationId: string;
  state: CandidateClaimInvitationState;
  /** Applications whose invitation can be regenerated (reissue_needed) or that hold the live invitation (live_invitation). */
  applicationIds: string[];
  /** Latest expiry among the live invitations (live_invitation only). */
  liveUntil?: string;
}

export interface CandidateIdentityLinkBackfillReport {
  /** Always true (QA-6C): the script never writes. */
  reportOnly: true;
  scanned: number;
  /** Records whose email matches one eligible account — reported only, never linked on that evidence. */
  emailMatches: number;
  ambiguous: number;
  noAccount: number;
  ambiguousRows: Array<{ id: string; organizationId: string; reason: CandidateLinkBackfillAmbiguity }>;
  emailMatchIds: string[];
  /** QA-BL-453: per email-matched record, whether a live invitation exists or a reissue is needed. */
  emailMatchInvitations: CandidateClaimInvitationRow[];
  invitationSummary: Record<CandidateClaimInvitationState, number>;
  actions: string[];
}

export const CANDIDATE_LINK_APPLY_REFUSED =
  'candidateIdentityLinkBackfill is report-only: a candidate record is never linked from an email match alone. Linking happens only through the invitation-token claim flow.';

export async function migrateCandidateIdentityLinks(options: { apply?: boolean } = {}): Promise<CandidateIdentityLinkBackfillReport> {
  if (options.apply === true) throw new Error(CANDIDATE_LINK_APPLY_REFUSED);

  const rows = await EmployerCandidate.find({
    status: EmployerCandidateStatus.ACTIVE,
    linkedUserId: { $exists: false },
    anonymizedAt: { $exists: false },
  })
    .select('organizationId email createdAt')
    .sort({ _id: 1 })
    .lean();

  const report: CandidateIdentityLinkBackfillReport = {
    reportOnly: true,
    scanned: rows.length,
    emailMatches: 0,
    ambiguous: 0,
    noAccount: 0,
    ambiguousRows: [],
    emailMatchIds: [],
    emailMatchInvitations: [],
    invitationSummary: { live_invitation: 0, reissue_needed: 0, reissue_unavailable: 0, no_invitation: 0 },
    actions: [],
  };
  if (rows.length === 0) {
    report.actions.push('nothing to do');
    return report;
  }

  const emails = Array.from(new Set(rows.map((r) => r.email)));
  const users = await User.find({ email: { $in: emails } })
    .select('email isVerified isActive isDeleted createdAt')
    .lean();
  const usersByEmail = new Map<string, typeof users>();
  for (const user of users) {
    const list = usersByEmail.get(user.email) ?? [];
    list.push(user);
    usersByEmail.set(user.email, list);
  }

  const invitations = await EmployerInterviewInvitation.find({ candidateId: { $in: rows.map((r) => r._id) } })
    .select('organizationId candidateId applicationId status expiresAt sentAt createdAt')
    .sort({ _id: 1 })
    .lean();
  const firstInvitedAt = new Map<string, number>();
  const invitationsByRecord = new Map<string, typeof invitations>();
  for (const invitation of invitations) {
    const key = `${invitation.organizationId.toString()}:${invitation.candidateId.toString()}`;
    const list = invitationsByRecord.get(key) ?? [];
    list.push(invitation);
    invitationsByRecord.set(key, list);
    const at = new Date(invitation.sentAt ?? invitation.createdAt).getTime();
    const previous = firstInvitedAt.get(key);
    if (previous === undefined || at < previous) firstInvitedAt.set(key, at);
  }

  const existingLinks = await EmployerCandidate.find({ linkedUserId: { $in: users.map((u) => u._id) } })
    .select('organizationId linkedUserId')
    .lean();
  const linkedPairs = new Set(existingLinks.map((c) => `${c.organizationId.toString()}:${String(c.linkedUserId)}`));

  const emailMatches: Types.ObjectId[] = [];
  const ambiguous = (row: (typeof rows)[number], reason: CandidateLinkBackfillAmbiguity) => {
    report.ambiguous += 1;
    if (report.ambiguousRows.length < MAX_LISTED_ROWS) {
      report.ambiguousRows.push({ id: String(row._id), organizationId: String(row.organizationId), reason });
    }
  };

  for (const row of rows) {
    const holders = usersByEmail.get(row.email) ?? [];
    if (holders.length === 0) {
      report.noAccount += 1;
      continue;
    }
    // The email index is unique, so there is at most one holder; anything else is treated as ambiguous.
    const user = holders[0];
    const first = firstInvitedAt.get(`${row.organizationId.toString()}:${row._id.toString()}`) ?? new Date(row.createdAt).getTime();
    if (holders.length !== 1 || user.isDeleted === true || user.isActive === false) {
      ambiguous(row, 'user_inactive_or_deleted');
    } else if (user.isVerified !== true) {
      ambiguous(row, 'user_not_verified');
    } else if (!user.createdAt || !(new Date(user.createdAt).getTime() < first)) {
      ambiguous(row, 'user_created_after_first_invitation');
    } else if (linkedPairs.has(`${row.organizationId.toString()}:${user._id.toString()}`)) {
      ambiguous(row, 'user_already_linked_in_organization');
    } else {
      linkedPairs.add(`${row.organizationId.toString()}:${user._id.toString()}`);
      emailMatches.push(row._id as Types.ObjectId);
    }
  }

  report.emailMatches = emailMatches.length;
  report.emailMatchIds = emailMatches.slice(0, MAX_LISTED_ROWS).map((candidateId) => candidateId.toString());

  // QA-BL-453: can the owner claim each email-matched record today, or must a recruiter reissue its invitation?
  const rowsById = new Map(rows.map((r) => [String(r._id), r]));
  const now = Date.now();
  for (const candidateId of emailMatches) {
    const row = rowsById.get(candidateId.toString())!;
    const list = invitationsByRecord.get(`${row.organizationId.toString()}:${row._id.toString()}`) ?? [];
    const expired = (inv: (typeof list)[number]) => new Date(inv.expiresAt).getTime() <= now;
    const live = list.filter(
      (inv) => (inv.status === EmployerInterviewInvitationStatus.ACTIVE || inv.status === EmployerInterviewInvitationStatus.ACCEPTED) && !expired(inv)
    );
    const reissuable = list.filter(
      (inv) =>
        inv.status === EmployerInterviewInvitationStatus.EXPIRED ||
        inv.status === EmployerInterviewInvitationStatus.REVOKED ||
        (inv.status === EmployerInterviewInvitationStatus.ACTIVE && expired(inv))
    );
    let entry: CandidateClaimInvitationRow;
    const appIds = (items: typeof list) => Array.from(new Set(items.map((inv) => String(inv.applicationId)))).sort();
    if (live.length > 0) {
      const liveUntil = new Date(Math.max(...live.map((inv) => new Date(inv.expiresAt).getTime()))).toISOString();
      entry = { id: String(row._id), organizationId: String(row.organizationId), state: 'live_invitation', applicationIds: appIds(live), liveUntil };
    } else if (reissuable.length > 0) {
      entry = { id: String(row._id), organizationId: String(row.organizationId), state: 'reissue_needed', applicationIds: appIds(reissuable) };
    } else if (list.length > 0) {
      entry = { id: String(row._id), organizationId: String(row.organizationId), state: 'reissue_unavailable', applicationIds: [] };
    } else {
      entry = { id: String(row._id), organizationId: String(row.organizationId), state: 'no_invitation', applicationIds: [] };
    }
    report.invitationSummary[entry.state] += 1;
    if (report.emailMatchInvitations.length < MAX_LISTED_ROWS) report.emailMatchInvitations.push(entry);
  }
  if (emailMatches.length > 0) {
    report.actions.push(
      `report ${emailMatches.length} unlinked candidate record(s) whose email matches an eligible account: NOT linked (email alone is not proof of ownership); the owner links them by claiming an invitation link`
    );
  }
  const summary = report.invitationSummary;
  if (summary.live_invitation > 0) {
    report.actions.push(`${summary.live_invitation} email-matched record(s) have a live invitation: the owner can claim with the link already sent`);
  }
  if (summary.reissue_needed > 0) {
    report.actions.push(
      `${summary.reissue_needed} email-matched record(s) need a reissued invitation: recruiters regenerate the invitation for the listed applicationIds (the new link claims only for the signed-in, verified owner of the address)`
    );
  }
  if (summary.reissue_unavailable > 0) {
    report.actions.push(`${summary.reissue_unavailable} email-matched record(s) have only accepted, expired invitations: no reissue path today (QA-BL-471)`);
  }
  if (summary.no_invitation > 0) report.actions.push(`${summary.no_invitation} email-matched record(s) were never invited: a recruiter must create an invitation`);
  if (report.ambiguous > 0) report.actions.push(`report ${report.ambiguous} ambiguous candidate record(s) (claimable only through an invitation link)`);
  if (report.noAccount > 0) report.actions.push(`report ${report.noAccount} candidate record(s) with no matching account`);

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
  if (process.argv.includes('--apply')) {
    console.error(CANDIDATE_LINK_APPLY_REFUSED);
    process.exit(1);
  }
  mongoose
    .connect(uri, { autoIndex: false })
    .then(() => migrateCandidateIdentityLinks())
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      console.log('Report only: no record was changed.');
    })
    .catch((error) => {
      console.error('Migration failed:', error);
      process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
}
