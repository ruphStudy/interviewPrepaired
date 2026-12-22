/**
 * S1 — P0 launch blocker: unauthorized candidate linking through an unverified email (QA-BL-001).
 *
 * The candidate portal links a signed-in user to every ACTIVE EmployerCandidate
 * whose email equals the user's CURRENT email, with no check that the user has
 * proved they own that address (CandidatePortalService.getActiveLinkedCandidates).
 * Changing the email (PUT /auth/profile or PUT /users/:id) or registering with
 * someone else's address is enough to read that person's hiring pipeline:
 * employer names, job titles, invitation status and dates.
 *
 * These tests assert the CORRECT behaviour. They failed until Phase 1A fixed the
 * defect (verified email required at the route AND in CandidatePortalService).
 * Do not weaken them. Positive control: test/api/portal/candidatePortal.api.test.ts.
 */
jest.mock('express-rate-limit', () => require('../api/helpers/rateLimitPassthrough'));

import { api } from '../api/helpers/app';
import { createUserWithToken, createOrganization, createCandidate, createAssessmentInvitation, authHeader, testEmail, TEST_PASSWORD } from '../api/helpers/factories';
import { captureEmails, EmailSink } from '../api/helpers/emailSink';
import { User } from '../../src/models/user.model';
import { candidatePortalService } from '../../src/services/CandidatePortalService';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

/** An employer has a candidate record and a live assessment for victimEmail. */
async function victimPipeline() {
  const victimEmail = testEmail('victim-candidate');
  const { organization, ownerMember } = await createOrganization({ name: 'QA Victim Employer Ltd' });
  const candidate = await createCandidate(organization, ownerMember, { email: victimEmail, firstName: 'Victim' });
  const { invitationId } = await createAssessmentInvitation(organization, ownerMember, candidate, 'QA Confidential Staff Engineer');
  return { victimEmail, organization, invitationId };
}

/**
 * Everything the caller can reach in the candidate portal: dashboard, list, history and the victim's assessment by id.
 *
 * Phase 1A changed the expected contract (approved remediation, QA-BL-001 step 2): an unverified account is refused at
 * the route with 403 EMAIL_NOT_VERIFIED instead of a 200 with empty lists. The original assertions are kept: no
 * employer name or job title may be visible anywhere — on top of that, every endpoint must carry the explicit
 * verification-required answer, and the service must refuse on its own (proved in the service-level test below).
 */
async function portalSnapshot(token: string, invitationId: string) {
  const responses = await Promise.all([
    api().get('/api/v1/candidate-portal/dashboard').set(authHeader(token)),
    api().get('/api/v1/candidate-portal/assessments').set(authHeader(token)),
    api().get('/api/v1/candidate-portal/history').set(authHeader(token)),
    api().get(`/api/v1/candidate-portal/assessments/${invitationId}`).set(authHeader(token)),
  ]);
  for (const res of responses) {
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('EMAIL_NOT_VERIFIED');
  }
  const text = JSON.stringify(responses.map((r) => r.body));
  const employersVisible = ((responses[0].body.data?.dashboards as Array<{ organization: { name: string } }>) || []).map((d) => d.organization.name);
  const jobTitlesVisible = text.match(/"title":"[^"]*"/g) || [];
  return { employersVisible, jobTitlesVisible, text };
}

/** The service's own guard, independent of the route: an unverified account resolves to no candidate records at all. */
async function serviceView(userId: string, invitationId: string) {
  const dashboard = await candidatePortalService.getDashboard(userId);
  const list = await candidatePortalService.listAssessments(userId, {});
  const history = await candidatePortalService.getHistory(userId, {});
  await expect(candidatePortalService.getAssessmentDetail(userId, invitationId)).rejects.toMatchObject({ statusCode: 404 });
  expect(dashboard.dashboards).toEqual([]);
  expect(list.assessments).toEqual([]);
  expect(history.history).toEqual([]);
}

describe('S1: candidate data must never be linked through an unverified email', () => {
  it('[TC-SEC-S1-002] changing the account email via PUT /auth/profile to a candidate\'s address must not expose that candidate\'s portal', async () => {
    const { victimEmail, invitationId } = await victimPipeline();
    const attacker = await createUserWithToken({ label: 's1-attacker' });

    const change = await api().put('/api/v1/auth/profile').set(authHeader(attacker.token)).send({ email: victimEmail });
    expect(change.status).toBe(200);
    expect((await User.findById(attacker.user._id))!.isVerified).toBe(false); // the address is NOT proven

    const { employersVisible, jobTitlesVisible, text } = await portalSnapshot(attacker.token, invitationId);
    expect(employersVisible).toEqual([]);
    expect(jobTitlesVisible).toEqual([]);
    expect(text).not.toContain('QA Confidential Staff Engineer');
    await serviceView(attacker.user._id.toString(), invitationId);
  });

  it('[TC-SEC-S1-006] changing the email via PUT /users/:id (own record) must not expose the candidate\'s portal either', async () => {
    const { victimEmail, invitationId } = await victimPipeline();
    const attacker = await createUserWithToken({ label: 's1-attacker2' });

    const change = await api().put(`/api/v1/users/${attacker.user._id}`).set(authHeader(attacker.token)).send({ email: victimEmail });
    expect(change.status).toBe(200);

    const { employersVisible, jobTitlesVisible, text } = await portalSnapshot(attacker.token, invitationId);
    expect(employersVisible).toEqual([]);
    expect(jobTitlesVisible).toEqual([]);
    expect(text).not.toContain('QA Confidential Staff Engineer');
    await serviceView(attacker.user._id.toString(), invitationId);
  });

  it('[TC-SEC-S1-001] registering a new, unverified account with a candidate\'s address must not expose that candidate\'s portal', async () => {
    const { victimEmail, invitationId } = await victimPipeline();
    const reg = await api()
      .post('/api/v1/auth/register')
      .send({ name: 'Impostor', email: victimEmail, password: TEST_PASSWORD, acceptedTerms: true, acceptedPrivacyPolicy: true });
    expect(reg.status).toBe(201);
    expect(reg.body.data.user.isVerified).toBe(false);

    const { employersVisible, jobTitlesVisible, text } = await portalSnapshot(reg.body.data.token, invitationId);
    expect(employersVisible).toEqual([]);
    expect(jobTitlesVisible).toEqual([]);
    expect(text).not.toContain('QA Victim Employer Ltd');
    expect(text).not.toContain('QA Confidential Staff Engineer');
    await serviceView(reg.body.data.user._id, invitationId);
  });
});
