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
 * These tests assert the CORRECT behaviour and therefore FAIL until the defect
 * is fixed. Do not weaken them. Positive control: test/api/portal/candidatePortal.api.test.ts.
 */
jest.mock('express-rate-limit', () => require('../api/helpers/rateLimitPassthrough'));

import { api } from '../api/helpers/app';
import { createUserWithToken, createOrganization, createCandidate, createAssessmentInvitation, authHeader, testEmail, TEST_PASSWORD } from '../api/helpers/factories';
import { captureEmails, EmailSink } from '../api/helpers/emailSink';
import { User } from '../../src/models/user.model';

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
  await createAssessmentInvitation(organization, ownerMember, candidate, 'QA Confidential Staff Engineer');
  return { victimEmail, organization };
}

async function portalSnapshot(token: string) {
  const dashboard = await api().get('/api/v1/candidate-portal/dashboard').set(authHeader(token));
  const assessments = await api().get('/api/v1/candidate-portal/assessments').set(authHeader(token));
  expect(dashboard.status).toBe(200);
  expect(assessments.status).toBe(200);
  // What the caller can see of other people's hiring pipelines: employer names and job titles.
  // Both lists must be empty for an unverified account (an empty dashboard has no blocks at all).
  const employersVisible = (dashboard.body.data.dashboards as Array<{ organization: { name: string } }>).map((d) => d.organization.name);
  const rows = JSON.stringify(assessments.body.data).match(/"title":"[^"]*"/g) || [];
  return { employersVisible, jobTitlesVisible: rows, text: JSON.stringify([dashboard.body, assessments.body]) };
}

describe('S1: candidate data must never be linked through an unverified email', () => {
  it('[TC-SEC-S1-002] changing the account email via PUT /auth/profile to a candidate\'s address must not expose that candidate\'s portal', async () => {
    const { victimEmail } = await victimPipeline();
    const attacker = await createUserWithToken({ label: 's1-attacker' });

    const change = await api().put('/api/v1/auth/profile').set(authHeader(attacker.token)).send({ email: victimEmail });
    expect(change.status).toBe(200);
    expect((await User.findById(attacker.user._id))!.isVerified).toBe(false); // the address is NOT proven

    const { employersVisible, jobTitlesVisible, text } = await portalSnapshot(attacker.token);
    expect(employersVisible).toEqual([]);
    expect(jobTitlesVisible).toEqual([]);
    expect(text).not.toContain('QA Confidential Staff Engineer');
  });

  it('[TC-SEC-S1-006] changing the email via PUT /users/:id (own record) must not expose the candidate\'s portal either', async () => {
    const { victimEmail } = await victimPipeline();
    const attacker = await createUserWithToken({ label: 's1-attacker2' });

    const change = await api().put(`/api/v1/users/${attacker.user._id}`).set(authHeader(attacker.token)).send({ email: victimEmail });
    expect(change.status).toBe(200);

    const { employersVisible, jobTitlesVisible, text } = await portalSnapshot(attacker.token);
    expect(employersVisible).toEqual([]);
    expect(jobTitlesVisible).toEqual([]);
    expect(text).not.toContain('QA Confidential Staff Engineer');
  });

  it('[TC-SEC-S1-001] registering a new, unverified account with a candidate\'s address must not expose that candidate\'s portal', async () => {
    const { victimEmail } = await victimPipeline();
    const reg = await api()
      .post('/api/v1/auth/register')
      .send({ name: 'Impostor', email: victimEmail, password: TEST_PASSWORD, acceptedTerms: true, acceptedPrivacyPolicy: true });
    expect(reg.status).toBe(201);
    expect(reg.body.data.user.isVerified).toBe(false);

    const { employersVisible, jobTitlesVisible, text } = await portalSnapshot(reg.body.data.token);
    expect(employersVisible).toEqual([]);
    expect(jobTitlesVisible).toEqual([]);
    expect(text).not.toContain('QA Victim Employer Ltd');
  });
});
