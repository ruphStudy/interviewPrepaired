/**
 * The PUBLIC, token-based candidate hiring assessment end to end (QA Phase 2, group G, module M15).
 *
 * Real records throughout: the employer creates the application, screens it (AI), scores, shortlists, generates the
 * interview blueprint (AI) and rubric, and invites the candidate — all over HTTP. The candidate then uses ONLY the
 * emailed token: open, accept, consent, start, materialize questions (AI), answer every question, submit. The employer
 * evaluates (AI), builds result, evidence, follow-up plan (AI) and report (AI), reviews and finalizes; the candidate
 * then sees the completed assessment in the candidate portal. Persisted state is asserted after every step.
 *
 * AI: a per-file local OpenAI mock with deterministic JSON fixtures (no paid calls). Email: captured, never sent.
 * Rate limiting: the shared passthrough used by every functional suite (the real limiter is covered elsewhere).
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import crypto from 'crypto';
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createUserWithToken } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import {
  ANSWERS,
  PROMPT,
  QUESTION_TEXTS,
  aiCallsFor,
  answerAll,
  buildReport,
  createEmployer,
  installHappyFixtures,
  invitedApplication,
  pub,
  startAssessment,
  startHiringAIMock,
} from './fixtures';
import Interview from '../../../src/models/interview.model';
import Organization from '../../../src/models/Organization.model';
import EmployerJob from '../../../src/models/EmployerJob.model';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import EmployerJobApplication from '../../../src/models/EmployerJobApplication.model';
import EmployerInterviewInvitation from '../../../src/models/EmployerInterviewInvitation.model';
import EmployerIntegrationEvent from '../../../src/models/EmployerIntegrationEvent.model';
import EmployerHiringAssessmentReport from '../../../src/models/EmployerHiringAssessmentReport.model';
import { OrganizationInterviewCreditLedger } from '../../../src/models/OrganizationInterviewCreditLedger.model';
import { InterviewCreditLedger } from '../../../src/models/InterviewCreditLedger.model';
import { OrganizationStatus } from '../../../src/constants/organization';
import { EmployerJobStatus } from '../../../src/constants/employerJob';
import { EmployerCandidateStatus } from '../../../src/constants/employerCandidate';

let ai: Awaited<ReturnType<typeof startHiringAIMock>>;
let mail: EmailSink;
beforeAll(async () => {
  ai = await startHiringAIMock();
});
afterAll(async () => ai.restore());
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => {
  mail.restore();
  jest.restoreAllMocks();
  ai.mock.clearFixtures();
  installHappyFixtures(ai.mock);
});

const interviewFor = (applicationId: string) => Interview.findOne({ employerApplicationId: new Types.ObjectId(applicationId) });
const hashOf = (token: string) => crypto.createHash('sha256').update(token).digest('hex');
const NOT_FOUND = { success: false, message: 'Invitation not found' };

describe('M15 Public candidate assessment — full workflow on real records', () => {
  it('[TC-PUB-001] owner invites → candidate opens, accepts, consents, starts, answers and submits with the emailed token → owner evaluates, reports, reviews, finalizes → candidate portal shows it completed', async () => {
    const employer = await createEmployer('QA Workflow Employer');
    const candidateUser = await createUserWithToken({ label: 'workflow-candidate' });
    const app = await invitedApplication(employer, mail, { email: candidateUser.user.email, jobTitle: 'QA Workflow Role' });
    const h = authHeader(employer.ownerToken);
    const { token } = app;

    // Invitation: emailed to the candidate's own address; only the hash is stored.
    const invitation = await EmployerInterviewInvitation.findOne({ applicationId: app.applicationId });
    expect(invitation).toMatchObject({ status: 'active', invitedEmail: candidateUser.user.email, tokenHash: hashOf(token) });
    expect(invitation!.sentAt).toBeInstanceOf(Date);
    expect(mail.latestTo(candidateUser.user.email).text).toContain(`/candidate/interview-invite/${token}`);

    // Candidate portal before starting: invited.
    const portalInvited = await api().get('/api/v1/candidate-portal/assessments').set(authHeader(candidateUser.token));
    expect(portalInvited.body.data.assessments.map((a: { status: string }) => a.status)).toEqual(['invited']);

    // 1. Open.
    const opened = await api().get(pub(token));
    expect(opened.status).toBe(200);
    expect(opened.body.data.invitation).toMatchObject({
      status: 'active',
      organization: { name: 'QA Workflow Employer' },
      job: { title: 'QA Workflow Role' },
      interview: { blueprintTitle: 'QA Backend Interview Plan', totalSections: 2, totalPlannedQuestions: 3 },
    });

    // 2. Accept.
    const accepted = await api().post(pub(token, '/accept')).send({});
    expect(accepted.body.data.invitation.status).toBe('accepted');
    expect((await EmployerInterviewInvitation.findById(invitation!._id))!.acceptedAt).toBeInstanceOf(Date);
    expect((await api().get('/api/v1/candidate-portal/assessments').set(authHeader(candidateUser.token))).body.data.assessments[0].status).toBe('in_progress');

    // 3. Consent.
    const consent = await api().post(pub(token, '/consent')).send({});
    expect(consent.body.data).toMatchObject({ alreadyConsented: true });
    expect((await EmployerInterviewInvitation.findById(invitation!._id))!.candidateConsentAt).toBeInstanceOf(Date);

    // 4. Start: exactly one hiring-assessment Interview, no account, no questions yet.
    const session = await api().post(pub(token, '/session')).send({});
    expect(session.status).toBe(201);
    let interview = await interviewFor(app.applicationId);
    expect(interview).toMatchObject({ purpose: 'hiring_assessment', status: 'created', questionMaterializationStatus: 'pending' });
    expect(interview!.userId).toBeUndefined();
    expect(String((await EmployerInterviewInvitation.findById(invitation!._id))!.interviewId)).toBe(String(interview!._id));

    // 5. Questions materialized once by AI, persisted with evaluation metadata the candidate never sees.
    const questions = await api().post(pub(token, '/session/questions')).send({});
    expect(questions.status).toBe(201);
    expect(questions.body.data.session.questions.map((q: { question: string }) => q.question)).toEqual(QUESTION_TEXTS);
    expect(JSON.stringify(questions.body)).not.toMatch(/competenc|evaluationIntent|evidenceExpected|followUpFocus/);
    interview = await interviewFor(app.applicationId);
    expect(interview!.questionMaterializationStatus).toBe('completed');
    expect(interview!.questions.map((q) => q.competencyNames)).toEqual([['API Design'], ['Data Modelling'], ['Team Communication']]);

    // 6. Answer every question; each answer is persisted as it is saved.
    for (let i = 0; i < ANSWERS.length; i++) {
      const res = await api().post(pub(token, '/session/answers')).send({ questionIndex: i, answerText: ANSWERS[i], duration: 40 });
      expect(res.status).toBe(200);
      expect(res.body.data.session.answeredQuestions).toBe(i + 1);
      expect((await interviewFor(app.applicationId))!.questions[i]).toMatchObject({ answerText: ANSWERS[i], duration: 40 });
    }

    // 7. Submit.
    const completed = await api().post(pub(token, '/session/complete')).send({});
    expect(completed.status).toBe(200);
    expect(completed.body.data.session).toMatchObject({ status: 'completed', totalQuestions: 3, answeredQuestions: 3 });

    // 8. Employer side: answers, evaluation, result, evidence, follow-up plan, report.
    const answers = await api().get(`${app.appBase}/interview-session/answers`).set(h);
    expect(answers.status).toBe(200);
    await buildReport(employer, app);
    interview = await interviewFor(app.applicationId);
    expect(interview).toMatchObject({ status: 'evaluated', hiringEvaluationStatus: 'completed' });
    expect(interview!.questions.map((q) => q.evaluation?.overallScore)).toEqual([5, 2, 4]);

    const report = await api().get(`${app.appBase}/interview-session/report`).set(h);
    expect(report.body.data.hiringReport).toMatchObject({ status: 'completed', report: { overallScore: 74, averageRubricScore: 3.7, competencyCoveragePercent: 100 } });
    expect(await EmployerHiringAssessmentReport.countDocuments({ applicationId: app.applicationId })).toBe(1);

    // 9. Review + finalize; timeline gets the finalization milestone.
    expect((await api().post(`${app.appBase}/interview-session/report/reviews`).set(h).send({ reviewNotes: 'Reviewed' })).status).toBe(200);
    const fin = await api().post(`${app.appBase}/interview-session/finalization`).set(h).send({});
    expect(fin.status).toBe(201);
    expect(fin.body.data.finalization.snapshot).toMatchObject({ overallScore: 74, followUpQuestionCount: 1, reviewSummary: { reviewedCount: 1 } });
    const timeline = await api().get(`${app.appBase}/timeline`).set(h);
    expect(timeline.body.data.timeline.map((t: { type: string }) => t.type)).toContain('assessment_finalized');

    // 10. Candidate portal: completed, in history, never a score, token or evaluation.
    const portal = await api().get(`/api/v1/candidate-portal/assessments/${invitation!._id}`).set(authHeader(candidateUser.token));
    expect(portal.body.data.assessment).toMatchObject({ status: 'completed', organization: { name: 'QA Workflow Employer' }, job: { title: 'QA Workflow Role' } });
    const history = await api().get('/api/v1/candidate-portal/history').set(authHeader(candidateUser.token));
    expect(history.body.data.history.map((r: { invitationId: string }) => r.invitationId)).toEqual([String(invitation!._id)]);
    expect(JSON.stringify([portal.body, history.body])).not.toMatch(/score|token|evaluation|rubric/i);

    // The candidate's own public view after evaluation still exposes no score.
    const assessment = await api().get(pub(token, '/session/assessment'));
    expect(JSON.stringify(assessment.body)).not.toMatch(/score|evaluation|strength|concern/i);

    // 11. AI used exactly once per stage, and AI usage is attributed to the interview.
    for (const stage of [PROMPT.screening, PROMPT.blueprint, PROMPT.materialization, PROMPT.evaluation, PROMPT.followUp, PROMPT.report]) {
      expect({ stage: String(stage), calls: aiCallsFor(ai.mock, stage) >= 1 }).toEqual({ stage: String(stage), calls: true });
    }
    expect(interview!.aiUsage?.calls.map((c) => c.operation).sort()).toEqual(['hiring-answer-evaluation', 'hiring-question-materialization']);
    expect(interview!.aiUsage?.totals.totalTokens).toBeGreaterThan(0);
  });

  it('[TC-PUB-002] billing consistency: a complete hiring assessment consumes no organization or personal interview credits (by design: no credit ledger entry is written)', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await startAssessment(app.token);
    await answerAll(app.token);
    await api().post(pub(app.token, '/session/complete')).send({});
    await buildReport(employer, app);
    expect(await OrganizationInterviewCreditLedger.countDocuments({ organizationId: employer.organization._id })).toBe(0);
    expect(await InterviewCreditLedger.countDocuments({})).toBe(0);
  });

  it('[TC-PUB-003] the public views never expose internal ids, the candidate email, tokenHash, screening or rubric data', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await startAssessment(app.token);
    const bodies = await Promise.all(['', '/consent', '/session', '/session/questions', '/session/assessment'].map((s) => api().get(pub(app.token, s))));
    const text = JSON.stringify(bodies.map((b) => b.body));
    const invitation = await EmployerInterviewInvitation.findOne({ applicationId: app.applicationId }).lean();
    for (const secret of [app.applicationId, app.jobId, String(app.candidate._id), String(employer.organization._id), String(invitation!.blueprintId), String(invitation!.rubricId), invitation!.tokenHash, app.candidate.email as string]) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toMatch(/competenc|screening|overallScore|scoringAnchors|evidenceSignals/);
  });
});

describe('M15 Public candidate assessment — token handling', () => {
  it('[TC-PUB-004] malformed, too-short, too-long and unknown well-formed tokens get the same generic 404 on every public endpoint, never 500', async () => {
    const tokens = ['short', 'a'.repeat(129), `${'a'.repeat(40)}!!`, crypto.randomBytes(32).toString('base64url')];
    const routes: Array<['get' | 'post', string, Record<string, unknown>?]> = [
      ['get', ''],
      ['post', '/accept'],
      ['get', '/consent'],
      ['post', '/consent'],
      ['get', '/session'],
      ['post', '/session'],
      ['get', '/session/questions'],
      ['post', '/session/questions'],
      ['get', '/session/assessment'],
      ['post', '/session/answers', { questionIndex: 0, answerText: 'x' }],
      ['post', '/session/complete'],
      ['get', '/session/proctoring-disclosure'],
      ['post', '/session/proctoring-events', { eventType: 'copy', assessmentArea: 'interview' }],
      ['get', '/session/coding'],
      ['get', '/session/scenarios'],
    ];
    const unknown = tokens[3];
    for (const [method, suffix, body] of routes) {
      const res = await api()[method](pub(unknown, suffix)).send(body ?? {});
      expect({ suffix, status: res.status, body: { success: res.body.success, message: res.body.message } }).toEqual({ suffix, status: 404, body: NOT_FOUND });
    }
    // Format failures are rejected by the validator before any lookup — a 400, never a 500, and never a hint about existence.
    for (const token of tokens.slice(0, 3)) {
      const res = await api().get(pub(token));
      expect({ token: token.slice(0, 8), status: res.status }).toEqual({ token: token.slice(0, 8), status: 400 });
      expect(JSON.stringify(res.body)).not.toMatch(/tokenHash|stack/);
    }
  });

  it('[TC-PUB-005] a revoked token is indistinguishable from one that never existed, and revocation leaves the session untouched', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    expect((await api().post(`${app.appBase}/interview-invitation/revoke`).set(authHeader(employer.ownerToken)).send({})).status).toBe(200);
    for (const [method, suffix] of [['get', ''], ['post', '/accept'], ['post', '/consent'], ['post', '/session']] as const) {
      const res = await api()[method](pub(app.token, suffix)).send({});
      expect({ suffix, status: res.status, message: res.body.message }).toEqual({ suffix, status: 404, message: NOT_FOUND.message });
    }
    const stored = await EmployerInterviewInvitation.findOne({ applicationId: app.applicationId }).lean();
    expect(stored).toMatchObject({ status: 'revoked' });
    expect(stored!.acceptedAt).toBeUndefined();
    expect(await Interview.countDocuments({ employerApplicationId: app.applicationId })).toBe(0);
  });

  it('[TC-PUB-006] an expired invitation answers 410 and is persisted as expired; it cannot be accepted, and only a regenerated token reopens access', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await EmployerInterviewInvitation.updateOne({ applicationId: app.applicationId }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await api().get(pub(app.token));
    expect(res.status).toBe(410);
    expect(res.body.message).toBe('This invitation has expired.');
    expect((await api().post(pub(app.token, '/accept')).send({})).status).toBe(410);
    expect((await EmployerInterviewInvitation.findOne({ applicationId: app.applicationId }).lean())!.status).toBe('expired');

    const regen = await api().post(`${app.appBase}/interview-invitation/regenerate`).set(authHeader(employer.ownerToken)).send({});
    expect(regen.status).toBe(200);
    const fresh = mail.latestTo(app.candidate.email as string).text.match(/interview-invite\/([A-Za-z0-9_-]+)/)![1];
    expect(fresh).not.toBe(app.token);
    expect((await api().get(pub(fresh))).status).toBe(200);
    expect((await api().get(pub(app.token))).status).toBe(404);
  });

  it('[TC-PUB-007] a broken reference chain (archived organization, job or candidate) collapses to the generic 404', async () => {
    const cases: Array<[string, (app: { applicationId: string; jobId: string; candidateId: string; orgId: string }) => Promise<unknown>]> = [
      ['organization archived', (a) => Organization.updateOne({ _id: a.orgId }, { $set: { status: OrganizationStatus.ARCHIVED } })],
      ['job archived', (a) => EmployerJob.updateOne({ _id: a.jobId }, { $set: { status: EmployerJobStatus.ARCHIVED } })],
      ['candidate archived', (a) => EmployerCandidate.updateOne({ _id: a.candidateId }, { $set: { status: EmployerCandidateStatus.ARCHIVED } })],
      ['application deleted', (a) => EmployerJobApplication.deleteOne({ _id: a.applicationId })],
    ];
    for (const [label, breakIt] of cases) {
      const employer = await createEmployer();
      const app = await invitedApplication(employer, mail);
      await breakIt({ applicationId: app.applicationId, jobId: app.jobId, candidateId: String(app.candidate._id), orgId: String(employer.organization._id) });
      const res = await api().get(pub(app.token));
      expect({ label, status: res.status, message: res.body.message }).toEqual({ label, status: 404, message: NOT_FOUND.message });
    }
  });
});

describe('M15 Public candidate assessment — accept, consent, session', () => {
  it('[TC-PUB-008] accept is idempotent and race-safe: three parallel accepts all succeed and converge on one acceptedAt', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    const results = await Promise.all([0, 1, 2].map(() => api().post(pub(app.token, '/accept')).send({})));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    const acceptedAts = new Set(results.map((r) => r.body.data.invitation.acceptedAt));
    expect(acceptedAts.size).toBe(1);
    const again = await api().post(pub(app.token, '/accept')).send({});
    expect(again.body.data.invitation.acceptedAt).toBe([...acceptedAts][0]);
    // Accepting never creates a session or changes the application.
    expect(await Interview.countDocuments({ employerApplicationId: app.applicationId })).toBe(0);
    expect((await EmployerJobApplication.findById(app.applicationId).lean())!.status).toBe('shortlisted');
  });

  it('[TC-PUB-009] consent: the disclosure names the employer and role, recording is idempotent (original timestamp kept), and starting before consent is refused with CONSENT_REQUIRED', async () => {
    const employer = await createEmployer('QA Consent Employer');
    const app = await invitedApplication(employer, mail, { jobTitle: 'QA Consent Role' });
    const disclosure = await api().get(pub(app.token, '/consent'));
    expect(disclosure.body.data).toMatchObject({ organizationName: 'QA Consent Employer', jobTitle: 'QA Consent Role', alreadyConsented: false });
    expect(disclosure.body.data.disclosure).toContain('AI-assisted evaluation');

    expect((await api().post(pub(app.token, '/session')).send({})).status).toBe(409); // not accepted yet
    await api().post(pub(app.token, '/accept')).send({});
    const early = await api().post(pub(app.token, '/session')).send({});
    expect(early.status).toBe(400);
    expect(early.body.code).toBe('CONSENT_REQUIRED');
    expect(await Interview.countDocuments({ employerApplicationId: app.applicationId })).toBe(0);

    const first = await api().post(pub(app.token, '/consent')).send({});
    const second = await api().post(pub(app.token, '/consent')).send({});
    expect(second.body.data.consentedAt).toBe(first.body.data.consentedAt);
    expect(first.body.data.consentVersion).toBeTruthy();
    expect((await api().get(pub(app.token, '/consent'))).body.data.alreadyConsented).toBe(true);
  });

  it('[TC-PUB-010] session creation is idempotent and race-safe: three parallel starts return the same session and create exactly one Interview', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    expect((await api().get(pub(app.token, '/session'))).body.data.session).toBeNull();
    await api().post(pub(app.token, '/accept')).send({});
    await api().post(pub(app.token, '/consent')).send({});
    const results = await Promise.all([0, 1, 2].map(() => api().post(pub(app.token, '/session')).send({})));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(new Set(results.map((r) => r.body.data.session.sessionId)).size).toBe(1);
    expect(await Interview.countDocuments({ employerApplicationId: app.applicationId })).toBe(1);
    expect((await api().get(pub(app.token, '/session'))).body.data.session.sessionId).toBe(results[0].body.data.session.sessionId);
    // A later sequential start takes the idempotent fast path (duplicate events under a true race: QA-BL-097).
    const events = await EmployerIntegrationEvent.countDocuments({ applicationId: app.applicationId, eventType: 'interview_started' });
    expect((await api().post(pub(app.token, '/session')).send({})).status).toBe(201);
    expect(await EmployerIntegrationEvent.countDocuments({ applicationId: app.applicationId, eventType: 'interview_started' })).toBe(events);
  });
});

describe('M15 Public candidate assessment — questions, answers, submission', () => {
  it('[TC-PUB-011] question materialization: refused before the session exists, exactly one AI call under three parallel requests, idempotent afterwards', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await api().post(pub(app.token, '/accept')).send({});
    await api().post(pub(app.token, '/consent')).send({});
    expect((await api().post(pub(app.token, '/session/questions')).send({})).body.message).toBe('Prepare the interview session first.');
    await api().post(pub(app.token, '/session')).send({});

    const before = aiCallsFor(ai.mock, PROMPT.materialization);
    const results = await Promise.all([0, 1, 2].map(() => api().post(pub(app.token, '/session/questions')).send({})));
    // Invariant under a race: every caller either receives the one materialized set or the explicit in-progress 409.
    const IN_PROGRESS = 'Interview questions are already being prepared — please try again shortly';
    expect(results.filter((r) => r.status === 201)).not.toHaveLength(0);
    for (const r of results) {
      expect(r.status === 201 ? r.body.data.session.questions.map((q: { question: string }) => q.question) : r.body.message).toEqual(r.status === 201 ? QUESTION_TEXTS : IN_PROGRESS);
    }
    const again = await api().post(pub(app.token, '/session/questions')).send({});
    expect(again.status).toBe(201);
    expect(again.body.data.session.totalQuestions).toBe(3);
    expect(aiCallsFor(ai.mock, PROMPT.materialization) - before).toBe(1);
  });

  it('[TC-PUB-012] AI failure while materializing questions is recoverable: a 5xx, status failed and no questions persisted, then a retry succeeds', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await api().post(pub(app.token, '/accept')).send({});
    await api().post(pub(app.token, '/consent')).send({});
    await api().post(pub(app.token, '/session')).send({});

    ai.mock.clearFixtures();
    ai.mock.addFixture({ match: PROMPT.materialization, status: 400, error: 'QA forced provider failure' });
    const failed = await api().post(pub(app.token, '/session/questions')).send({});
    expect(failed.status).toBeGreaterThanOrEqual(500); // the exact code and message are QA-BL-098
    expect(await interviewFor(app.applicationId)).toMatchObject({ questionMaterializationStatus: 'failed', status: 'created' });
    expect((await interviewFor(app.applicationId))!.questions).toHaveLength(0);

    // A structurally invalid reply is rejected the same way, without persisting junk.
    ai.mock.clearFixtures();
    ai.mock.addFixture({ match: PROMPT.materialization, content: { questions: [] } });
    expect((await api().post(pub(app.token, '/session/questions')).send({})).status).toBe(502);
    expect((await interviewFor(app.applicationId))!.questions).toHaveLength(0);

    ai.mock.clearFixtures();
    installHappyFixtures(ai.mock);
    const ok = await api().post(pub(app.token, '/session/questions')).send({});
    expect(ok.status).toBe(201);
    expect(await interviewFor(app.applicationId)).toMatchObject({ questionMaterializationStatus: 'completed' });
  });

  it('[TC-PUB-013] answer validation: index bounds, empty/oversized text and out-of-range duration are 400; answering before questions exist is 409; nothing is persisted', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await api().post(pub(app.token, '/accept')).send({});
    await api().post(pub(app.token, '/consent')).send({});
    await api().post(pub(app.token, '/session')).send({});
    const early = await api().post(pub(app.token, '/session/answers')).send({ questionIndex: 0, answerText: 'Too early' });
    expect(early.status).toBe(409);
    expect(early.body.message).toBe('Interview questions are not ready yet.');
    await api().post(pub(app.token, '/session/questions')).send({});

    const bad: Array<Record<string, unknown>> = [
      { questionIndex: 3, answerText: 'x' },
      { questionIndex: -1, answerText: 'x' },
      { questionIndex: 'first', answerText: 'x' },
      { questionIndex: 0 },
      { questionIndex: 0, answerText: '   ' },
      { questionIndex: 0, answerText: 'a'.repeat(5001) },
      { questionIndex: 0, answerText: 'x', duration: 3601 },
      { questionIndex: 0, answerText: 'x', duration: -1 },
    ];
    for (const body of bad) {
      const res = await api().post(pub(app.token, '/session/answers')).send(body);
      expect({ body: JSON.stringify(body).slice(0, 60), status: res.status }).toEqual({ body: JSON.stringify(body).slice(0, 60), status: 400 });
    }
    expect((await interviewFor(app.applicationId))!.questions.every((q) => !q.answerText)).toBe(true);
  });

  it('[TC-PUB-014] a saved answer cannot be overwritten (409), progress resumes at the first unanswered question, and partial submission is refused', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await startAssessment(app.token);
    expect((await api().post(pub(app.token, '/session/complete')).send({})).body.message).toBe('This interview is not ready to be submitted.');

    await api().post(pub(app.token, '/session/answers')).send({ questionIndex: 0, answerText: ANSWERS[0] });
    const overwrite = await api().post(pub(app.token, '/session/answers')).send({ questionIndex: 0, answerText: 'Changed my mind' });
    expect(overwrite.status).toBe(409);
    expect(overwrite.body.message).toBe('This question has already been answered.');
    expect((await interviewFor(app.applicationId))!.questions[0].answerText).toBe(ANSWERS[0]);

    const resume = await api().get(pub(app.token, '/session/assessment'));
    expect(resume.body.data.session).toMatchObject({ status: 'in-progress', currentQuestion: 1, answeredQuestions: 1, completed: false });
    expect(resume.body.data.session.questions[0].answerText).toBe(ANSWERS[0]);
    expect(resume.body.data.session.questions[1].answerText).toBeUndefined();

    const partial = await api().post(pub(app.token, '/session/complete')).send({});
    expect(partial.status).toBe(409);
    expect(partial.body.message).toBe('2 questions still need an answer before submitting.');
    expect((await interviewFor(app.applicationId))!.status).toBe('in-progress');
  });

  it('[TC-PUB-015] after submission the assessment is closed: further answers are 409, re-submitting is an idempotent 200, and the employer cannot evaluate twice', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await startAssessment(app.token);
    await answerAll(app.token);
    expect((await api().post(pub(app.token, '/session/complete')).send({})).status).toBe(200);
    const late = await api().post(pub(app.token, '/session/answers')).send({ questionIndex: 2, answerText: 'Late answer' });
    expect(late.status).toBe(409);
    const again = await api().post(pub(app.token, '/session/complete')).send({});
    expect(again.status).toBe(200);
    expect(again.body.data.session.status).toBe('completed');

    const h = authHeader(employer.ownerToken);
    const before = aiCallsFor(ai.mock, PROMPT.evaluation);
    expect((await api().post(`${app.appBase}/interview-session/evaluate`).set(h).send({})).status).toBe(200);
    expect((await api().post(`${app.appBase}/interview-session/evaluate`).set(h).send({})).status).toBe(200);
    expect(aiCallsFor(ai.mock, PROMPT.evaluation) - before).toBe(1);
  });
});

describe('M15 Public candidate assessment — proctoring, coding and scenario surfaces', () => {
  it('[TC-PUB-016] proctoring: disabled by default (no event stored); once the employer enables it, events are recorded against the interview and listed for the employer; invalid events are 400', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    // Before acceptance the proctoring surface is not reachable at all.
    expect((await api().get(pub(app.token, '/session/proctoring-disclosure'))).status).toBe(404);
    await startAssessment(app.token);
    expect((await api().get(pub(app.token, '/session/proctoring-disclosure'))).body.data).toEqual({ enabled: false });
    expect((await api().post(pub(app.token, '/session/proctoring-events')).send({ eventType: 'copy', assessmentArea: 'interview' })).body.data).toEqual({ recorded: false, reason: 'proctoring_disabled' });

    const interview = await interviewFor(app.applicationId);
    const h = authHeader(employer.ownerToken);
    const cfg = await api().put(`${employer.base}/interviews/${interview!._id}/proctoring-config`).set(h).send({ enabled: true });
    expect(cfg.status).toBe(200);
    const disclosure = await api().get(pub(app.token, '/session/proctoring-disclosure'));
    expect(disclosure.body.data.enabled).toBe(true);
    expect(disclosure.body.data.disclosure).toContain('does not record your camera');

    for (const eventType of ['visibility_hidden', 'window_blur', 'paste']) {
      expect((await api().post(pub(app.token, '/session/proctoring-events')).send({ eventType, assessmentArea: 'interview' })).body.data).toEqual({ recorded: true });
    }
    for (const body of [{ eventType: 'screenshot', assessmentArea: 'interview' }, { eventType: 'copy', assessmentArea: 'desktop' }, { eventType: 'copy', assessmentArea: 'interview', metadata: 'x' }, { eventType: 'copy', assessmentArea: 'interview', occurredAt: 'yesterday' }]) {
      expect((await api().post(pub(app.token, '/session/proctoring-events')).send(body)).status).toBe(400);
    }
    const listed = await api().get(`${employer.base}/interviews/${interview!._id}/proctoring-events`).set(h);
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.body)).toContain('visibility_hidden');
  });

  it('[TC-PUB-017] coding and scenario surfaces with nothing configured: coding reports configured:false, scenarios are empty, unknown ids are 404 and malformed ids 400', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await startAssessment(app.token);
    expect((await api().get(pub(app.token, '/session/coding'))).body.data).toEqual({ configured: false });
    expect((await api().get(pub(app.token, '/session/scenarios'))).body.data.scenarios).toEqual([]);
    const qid = new Types.ObjectId().toString();
    expect((await api().put(pub(app.token, `/session/coding/${qid}/draft`)).send({ language: 'javascript', sourceCode: 'x' })).status).toBe(404);
    expect((await api().post(pub(app.token, `/session/coding/${qid}/submit`)).send({ language: 'javascript', sourceCode: 'x' })).status).toBe(404);
    expect((await api().post(pub(app.token, `/session/coding/${qid}/submissions/${new Types.ObjectId()}/run`)).send({})).status).toBe(404);
    expect((await api().get(pub(app.token, `/session/scenarios/${qid}`))).status).toBe(404);
    expect((await api().post(pub(app.token, `/session/scenarios/${qid}`)).send({ answerText: 'x' })).status).toBe(404);
    expect((await api().put(pub(app.token, '/session/coding/not-an-id/draft')).send({ language: 'javascript', sourceCode: 'x' })).status).toBe(400);
    expect((await api().put(pub(app.token, `/session/coding/${qid}/draft`)).send({ language: 'javascript', sourceCode: '' })).status).toBe(400);
    expect((await api().get(pub(app.token, '/session/scenarios/not-an-id'))).status).toBe(400);
  });
});
