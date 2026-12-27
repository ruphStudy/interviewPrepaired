/**
 * Open application defects found by QA Phase 2, group G (applications, hiring assessments, the public token-based
 * candidate assessment and the candidate portal). Every test asserts the CORRECT behaviour, so it FAILS while its
 * defect is open. Placeholder bug ids QA-BL-P2-G<n> are renumbered centrally.
 *
 * Real records throughout (built over HTTP by test/api/assessments/fixtures.ts). AI: a per-file local OpenAI mock
 * (no paid calls). Email: captured, never sent.
 */
jest.mock('express-rate-limit', () => require('../api/helpers/rateLimitPassthrough'));

import { api } from '../api/helpers/app';
import { authHeader, createUserWithToken } from '../api/helpers/factories';
import { captureEmails, EmailSink } from '../api/helpers/emailSink';
import {
  ANSWERS,
  PROMPT,
  answerAll,
  createEmployer,
  installHappyFixtures,
  invitedApplication,
  preparedApplication,
  pub,
  startAssessment,
  startHiringAIMock,
} from '../api/assessments/fixtures';
import Interview from '../../src/models/interview.model';
import EmployerJobApplication from '../../src/models/EmployerJobApplication.model';
import EmployerJobApplicationActivity from '../../src/models/EmployerJobApplicationActivity.model';
import EmployerInterviewInvitation from '../../src/models/EmployerInterviewInvitation.model';
import EmployerIntegrationEvent from '../../src/models/EmployerIntegrationEvent.model';
import { raceBarrier, restoreRaceBarriers, sameId } from './helpers/raceBarrier';
import { EmployerJobApplicationStatus } from '../../src/constants/employerJobApplication';

let ai: Awaited<ReturnType<typeof startHiringAIMock>>;
let mail: EmailSink;
beforeAll(async () => {
  ai = await startHiringAIMock();
});
afterAll(async () => ai.restore());
beforeEach(() => {
  mail = captureEmails();
  ai.mock.clearFixtures();
  installHappyFixtures(ai.mock);
});
afterEach(() => {
  mail.restore();
  restoreRaceBarriers();
});

const interviewFor = (applicationId: string) => Interview.findOne({ employerApplicationId: applicationId });

describe('Phase 2 group G — open defects', () => {
  it('[TC-PUB-018] QA-BL-050: submitting a fully answered hiring assessment moves the application to "interview", stamps completedAt and emits interview_completed', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await startAssessment(app.token);
    await answerAll(app.token);
    const done = await api().post(pub(app.token, '/session/complete')).send({});
    expect(done.status).toBe(200);

    const interview = await interviewFor(app.applicationId);
    expect(interview!.status).toBe('completed');
    // Actual: the practice-interview pre-save hook auto-completes the interview when the last answer is saved, so
    // completeSession takes its idempotent branch and none of the completion side effects ever run.
    expect({
      completedAt: Boolean(interview!.completedAt),
      applicationStatus: (await EmployerJobApplication.findById(app.applicationId))!.status,
      completedEvents: await EmployerIntegrationEvent.countDocuments({ applicationId: app.applicationId, eventType: 'interview_completed' }),
    }).toEqual({ completedAt: true, applicationStatus: 'interview', completedEvents: 1 });
  });

  it('[TC-CPORT-007] QA-BL-050: the candidate portal shows completedAt for a submitted assessment', async () => {
    const candidate = await createUserWithToken({ label: 'p2g-portal' });
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail, { email: candidate.user.email });
    await startAssessment(app.token);
    await answerAll(app.token);
    await api().post(pub(app.token, '/session/complete')).send({});
    const id = String((await EmployerInterviewInvitation.findOne({ applicationId: app.applicationId }))!._id);
    const detail = await api().get(`/api/v1/candidate-portal/assessments/${id}`).set(authHeader(candidate.token));
    expect(detail.status).toBe(200);
    expect(detail.body.data.assessment.status).toBe('completed');
    expect(detail.body.data.assessment.completedAt).toBeTruthy();
  });

  it('[TC-APP-026] QA-BL-065: two parallel identical status transitions apply once — exactly one status_changed activity', async () => {
    const employer = await createEmployer();
    const app = await preparedApplication(employer);
    const h = authHeader(employer.ownerToken);
    // Deterministic interleaving: both requests must pass the transition check before either saves the status.
    raceBarrier({ model: 'EmployerJobApplication', op: 'save', where: (d) => sameId(d._id, app.applicationId) });
    const results = await Promise.all([0, 1].map(() => api().post(`${app.appBase}/status`).set(h).send({ status: 'screening' })));
    expect(results.filter((r) => r.status === 200)).not.toHaveLength(0);
    expect(await EmployerJobApplicationActivity.countDocuments({ applicationId: app.applicationId, type: 'status_changed', toStatus: EmployerJobApplicationStatus.SCREENING })).toBe(1);
  });

  it('[TC-APP-027] QA-BL-065: conflicting parallel transitions (rejected vs withdrawn) — exactly one wins, the other is refused, the history matches the final state', async () => {
    const employer = await createEmployer();
    const app = await preparedApplication(employer);
    const h = authHeader(employer.ownerToken);
    // Deterministic interleaving: both requests must pass the transition check before either saves the status.
    raceBarrier({ model: 'EmployerJobApplication', op: 'save', where: (d) => sameId(d._id, app.applicationId) });
    const results = await Promise.all(['rejected', 'withdrawn'].map((status) => api().post(`${app.appBase}/status`).set(h).send({ status })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const final = (await EmployerJobApplication.findById(app.applicationId))!.status;
    const moves = await EmployerJobApplicationActivity.find({ applicationId: app.applicationId, type: 'status_changed' }).lean();
    expect(moves.map((m) => m.toStatus)).toEqual([final]);
  });

  it('[TC-PUB-019] QA-BL-096: concurrent answers to the same question — exactly one is saved, the other is refused with 409', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await startAssessment(app.token);
    const texts = [ANSWERS[0], 'A different concurrent answer to the same question.'];
    // Deterministic interleaving: both answers must pass the "already answered?" check before either is saved.
    const sessionId = (await interviewFor(app.applicationId))!._id;
    raceBarrier({ model: 'Interview', op: 'save', where: (d) => sameId(d._id, sessionId) });
    const results = await Promise.all(texts.map((answerText) => api().post(pub(app.token, '/session/answers')).send({ questionIndex: 0, answerText })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = texts[results.findIndex((r) => r.status === 200)];
    expect((await interviewFor(app.applicationId))!.questions[0].answerText).toBe(winner);
  });

  it('[TC-PUB-020] QA-BL-097: concurrent session starts emit exactly one interview_started integration event', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await api().post(pub(app.token, '/accept')).send({});
    await api().post(pub(app.token, '/consent')).send({});
    // Deterministic interleaving: two session starts must both find no linked session before either creates one.
    raceBarrier({ model: 'Interview', op: 'save', isNew: true, where: (d) => sameId(d.get('employerApplicationId'), app.applicationId) });
    const results = await Promise.all([0, 1, 2].map(() => api().post(pub(app.token, '/session')).send({})));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(await EmployerIntegrationEvent.countDocuments({ applicationId: app.applicationId, eventType: 'interview_started' })).toBe(1);
  });

  it('[TC-PUB-021] QA-BL-098: an AI provider failure while preparing questions is a safe 502 that does not leak the provider error', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await api().post(pub(app.token, '/accept')).send({});
    await api().post(pub(app.token, '/consent')).send({});
    await api().post(pub(app.token, '/session')).send({});
    ai.mock.clearFixtures();
    ai.mock.addFixture({ match: PROMPT.materialization, status: 400, error: 'QA forced provider failure' });
    const res = await api().post(pub(app.token, '/session/questions')).send({});
    expect({ status: res.status, leaks: /OpenAI|QA forced provider failure/.test(JSON.stringify(res.body)) }).toEqual({ status: 502, leaks: false });
  });

  it('[TC-ASMT-041] QA-BL-098: an AI provider failure during employer evaluation is a safe 502 that does not leak the provider error', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await startAssessment(app.token);
    await answerAll(app.token);
    await api().post(pub(app.token, '/session/complete')).send({});
    ai.mock.clearFixtures();
    ai.mock.addFixture({ match: PROMPT.evaluation, status: 400, error: 'QA forced provider failure' });
    const res = await api().post(`${app.appBase}/interview-session/evaluate`).set(authHeader(employer.ownerToken)).send({});
    expect({ status: res.status, leaks: /OpenAI|QA forced provider failure/.test(JSON.stringify(res.body)) }).toEqual({ status: 502, leaks: false });
  });

  it('[TC-CPORT-008] QA-BL-111: an ACTIVE invitation past its expiry shows as expired (not invited / upcoming) in the candidate portal', async () => {
    const candidate = await createUserWithToken({ label: 'p2g-stale' });
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail, { email: candidate.user.email });
    // The deadline passes; nobody has opened the link since, so the row is still ACTIVE in storage.
    await EmployerInterviewInvitation.updateOne({ applicationId: app.applicationId }, { $set: { expiresAt: new Date(Date.now() - 60_000) } });
    const list = await api().get('/api/v1/candidate-portal/assessments').set(authHeader(candidate.token));
    expect(list.body.data.assessments.map((r: { status: string }) => r.status)).toEqual(['expired']);
    const dashboard = await api().get('/api/v1/candidate-portal/dashboard').set(authHeader(candidate.token));
    expect(dashboard.body.data.dashboards[0].upcoming).toEqual([]);
  });
});
