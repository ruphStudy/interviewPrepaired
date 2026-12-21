/**
 * Candidate portal linking: positive and negative controls for S1 (QA Phase 1).
 * The S1 defect itself (unverified linking) is reproduced in test/defects/s1CandidateLinking.defect.test.ts.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { api } from '../helpers/app';
import { createUserWithToken, createOrganization, createCandidate, createAssessmentInvitation, authHeader } from '../helpers/factories';
import { EmployerCandidateStatus } from '../../../src/constants/employerCandidate';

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
});
