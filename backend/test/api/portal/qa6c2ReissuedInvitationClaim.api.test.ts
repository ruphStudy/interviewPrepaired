/**
 * QA-6C2 — QA-BL-453 (approved: preserve secure candidate claiming through REISSUED invitations; never link by email).
 *  - A recruiter can reissue (regenerate) the invitation of a candidate whose invitation expired; the reissued link
 *    carries a fresh token, the old token can no longer claim, and claiming with the new token links the record only
 *    for a signed-in, verified account whose email matches (the QA-6B claim rules).
 *  - QA-BL-470: the reissued invitation is bound to the candidate record's CURRENT email (an address corrected by the
 *    employer after the first invitation), not the address of the original invitation.
 *  - The report-only backfill lists, for each email-matched unlinked record, whether a live invitation exists or a
 *    reissue is needed, and still never links.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import crypto from 'crypto';
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createOrganization, createUser, createUserWithToken, testEmail } from '../helpers/factories';
import { captureEmails, EmailSink, extractLinkToken } from '../helpers/emailSink';
import { createEmployer, invitedApplication, pub, staff, startHiringAIMock } from '../assessments/fixtures';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import EmployerInterviewInvitation from '../../../src/models/EmployerInterviewInvitation.model';
import { AuthSecurityEvent } from '../../../src/models/AuthSecurityEvent.model';
import { User } from '../../../src/models/user.model';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { EmployerInterviewInvitationStatus } from '../../../src/constants/employerInterviewInvitation';
import { CANDIDATE_LINK_REFUSED_MESSAGE } from '../../../src/services/CandidateIdentityLinkService';
import { migrateCandidateIdentityLinks } from '../../../src/migrations/candidateIdentityLinkBackfill';

let ai: Awaited<ReturnType<typeof startHiringAIMock>>;
let mail: EmailSink;
beforeAll(async () => {
  ai = await startHiringAIMock();
});
afterAll(async () => ai.restore());
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

const DAY = 24 * 60 * 60 * 1000;
const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
const claim = (token: string, inviteToken: string) => api().post('/api/v1/candidate-portal/links/claim').set(authHeader(token)).send({ token: inviteToken });
const linkOf = async (candidateId: unknown) => EmployerCandidate.findById(candidateId).select('linkedUserId linkMethod email').lean();
function expectRefused(res: { status: number; body: Record<string, unknown> }) {
  expect(res.status).toBe(409);
  expect(res.body).toMatchObject({ code: 'CANDIDATE_LINK_REFUSED', message: CANDIDATE_LINK_REFUSED_MESSAGE });
}
const expireInvitation = (applicationId: string) =>
  EmployerInterviewInvitation.updateOne({ applicationId: new Types.ObjectId(applicationId) }, { $set: { expiresAt: new Date(Date.now() - DAY) } });

describe('QA-BL-453 (QA-6C2) — secure claiming through a reissued invitation', () => {
  it('[TC-QA6C2-POL-030] QA-BL-453: a recruiter reissues an expired invitation with a fresh token; the old token no longer claims; the new one links only for the signed-in, verified owner of the address', async () => {
    const employer = await createEmployer('QA Reissue Employer');
    const recruiter = await staff(employer, OrganizationMemberRole.RECRUITER);
    const email = testEmail('q6c2-reissue');
    const app = await invitedApplication(employer, mail, { email });
    const owner = await createUserWithToken({ label: 'q6c2-owner', email });
    await expireInvitation(app.applicationId);

    // The expired link cannot claim; nothing was linked by the email match alone.
    expectRefused(await claim(owner.token, app.token));
    expect((await linkOf(app.candidate._id))!.linkedUserId).toBeUndefined();

    mail.clear();
    const reissued = await api().post(`${app.appBase}/interview-invitation/regenerate`).set(authHeader(recruiter.token)).send({});
    expect(reissued.status).toBe(200);
    expect(reissued.body.data.invitation).toMatchObject({ status: 'active', invitedEmail: email });
    const fresh = extractLinkToken(mail.latestTo(email), 'interview-invite');
    expect(fresh).not.toBe(app.token);
    expect((await EmployerInterviewInvitation.findOne({ applicationId: app.applicationId }).lean())!.tokenHash).toBe(sha256(fresh));
    // Reissuing links nothing either.
    expect((await linkOf(app.candidate._id))!.linkedUserId).toBeUndefined();

    // The old token is dead for claiming and for the public flow.
    expectRefused(await claim(owner.token, app.token));
    expect((await api().get(pub(app.token))).status).toBe(404);

    // The new token: refused for an unverified matching account, a verified account with another email, a signed-out caller.
    // An unverified matching account is stopped before the claim by the portal's verified-email gate (403).
    await User.updateOne({ _id: owner.user._id }, { $set: { isVerified: false } });
    expect((await claim(owner.token, fresh)).status).toBe(403);
    await User.updateOne({ _id: owner.user._id }, { $set: { isVerified: true } });
    const stranger = await createUserWithToken({ label: 'q6c2-stranger' });
    expectRefused(await claim(stranger.token, fresh));
    expect((await api().post('/api/v1/candidate-portal/links/claim').send({ token: fresh })).status).toBe(401);
    expect((await linkOf(app.candidate._id))!.linkedUserId).toBeUndefined();

    const ok = await claim(owner.token, fresh);
    expect(ok.status).toBe(200);
    expect(ok.body.data).toEqual({ linked: true, alreadyLinked: false });
    const link = await linkOf(app.candidate._id);
    expect(String(link!.linkedUserId)).toBe(String(owner.user._id));
    expect(link!.linkMethod).toBe('invitation_token');
    expect(await AuthSecurityEvent.countDocuments({ userId: owner.user._id, eventType: 'candidate_record_linked' })).toBe(1);
  });

  it('[TC-QA6C2-POL-031] QA-BL-470: after the employer corrects the candidate email, the reissued invitation goes to and is bound to the CURRENT address; the old address can claim with neither token', async () => {
    const employer = await createEmployer('QA Reissue Corrected Employer');
    const oldEmail = testEmail('q6c2-old-address');
    const app = await invitedApplication(employer, mail, { email: oldEmail });
    const oldHolder = await createUserWithToken({ label: 'q6c2-old-holder', email: oldEmail });
    await expireInvitation(app.applicationId);

    const newEmail = testEmail('q6c2-new-address');
    const edit = await api().put(`${employer.base}/candidates/${app.candidate._id}`).set(authHeader(employer.ownerToken)).send({ email: newEmail });
    expect(edit.status).toBe(200);
    mail.clear();
    const reissued = await api().post(`${app.appBase}/interview-invitation/regenerate`).set(authHeader(employer.ownerToken)).send({});
    expect(reissued.status).toBe(200);
    expect(reissued.body.data.invitation.invitedEmail).toBe(newEmail);
    expect(mail.to(oldEmail)).toHaveLength(0);
    const fresh = extractLinkToken(mail.latestTo(newEmail), 'interview-invite');
    expect((await EmployerInterviewInvitation.findOne({ applicationId: app.applicationId }).lean())!.invitedEmail).toBe(newEmail);

    expectRefused(await claim(oldHolder.token, app.token));
    expectRefused(await claim(oldHolder.token, fresh));
    const newHolder = await createUserWithToken({ label: 'q6c2-new-holder', email: newEmail });
    expect((await claim(newHolder.token, fresh)).status).toBe(200);
    expect(String((await linkOf(app.candidate._id))!.linkedUserId)).toBe(String(newHolder.user._id));
  });
});

describe('QA-BL-453 (QA-6C2) — the report-only backfill says whom to re-invite', () => {
  async function legacyOwner(label: string) {
    const user = await createUser({ label });
    await User.collection.updateOne({ _id: user._id }, { $set: { createdAt: new Date(Date.now() - 60 * DAY), emailVerifiedAt: new Date() } });
    return user;
  }

  async function record(email: string, invitations: Array<{ status: EmployerInterviewInvitationStatus; expiresInDays: number }>) {
    const { organization, ownerMember } = await createOrganization();
    const candidate = await EmployerCandidate.create({ organizationId: organization._id, firstName: 'Legacy', lastName: 'Candidate', email, createdByMembershipId: ownerMember._id });
    const applicationIds: string[] = [];
    for (const inv of invitations) {
      const applicationId = new Types.ObjectId();
      applicationIds.push(applicationId.toString());
      // eslint-disable-next-line no-await-in-loop
      await EmployerInterviewInvitation.create({
        organizationId: organization._id,
        applicationId,
        jobId: new Types.ObjectId(),
        candidateId: candidate._id,
        blueprintId: new Types.ObjectId(),
        rubricId: new Types.ObjectId(),
        status: inv.status,
        tokenHash: sha256(new Types.ObjectId().toString()),
        expiresAt: new Date(Date.now() + inv.expiresInDays * DAY),
        invitedEmail: email,
        createdByMembershipId: ownerMember._id,
        sentAt: new Date(Date.now() - 30 * DAY),
      });
    }
    return { id: candidate._id.toString(), organizationId: organization._id.toString(), applicationIds };
  }

  it('[TC-QA6C2-POL-032] QA-BL-453: each email-matched record is reported as live_invitation, reissue_needed (with the applications to regenerate), reissue_unavailable or no_invitation; nothing is written or linked and the report repeats identically', async () => {
    const S = EmployerInterviewInvitationStatus;
    const live = await record((await legacyOwner('q6c2-bf-live')).email, [{ status: S.ACTIVE, expiresInDays: 3 }, { status: S.EXPIRED, expiresInDays: -5 }]);
    const lazilyExpired = await record((await legacyOwner('q6c2-bf-lazy')).email, [{ status: S.ACTIVE, expiresInDays: -1 }]);
    const revoked = await record((await legacyOwner('q6c2-bf-revoked')).email, [{ status: S.REVOKED, expiresInDays: 2 }, { status: S.ACCEPTED, expiresInDays: -9 }]);
    const acceptedOnly = await record((await legacyOwner('q6c2-bf-accepted')).email, [{ status: S.ACCEPTED, expiresInDays: -9 }]);
    const acceptedLive = await record((await legacyOwner('q6c2-bf-accepted-live')).email, [{ status: S.ACCEPTED, expiresInDays: 4 }]);
    const never = await record((await legacyOwner('q6c2-bf-never')).email, []);

    const before = JSON.stringify(await EmployerCandidate.collection.find({}).sort({ _id: 1 }).toArray());
    const invitationsBefore = JSON.stringify(await EmployerInterviewInvitation.collection.find({}).sort({ _id: 1 }).toArray());
    const report = await migrateCandidateIdentityLinks();
    const byId = Object.fromEntries(report.emailMatchInvitations.map((r) => [r.id, r]));

    expect(byId[live.id]).toMatchObject({ state: 'live_invitation', organizationId: live.organizationId, applicationIds: [live.applicationIds[0]] });
    expect(byId[live.id].liveUntil).toEqual(expect.any(String));
    expect(byId[acceptedLive.id]).toMatchObject({ state: 'live_invitation', applicationIds: acceptedLive.applicationIds });
    expect(byId[lazilyExpired.id]).toEqual({ id: lazilyExpired.id, organizationId: lazilyExpired.organizationId, state: 'reissue_needed', applicationIds: lazilyExpired.applicationIds });
    expect(byId[revoked.id]).toMatchObject({ state: 'reissue_needed', applicationIds: [revoked.applicationIds[0]] });
    expect(byId[acceptedOnly.id]).toMatchObject({ state: 'reissue_unavailable', applicationIds: [] });
    expect(byId[never.id]).toMatchObject({ state: 'no_invitation', applicationIds: [] });
    for (const r of [live, lazilyExpired, revoked, acceptedOnly, acceptedLive, never]) expect(report.emailMatchIds).toContain(r.id);
    expect(report.invitationSummary.live_invitation).toBeGreaterThanOrEqual(2);
    expect(report.invitationSummary.reissue_needed).toBeGreaterThanOrEqual(2);
    expect(report.actions.join(' ')).toMatch(/need a reissued invitation: recruiters regenerate the invitation for the listed applicationIds/);
    expect(report.actions.join(' ')).toMatch(/NOT linked \(email alone is not proof of ownership\)/);

    // Report-only: no link, no lazy-expiry write, byte-identical documents; repeatable.
    expect(JSON.stringify(await EmployerCandidate.collection.find({}).sort({ _id: 1 }).toArray())).toBe(before);
    expect(JSON.stringify(await EmployerInterviewInvitation.collection.find({}).sort({ _id: 1 }).toArray())).toBe(invitationsBefore);
    expect(await EmployerCandidate.countDocuments({ _id: { $in: [live.id, lazilyExpired.id, revoked.id, acceptedOnly.id, acceptedLive.id, never.id] }, linkedUserId: { $exists: true } })).toBe(0);
    expect(await migrateCandidateIdentityLinks()).toEqual(report);
  });
});
