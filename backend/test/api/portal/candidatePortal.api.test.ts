/**
 * Candidate portal linking: positive and negative controls for S1 (QA Phase 1), plus the Phase 1A remediation
 * scenarios — stale sessions, verification-token reuse across an email change, the full legitimate path, invitation
 * acceptance by an unverified look-alike account, and multi-employer isolation.
 * The three original S1 reproductions are in test/defects/s1CandidateLinking.defect.test.ts.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { api } from '../helpers/app';
import { createUserWithToken, createOrganization, createCandidate, createAssessmentInvitation, authHeader, testEmail, tokenFor, TEST_PASSWORD } from '../helpers/factories';
import { captureEmails, extractCode, extractLinkToken, EmailSink } from '../helpers/emailSink';
import { EmployerCandidateStatus } from '../../../src/constants/employerCandidate';
import { User } from '../../../src/models/user.model';
import OrganizationMember from '../../../src/models/OrganizationMember.model';
import crypto from 'crypto';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import EmployerInterviewInvitation from '../../../src/models/EmployerInterviewInvitation.model';
import { createHiringInterview } from '../intelligence/fixtures';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

const dashboardOf = (token: string) => api().get('/api/v1/candidate-portal/dashboard').set(authHeader(token));
const verifyByCode = (token: string, code: string) => api().post('/api/v1/auth/verify-email-code').set(authHeader(token)).send({ code });

/** An employer with an active candidate record and assessment for `email`. */
async function pipelineFor(email: string, employer = 'QA Employer', job = 'QA Role') {
  const { organization, ownerMember, owner } = await createOrganization({ name: employer });
  const candidate = await createCandidate(organization, ownerMember, { email });
  const { invitationId } = await createAssessmentInvitation(organization, ownerMember, candidate, job);
  return { organization, owner, invitationId };
}

/** Same as pipelineFor, but a real invitation chain with a known raw token (needed to claim it, QA-6B). */
async function claimablePipelineFor(email: string, employer: string, job: string) {
  const { organization, ownerMember } = await createOrganization({ name: employer });
  const fx = await createHiringInterview(organization, ownerMember, { jobTitle: job });
  const token = crypto.randomBytes(32).toString('base64url');
  await EmployerCandidate.updateOne({ _id: fx.candidateId }, { $set: { email } });
  await EmployerInterviewInvitation.updateOne(
    { _id: fx.invitationId },
    { $set: { invitedEmail: email, tokenHash: crypto.createHash('sha256').update(token).digest('hex') } }
  );
  return { invitationId: fx.invitationId, token };
}

describe('Candidate portal linking', () => {
  it('[TC-SEC-S1-003] a VERIFIED user whose email matches an active candidate record sees exactly that candidate\'s assessments', async () => {
    const candidateUser = await createUserWithToken({ label: 'real-candidate', isVerified: true });
    const { organization, ownerMember } = await createOrganization({ name: 'QA Hiring Co' });
    const candidate = await createCandidate(organization, ownerMember, { email: candidateUser.user.email });
    const { invitationId } = await createAssessmentInvitation(organization, ownerMember, candidate, 'QA Backend Engineer');

    const dashboard = await api().get('/api/v1/candidate-portal/dashboard').set(authHeader(candidateUser.token));
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.data.dashboards).toHaveLength(1);
    expect(dashboard.body.data.dashboards[0].organization.name).toBe('QA Hiring Co');

    const detail = await api().get(`/api/v1/candidate-portal/assessments/${invitationId}`).set(authHeader(candidateUser.token));
    expect(detail.status).toBe(200);
    expect(detail.body.data.assessment.job.title).toBe('QA Backend Engineer');
    expect(JSON.stringify(detail.body)).not.toMatch(/token|score/i);
  });

  it('[TC-SEC-S1-004] a user with a different email sees nothing and cannot open another candidate\'s assessment by id', async () => {
    const stranger = await createUserWithToken({ label: 'stranger' });
    const { organization, ownerMember } = await createOrganization();
    const candidate = await createCandidate(organization, ownerMember);
    const { invitationId } = await createAssessmentInvitation(organization, ownerMember, candidate);

    const dashboard = await api().get('/api/v1/candidate-portal/dashboard').set(authHeader(stranger.token));
    expect(dashboard.body.data.dashboards).toEqual([]);
    expect((await api().get(`/api/v1/candidate-portal/assessments/${invitationId}`).set(authHeader(stranger.token))).status).toBe(404);
  });

  it('[TC-SEC-S1-005] archived or inactive candidate records are never linked, even for a verified matching user', async () => {
    const user = await createUserWithToken({ label: 'archived-candidate' });
    const { organization, ownerMember } = await createOrganization();
    await createCandidate(organization, ownerMember, { email: user.user.email, status: EmployerCandidateStatus.ARCHIVED });
    const dashboard = await api().get('/api/v1/candidate-portal/dashboard').set(authHeader(user.token));
    expect(dashboard.body.data.dashboards).toEqual([]);
  });

  it('[TC-SEC-S1-007] a stale session cannot carry an old link: after an email change the same token is refused until the NEW address is verified, and the old address\'s records stay unlinked', async () => {
    const candidate = await createUserWithToken({ label: 's1-stale', isVerified: true });
    await pipelineFor(candidate.user.email, 'QA Old-Address Employer', 'QA Old-Address Role');
    const before = await dashboardOf(candidate.token);
    expect(before.status).toBe(200);
    expect(before.body.data.dashboards).toHaveLength(1);

    const newEmail = testEmail('s1-stale-new');
    expect((await api().put('/api/v1/auth/profile').set(authHeader(candidate.token)).send({ email: newEmail })).status).toBe(200);

    const stale = await dashboardOf(candidate.token); // same JWT, same session
    expect(stale.status).toBe(403);
    expect(stale.body.code).toBe('EMAIL_NOT_VERIFIED');
    expect(JSON.stringify(stale.body)).not.toContain('QA Old-Address');

    // Proving the new address restores access — but only to records for the new address (none), never the old ones.
    expect((await verifyByCode(candidate.token, extractCode(mail.latestTo(newEmail)))).status).toBe(200);
    const after = await dashboardOf(candidate.token);
    expect(after.status).toBe(200);
    expect(after.body.data.dashboards).toEqual([]);
  });

  it('[TC-SEC-S1-008] a verification link or code issued for the previous address cannot verify a changed-to address', async () => {
    const reg = await api()
      .post('/api/v1/auth/register')
      .send({ name: 'Attacker', email: testEmail('s1-own'), password: TEST_PASSWORD, acceptedTerms: true, acceptedPrivacyPolicy: true });
    expect(reg.status).toBe(201);
    const ownMessage = mail.latestTo(reg.body.data.user.email);
    const ownLink = extractLinkToken(ownMessage, 'verify-email');
    const ownCode = extractCode(ownMessage);

    const victimEmail = testEmail('s1-victim');
    const { invitationId } = await pipelineFor(victimEmail, 'QA Reuse Victim Employer');
    expect((await api().put('/api/v1/auth/profile').set(authHeader(reg.body.data.token)).send({ email: victimEmail })).status).toBe(200);

    const link = await api().get(`/api/v1/auth/verify-email/${ownLink}`);
    expect(link.status).toBe(400);
    const code = await verifyByCode(reg.body.data.token, ownCode);
    expect(code.status).toBeGreaterThanOrEqual(400);
    expect(code.status).toBeLessThan(500);

    const user = await User.findOne({ email: victimEmail });
    expect(user!.isVerified).toBe(false);
    // The fresh challenge for the new address went to that address's real owner, not to the attacker's old inbox.
    expect(mail.to(victimEmail)).toHaveLength(1);
    const portal = await api().get(`/api/v1/candidate-portal/assessments/${invitationId}`).set(authHeader(reg.body.data.token));
    expect(portal.status).toBe(403);
    expect(JSON.stringify(portal.body)).not.toContain('QA Reuse Victim Employer');
  });

  it('[TC-SEC-S1-009] legitimate path end to end: the real candidate registers with their own address, verifies from their inbox, adds the emailed assessment to their account and sees exactly their assessment', async () => {
    const email = testEmail('s1-legit');
    const { invitationId, token } = await claimablePipelineFor(email, 'QA Legit Employer', 'QA Legit Role');
    const reg = await api().post('/api/v1/auth/register').send({ name: 'Candidate', email, password: TEST_PASSWORD, acceptedTerms: true, acceptedPrivacyPolicy: true });
    expect(reg.status).toBe(201);
    expect((await dashboardOf(reg.body.data.token)).status).toBe(403);

    expect((await verifyByCode(reg.body.data.token, extractCode(mail.latestTo(email)))).status).toBe(200);
    // QA-6B (QA-BL-046/047, approved): the invitation predates this account's verification, so it is not shown by
    // email alone (recycled-address protection); opening the emailed link while signed in claims it.
    expect((await dashboardOf(reg.body.data.token)).body.data.dashboards).toEqual([]);
    expect((await api().post('/api/v1/candidate-portal/links/claim').set(authHeader(reg.body.data.token)).send({ token })).status).toBe(200);
    const dashboard = await dashboardOf(reg.body.data.token);
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.data.dashboards.map((d: { organization: { name: string } }) => d.organization.name)).toEqual(['QA Legit Employer']);
    const detail = await api().get(`/api/v1/candidate-portal/assessments/${invitationId}`).set(authHeader(reg.body.data.token));
    expect(detail.status).toBe(200);
    expect(detail.body.data.assessment.job.title).toBe('QA Legit Role');
  });

  it('[TC-SEC-S1-010] an unverified look-alike account cannot accept an organization invitation sent to that address, and the API never hands out the token', async () => {
    const victimEmail = testEmail('s1-inv-victim');
    const impostor = await createUserWithToken({ label: 'unused', email: victimEmail, isVerified: false });
    const { organization, owner } = await createOrganization({ name: 'QA Inviting Org' });
    const created = await api().post(`/api/v1/organizations/${organization._id}/invitations`).set(authHeader(await tokenFor(owner))).send({ email: victimEmail, role: 'member' });
    expect(created.status).toBe(201);
    expect(created.body.data.token).toBeUndefined();

    // Even holding the emailed token, the unverified account is refused and gains nothing.
    const token = extractLinkToken(mail.latestTo(victimEmail), 'accept-invite');
    const res = await api().post(`/api/v1/organization-invitations/${token}/accept`).set(authHeader(impostor.token));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('EMAIL_NOT_VERIFIED');
    expect(await OrganizationMember.countDocuments({ organizationId: organization._id, userId: impostor.user._id })).toBe(0);
    expect((await User.findById(impostor.user._id))!.isVerified).toBe(false);
  });

  it('[TC-SEC-S1-011] cross-tenant: a verified candidate of two employers sees exactly those two, and another verified user sees neither', async () => {
    const candidate = await createUserWithToken({ label: 's1-multi', isVerified: true });
    const a = await pipelineFor(candidate.user.email, 'QA Employer A', 'QA Role A');
    const b = await pipelineFor(candidate.user.email, 'QA Employer B', 'QA Role B');
    const names = (await dashboardOf(candidate.token)).body.data.dashboards.map((d: { organization: { name: string } }) => d.organization.name).sort();
    expect(names).toEqual(['QA Employer A', 'QA Employer B']);
    const filtered = await api().get(`/api/v1/candidate-portal/assessments?organizationId=${a.organization._id}`).set(authHeader(candidate.token));
    expect(JSON.stringify(filtered.body)).not.toContain('QA Role B');

    const other = await createUserWithToken({ label: 's1-other', isVerified: true });
    expect((await dashboardOf(other.token)).body.data.dashboards).toEqual([]);
    for (const id of [a.invitationId, b.invitationId]) {
      expect((await api().get(`/api/v1/candidate-portal/assessments/${id}`).set(authHeader(other.token))).status).toBe(404);
    }
  });
});
