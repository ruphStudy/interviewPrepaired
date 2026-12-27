/**
 * Candidate portal over REAL assessments (QA Phase 2, group G, module M16).
 *
 * Linking/identity security is covered by test/api/portal/candidatePortal.api.test.ts and the S1 defect suite; this
 * file covers the portal's functional behaviour as a verified candidate moves through real hiring assessments:
 * status mapping (invited → in_progress → completed, expired, closed), dashboard summaries across employers, list
 * filters and pagination, history, detail, validation, and that no score/evaluation/token ever reaches the candidate.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createUserWithToken } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import { answerAll, buildReport, createEmployer, invitedApplication, pub, startAssessment, startHiringAIMock } from './fixtures';
import EmployerInterviewInvitation from '../../../src/models/EmployerInterviewInvitation.model';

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

const portal = (token: string, path: string) => api().get(`/api/v1/candidate-portal${path}`).set(authHeader(token));
type Row = { invitationId: string; status: string; organization: { name: string }; job: { title: string } };

/** One verified candidate with five real assessments at different stages across two employers. */
async function candidateWithAssessments() {
  const candidate = await createUserWithToken({ label: 'portal-candidate' });
  const email = candidate.user.email;
  const acme = await createEmployer('QA Portal Employer One');
  const globex = await createEmployer('QA Portal Employer Two');
  const invited = await invitedApplication(acme, mail, { email, jobTitle: 'QA Invited Role' });
  const inProgress = await invitedApplication(acme, mail, { candidate: invited.candidate, jobTitle: 'QA In-Progress Role' });
  await startAssessment(inProgress.token);
  const completed = await invitedApplication(globex, mail, { email, jobTitle: 'QA Completed Role' });
  await startAssessment(completed.token);
  await answerAll(completed.token);
  await api().post(pub(completed.token, '/session/complete')).send({});
  await buildReport(globex, completed);
  const revoked = await invitedApplication(globex, mail, { candidate: completed.candidate, jobTitle: 'QA Revoked Role' });
  await api().post(`${revoked.appBase}/interview-invitation/revoke`).set(authHeader(globex.ownerToken)).send({});
  const expired = await invitedApplication(acme, mail, { candidate: invited.candidate, jobTitle: 'QA Expired Role' });
  await EmployerInterviewInvitation.updateOne({ applicationId: expired.applicationId }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  await api().get(pub(expired.token)); // the candidate opens the stale link, which persists the expiry
  const idOf = async (applicationId: string) => String((await EmployerInterviewInvitation.findOne({ applicationId }))!._id);
  return {
    candidate,
    acme,
    globex,
    ids: {
      invited: await idOf(invited.applicationId),
      inProgress: await idOf(inProgress.applicationId),
      completed: await idOf(completed.applicationId),
      revoked: await idOf(revoked.applicationId),
      expired: await idOf(expired.applicationId),
    },
  };
}

describe('M16 Candidate portal — real assessments', () => {
  it('[TC-CPORT-001] dashboard groups by employer with exact summary counts and only open assessments as upcoming', async () => {
    const { candidate, acme, globex, ids } = await candidateWithAssessments();
    const res = await portal(candidate.token, '/dashboard');
    expect(res.status).toBe(200);
    const byOrg = Object.fromEntries(res.body.data.dashboards.map((d: { organization: { id: string } }) => [d.organization.id, d]));
    expect(byOrg[String(acme.organization._id)].summary).toEqual({ total: 3, invited: 1, inProgress: 1, completed: 0 });
    expect(byOrg[String(globex.organization._id)].summary).toEqual({ total: 2, invited: 0, inProgress: 0, completed: 1 });
    expect(byOrg[String(acme.organization._id)].upcoming.map((r: Row) => r.invitationId).sort()).toEqual([ids.invited, ids.inProgress].sort());
    expect(byOrg[String(globex.organization._id)].upcoming).toEqual([]);
  });

  it('[TC-CPORT-002] the assessment list maps every lifecycle stage to the candidate status and filters by status and organization', async () => {
    const { candidate, acme, ids } = await candidateWithAssessments();
    const all = await portal(candidate.token, '/assessments');
    const statusById = Object.fromEntries(all.body.data.assessments.map((r: Row) => [r.invitationId, r.status]));
    expect(statusById).toEqual({ [ids.invited]: 'invited', [ids.inProgress]: 'in_progress', [ids.completed]: 'completed', [ids.revoked]: 'closed', [ids.expired]: 'expired' });
    expect(all.body.data.pagination).toEqual({ page: 1, limit: 20, total: 5, pages: 1 });

    for (const [status, id] of Object.entries({ invited: ids.invited, in_progress: ids.inProgress, completed: ids.completed, closed: ids.revoked, expired: ids.expired })) {
      const res = await portal(candidate.token, `/assessments?status=${status}`);
      expect({ status, ids: res.body.data.assessments.map((r: Row) => r.invitationId) }).toEqual({ status, ids: [id] });
    }
    const acmeOnly = await portal(candidate.token, `/assessments?organizationId=${acme.organization._id}`);
    expect(acmeOnly.body.data.assessments.map((r: Row) => r.invitationId).sort()).toEqual([ids.invited, ids.inProgress, ids.expired].sort());
    // An organization the candidate has no record with narrows to nothing — it never widens access.
    expect((await portal(candidate.token, `/assessments?organizationId=${new Types.ObjectId()}`)).body.data.assessments).toEqual([]);
  });

  it('[TC-CPORT-003] pagination is exact at page/limit boundaries and the history holds only completed, expired and closed assessments', async () => {
    const { candidate, ids } = await candidateWithAssessments();
    const p1 = await portal(candidate.token, '/assessments?page=1&limit=2');
    const p3 = await portal(candidate.token, '/assessments?page=3&limit=2');
    const p4 = await portal(candidate.token, '/assessments?page=4&limit=2');
    expect(p1.body.data.pagination).toEqual({ page: 1, limit: 2, total: 5, pages: 3 });
    expect(p1.body.data.assessments).toHaveLength(2);
    expect(p3.body.data.assessments).toHaveLength(1);
    expect(p4.body.data.assessments).toEqual([]);
    const seen = new Set([...p1.body.data.assessments, ...(await portal(candidate.token, '/assessments?page=2&limit=2')).body.data.assessments, ...p3.body.data.assessments].map((r: Row) => r.invitationId));
    expect(seen.size).toBe(5);

    const history = await portal(candidate.token, '/history');
    expect(history.body.data.history.map((r: Row) => r.invitationId).sort()).toEqual([ids.completed, ids.revoked, ids.expired].sort());
    expect(history.body.data.pagination.total).toBe(3);
    expect((await portal(candidate.token, '/history?limit=1&page=2')).body.data.history).toHaveLength(1);
  });

  it('[TC-CPORT-004] detail returns the candidate-safe row; nothing the portal returns contains a score, evaluation, rubric, token or internal hash', async () => {
    const { candidate, ids } = await candidateWithAssessments();
    const detail = await portal(candidate.token, `/assessments/${ids.completed}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.assessment).toMatchObject({ invitationId: ids.completed, status: 'completed', job: { title: 'QA Completed Role' }, organization: { name: 'QA Portal Employer Two' } });
    // completedAt is asserted in test/defects/phase2-G.defect.test.ts (QA-BL-050: it is never set).
    const everything = await Promise.all(['/dashboard', '/assessments', '/history', `/assessments/${ids.completed}`].map((p) => portal(candidate.token, p)));
    const text = JSON.stringify(everything.map((r) => r.body));
    expect(text).not.toMatch(/score|evaluation|rubric|tokenHash|"token"|competenc|blueprint/i);
  });

  it('[TC-CPORT-005] validation and ownership: malformed ids and filters are 400, a foreign or unknown invitation id is 404, a guest is 401', async () => {
    const { candidate } = await candidateWithAssessments();
    const other = await createEmployer('QA Unrelated Employer');
    const foreign = await invitedApplication(other, mail);
    const foreignId = String((await EmployerInterviewInvitation.findOne({ applicationId: foreign.applicationId }))!._id);
    expect((await portal(candidate.token, `/assessments/${foreignId}`)).status).toBe(404);
    expect((await portal(candidate.token, `/assessments/${new Types.ObjectId()}`)).status).toBe(404);
    for (const path of ['/assessments/not-an-id', '/assessments?status=pending', '/assessments?page=0', '/assessments?limit=101', '/assessments?organizationId=bad', '/history?limit=0', '/history?organizationId=x']) {
      expect({ path, status: (await portal(candidate.token, path)).status }).toEqual({ path, status: 400 });
    }
    expect((await api().get('/api/v1/candidate-portal/dashboard')).status).toBe(401);
  });

  it('[TC-CPORT-006] the portal is read-only participant access: the candidate user gains no organization membership or employer API access', async () => {
    const { candidate, acme } = await candidateWithAssessments();
    expect((await api().get(`${acme.base}/applications`).set(authHeader(candidate.token))).status).toBe(403);
    expect((await api().get(`/api/v1/organizations/${acme.organization._id}`).set(authHeader(candidate.token))).status).toBe(403);
  });
});
