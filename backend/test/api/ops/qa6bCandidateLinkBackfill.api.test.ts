/**
 * QA-6B — QA-BL-046/047 operator backfill (src/migrations/candidateIdentityLinkBackfill.ts,
 * docs/design/candidate-identity-linking.md section 13.3).
 *
 * QA-6C (approved rule "never create candidate links solely from an email match"): the script is now REPORT-ONLY.
 * It still classifies records (email match / ambiguous with reason / no account) but never links, and --apply is
 * refused before any read or write. Assertions changed in QA-6C: LNK-030 (report shape: reportOnly/emailMatches/
 * emailMatchIds instead of apply/linkable/linkableIds/linked), LNK-031 (was "--apply links the unambiguous record";
 * now "--apply is refused and nothing is linked") and LNK-032 (runs the report instead of --apply; zero backfill links).
 */
import { Types } from 'mongoose';
import { createOrganization, createUser, testEmail } from '../helpers/factories';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import EmployerInterviewInvitation from '../../../src/models/EmployerInterviewInvitation.model';
import { AuthSecurityEvent } from '../../../src/models/AuthSecurityEvent.model';
import { User } from '../../../src/models/user.model';
import { EmployerInterviewInvitationStatus } from '../../../src/constants/employerInterviewInvitation';
import { EmployerCandidateStatus } from '../../../src/constants/employerCandidate';
import { CANDIDATE_LINK_APPLY_REFUSED, migrateCandidateIdentityLinks } from '../../../src/migrations/candidateIdentityLinkBackfill';

const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

async function recordWithInvitation(email: string, firstInvitedAt: Date, extra: Record<string, unknown> = {}) {
  const { organization, ownerMember } = await createOrganization();
  const candidate = await EmployerCandidate.create({
    organizationId: organization._id,
    firstName: 'Legacy',
    lastName: 'Candidate',
    email,
    createdByMembershipId: ownerMember._id,
    ...extra,
  });
  await EmployerInterviewInvitation.create({
    organizationId: organization._id,
    applicationId: new Types.ObjectId(),
    jobId: new Types.ObjectId(),
    candidateId: candidate._id,
    blueprintId: new Types.ObjectId(),
    rubricId: new Types.ObjectId(),
    status: EmployerInterviewInvitationStatus.ACCEPTED,
    tokenHash: new Types.ObjectId().toString() + new Types.ObjectId().toString(),
    expiresAt: new Date(firstInvitedAt.getTime() + 7 * DAY),
    invitedEmail: email,
    createdByMembershipId: ownerMember._id,
    sentAt: firstInvitedAt,
  });
  return { organization, ownerMember, candidate };
}

/** A legacy user: account created `createdDaysAgo`, emailVerifiedAt stamped "now" by the old verification backfill. */
async function legacyUser(label: string, createdDaysAgo: number, overrides: Record<string, unknown> = {}) {
  const user = await createUser({ label });
  await User.collection.updateOne({ _id: user._id }, { $set: { createdAt: ago(createdDaysAgo), emailVerifiedAt: new Date(), ...overrides } });
  return user;
}

const snapshot = async () => JSON.stringify(await EmployerCandidate.collection.find({}).sort({ _id: 1 }).toArray());

describe('QA-BL-046/047 candidate identity link backfill', () => {
  let linkableId: string;
  let linkableUserId: string;
  const ambiguousIds: Record<string, string> = {};
  let noAccountId: string;

  beforeAll(async () => {
    // Unambiguous: the account existed (30 days) before the record's first invitation (10 days ago).
    const owner = await legacyUser('bf-owner', 30);
    linkableUserId = String(owner._id);
    linkableId = String((await recordWithInvitation(owner.email, ago(10))).candidate._id);

    // Ambiguous: account created AFTER the first invitation (possible new holder of a recycled address).
    const newHolder = await legacyUser('bf-new-holder', 1);
    ambiguousIds.createdAfter = String((await recordWithInvitation(newHolder.email, ago(10))).candidate._id);
    // Ambiguous: unverified, deleted, inactive.
    const unverified = await legacyUser('bf-unverified', 30, { isVerified: false });
    ambiguousIds.unverified = String((await recordWithInvitation(unverified.email, ago(10))).candidate._id);
    const deleted = await legacyUser('bf-deleted', 30, { isDeleted: true });
    ambiguousIds.deleted = String((await recordWithInvitation(deleted.email, ago(10))).candidate._id);
    const inactive = await legacyUser('bf-inactive', 30, { isActive: false });
    ambiguousIds.inactive = String((await recordWithInvitation(inactive.email, ago(10))).candidate._id);
    // Ambiguous: the account already holds a linked record in the same organization.
    const holder = await legacyUser('bf-holder', 30);
    const held = await recordWithInvitation(holder.email, ago(10));
    await EmployerCandidate.create({
      organizationId: held.organization._id,
      firstName: 'Already',
      lastName: 'Linked',
      email: testEmail('bf-holder-old'),
      createdByMembershipId: held.ownerMember._id,
      linkedUserId: holder._id,
      linkedAt: ago(2),
      linkMethod: 'invitation_token',
    });
    ambiguousIds.alreadyLinked = String(held.candidate._id);

    // No account at all; and records the backfill never scans (archived, anonymized).
    noAccountId = String((await recordWithInvitation(testEmail('bf-nobody'), ago(10))).candidate._id);
    const archivedOwner = await legacyUser('bf-archived', 30);
    await recordWithInvitation(archivedOwner.email, ago(10), { status: EmployerCandidateStatus.ARCHIVED });
    const anonOwner = await legacyUser('bf-anon', 30);
    await recordWithInvitation(anonOwner.email, ago(10), { anonymizedAt: ago(1) });
  });

  it('[TC-QA6B-LNK-030] the report (default) lists the email-match, ambiguous and no-account records and changes nothing: no link, no audit event, documents byte-identical', async () => {
    const before = await snapshot();
    const eventsBefore = await AuthSecurityEvent.countDocuments({});
    const report = await migrateCandidateIdentityLinks();
    expect(report.reportOnly).toBe(true);
    expect(report.emailMatches).toBe(1);
    expect(report.emailMatchIds).toEqual([linkableId]);
    expect(report.actions.join(' ')).toMatch(/NOT linked \(email alone is not proof of ownership\)/);
    expect(report.ambiguous).toBe(5);
    expect(report.noAccount).toBe(1);
    expect(await snapshot()).toBe(before);
    expect(await AuthSecurityEvent.countDocuments({})).toBe(eventsBefore);
  });

  it('[TC-QA6B-LNK-031] [TC-QA6C-OPS-030] --apply is refused (QA-6C: never link on an email match alone): the email-matching record stays unlinked, no audit event, and the report is repeatable', async () => {
    const before = await snapshot();
    await expect(migrateCandidateIdentityLinks({ apply: true })).rejects.toThrow(CANDIDATE_LINK_APPLY_REFUSED);
    expect(await snapshot()).toBe(before);
    const record = await EmployerCandidate.findById(linkableId).lean();
    expect(record!.linkedUserId).toBeUndefined();
    expect(record!.linkMethod).toBeUndefined();
    expect(await AuthSecurityEvent.countDocuments({ eventType: 'candidate_record_linked', userId: new Types.ObjectId(linkableUserId) })).toBe(0);

    const first = await migrateCandidateIdentityLinks();
    const again = await migrateCandidateIdentityLinks();
    expect(again).toEqual(first);
    expect(await snapshot()).toBe(before);
  });

  it('[TC-QA6B-LNK-032] ambiguous and no-account records stay unlinked, each reported with its reason', async () => {
    const report = await migrateCandidateIdentityLinks();
    const reasons = Object.fromEntries(report.ambiguousRows.map((r) => [r.id, r.reason]));
    expect(reasons).toEqual({
      [ambiguousIds.createdAfter]: 'user_created_after_first_invitation',
      [ambiguousIds.unverified]: 'user_not_verified',
      [ambiguousIds.deleted]: 'user_inactive_or_deleted',
      [ambiguousIds.inactive]: 'user_inactive_or_deleted',
      [ambiguousIds.alreadyLinked]: 'user_already_linked_in_organization',
    });
    for (const id of [...Object.values(ambiguousIds), noAccountId]) {
      // eslint-disable-next-line no-await-in-loop
      expect((await EmployerCandidate.findById(id).lean())!.linkedUserId).toBeUndefined();
    }
    expect(await EmployerCandidate.countDocuments({ linkMethod: 'backfill' })).toBe(0);
  });
});
