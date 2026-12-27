/**
 * Candidate assessment evaluation and reports (QA Phase 2, group G, modules M11/M15) on REAL completed interviews:
 * question-level AI evaluation, the deterministic result, the evidence matrix, the AI follow-up plan, the AI narrative
 * report, PDF export, recruiter reviews and finalization — ordering preconditions, idempotency (no repeated AI spend),
 * AI failure and recovery with no partial writes, roles and tenant isolation.
 *
 * PDF rendering needs a local Chrome binary (puppeteer) that is not installed in this environment; the export route is
 * exercised with the renderer replaced at the PDFService boundary, so the PDF bytes themselves are NOT verified.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { api } from '../helpers/app';
import { authHeader } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import {
  EVALUATION_REPLY,
  PROMPT,
  aiCallsFor,
  answerAll,
  createEmployer,
  installHappyFixtures,
  invitedApplication,
  pub,
  staff,
  startAssessment,
  startHiringAIMock,
  Employer,
  PreparedApplication,
} from './fixtures';
import { PDFService } from '../../../src/services/PDFService';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import Interview from '../../../src/models/interview.model';
import EmployerHiringAssessmentResult from '../../../src/models/EmployerHiringAssessmentResult.model';
import EmployerHiringFollowUpPlan from '../../../src/models/EmployerHiringFollowUpPlan.model';
import EmployerHiringAssessmentReport from '../../../src/models/EmployerHiringAssessmentReport.model';
import EmployerHiringAssessmentFinalization from '../../../src/models/EmployerHiringAssessmentFinalization.model';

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

const failStage = (stage: RegExp) => {
  ai.mock.clearFixtures();
  ai.mock.addFixture({ match: stage, status: 400, error: 'QA forced provider failure' });
  installHappyFixtures(ai.mock);
};
const restoreFixtures = () => {
  ai.mock.clearFixtures();
  installHappyFixtures(ai.mock);
};

/** A real interview that the candidate answered and submitted with the emailed token. */
async function completedAssessment(employer: Employer): Promise<PreparedApplication & { token: string }> {
  const app = await invitedApplication(employer, mail);
  await startAssessment(app.token);
  await answerAll(app.token);
  await api().post(pub(app.token, '/session/complete')).send({});
  return app;
}

const post = (app: PreparedApplication, token: string, step: string, body: Record<string, unknown> = {}) =>
  api().post(`${app.appBase}/interview-session/${step}`).set(authHeader(token)).send(body);
const get = (app: PreparedApplication, token: string, step: string) => api().get(`${app.appBase}/interview-session/${step}`).set(authHeader(token));

describe('M11/M15 Evaluation (AI)', () => {
  it('[TC-ASMT-029] the employer reads the live session, questions with evaluation metadata and answers before evaluation; evaluation before submission is 409', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await startAssessment(app.token);
    await api().post(pub(app.token, '/session/answers')).send({ questionIndex: 0, answerText: 'Partial answer for the first question.' });
    const t = employer.ownerToken;
    expect((await api().get(`${app.appBase}/interview-session`).set(authHeader(t))).body.data.session).toMatchObject({ status: 'in-progress' });
    const questions = await get(app, t, 'questions');
    expect(questions.body.data.session.questions[0]).toMatchObject({ competencyNames: ['API Design'], evaluationIntent: 'Reveal applied reasoning' });
    const answers = await get(app, t, 'answers');
    expect(answers.status).toBe(200);
    expect(JSON.stringify(answers.body)).toContain('Partial answer for the first question.');
    const early = await post(app, t, 'evaluate');
    expect(early.status).toBe(409);
    expect(early.body.message).toBe('This interview must be completed before it can be evaluated.');
    expect(aiCallsFor(ai.mock, PROMPT.evaluation)).toBe(0);
  });

  it('[TC-ASMT-030] evaluation failure is recoverable: provider error leaves the interview COMPLETED with hiringEvaluationStatus failed and no per-question evaluation; a retry evaluates all answers', async () => {
    const employer = await createEmployer();
    const app = await completedAssessment(employer);
    failStage(PROMPT.evaluation);
    const failed = await post(app, employer.ownerToken, 'evaluate');
    expect(failed.status).toBeGreaterThanOrEqual(500); // exact code/message: QA-BL-098
    let interview = await Interview.findOne({ employerApplicationId: app.applicationId });
    expect(interview).toMatchObject({ status: 'completed', hiringEvaluationStatus: 'failed' });
    expect(interview!.questions.every((q) => !q.evaluation)).toBe(true);

    restoreFixtures();
    expect((await post(app, employer.ownerToken, 'evaluate')).status).toBe(200);
    interview = await Interview.findOne({ employerApplicationId: app.applicationId });
    expect(interview).toMatchObject({ status: 'evaluated', hiringEvaluationStatus: 'completed' });
    expect(interview!.questions.map((q) => q.evaluation?.hiringRubricScore)).toEqual([5, 2, 4]);
  });

  it('[TC-ASMT-031] evaluation is all-or-nothing: a reply missing one question or with an out-of-range score is a 502 and persists nothing', async () => {
    const employer = await createEmployer();
    const app = await completedAssessment(employer);
    const bad = [
      { evaluations: EVALUATION_REPLY.evaluations.slice(0, 2) },
      { evaluations: EVALUATION_REPLY.evaluations.map((e, i) => (i === 1 ? { ...e, overallScore: 9 } : e)) },
    ];
    for (const reply of bad) {
      ai.mock.clearFixtures();
      ai.mock.addFixture({ match: PROMPT.evaluation, content: reply });
      expect((await post(app, employer.ownerToken, 'evaluate')).status).toBe(502);
      const interview = await Interview.findOne({ employerApplicationId: app.applicationId });
      expect(interview).toMatchObject({ status: 'completed', hiringEvaluationStatus: 'failed' });
      expect(interview!.questions.every((q) => !q.evaluation)).toBe(true);
    }
  });

  it('[TC-ASMT-032] competency scores the question was not tagged with are dropped, never persisted', async () => {
    const employer = await createEmployer();
    const app = await completedAssessment(employer);
    ai.mock.clearFixtures();
    ai.mock.addFixture({
      match: PROMPT.evaluation,
      content: { evaluations: EVALUATION_REPLY.evaluations.map((e) => ({ ...e, competencyScores: [...e.competencyScores, { competencyName: 'Invented Skill', score: 5, evidence: [], missingEvidence: [] }] })) },
    });
    expect((await post(app, employer.ownerToken, 'evaluate')).status).toBe(200);
    const interview = await Interview.findOne({ employerApplicationId: app.applicationId });
    expect(interview!.questions.map((q) => q.evaluation?.hiringCompetencyScores?.map((c) => c.competencyName))).toEqual([['API Design'], ['Data Modelling'], ['Team Communication']]);
  });
});

describe('M11/M15 Result, evidence, follow-up plan and report', () => {
  it('[TC-ASMT-033] each stage refuses to run before its prerequisite (409) and reads return null until generated', async () => {
    const employer = await createEmployer();
    const app = await completedAssessment(employer);
    const t = employer.ownerToken;
    for (const step of ['result', 'evidence', 'follow-up-plan', 'report']) {
      expect({ step, status: (await post(app, t, step)).status }).toEqual({ step, status: 409 });
    }
    expect((await get(app, t, 'result')).body.data.result).toBeNull();
    await post(app, t, 'evaluate');
    for (const step of ['evidence', 'follow-up-plan', 'report']) {
      expect({ step, status: (await post(app, t, step)).status }).toEqual({ step, status: 409 });
    }
    await post(app, t, 'result');
    for (const step of ['follow-up-plan', 'report']) {
      expect({ step, status: (await post(app, t, step)).status }).toEqual({ step, status: 409 });
    }
    await post(app, t, 'evidence');
    const noPlan = await post(app, t, 'report');
    expect(noPlan.status).toBe(409);
    expect(noPlan.body.message).toBe('Follow-up plan is not ready yet.');
    const notReady = await post(app, t, 'finalization');
    expect(notReady.body.message).toBe('Assessment package is not ready to be finalized yet.');
  });

  it('[TC-ASMT-034] result is the deterministic JD-weighted aggregate (74 = (5×40 + 2×35 + 4×25) / 5), idempotent, and the evidence matrix flags only the weak critical competency', async () => {
    const employer = await createEmployer();
    const app = await completedAssessment(employer);
    const t = employer.ownerToken;
    await post(app, t, 'evaluate');
    const result = await post(app, t, 'result');
    expect(result.status).toBe(201);
    expect(result.body.data.result.result).toMatchObject({ overallScore: 74, averageRubricScore: 3.7, assessedWeight: 100, competencyCoveragePercent: 100 });
    expect((await post(app, t, 'result')).body.data.result.id).toBe(result.body.data.result.id);
    expect(await EmployerHiringAssessmentResult.countDocuments({ applicationId: app.applicationId })).toBe(1);

    const evidence = await post(app, t, 'evidence');
    const flagged = evidence.body.data.evidence.matrix.competencies.filter((c: { requiresFollowUp: boolean }) => c.requiresFollowUp).map((c: { competencyName: string }) => c.competencyName);
    expect(flagged).toEqual(['Data Modelling']);
    expect((await get(app, t, 'evidence')).body.data.evidence.id).toBe(evidence.body.data.evidence.id);
  });

  it('[TC-ASMT-035] the follow-up plan only keeps flagged competencies from the AI reply; an AI failure leaves a failed plan that a retry completes with a single row', async () => {
    const employer = await createEmployer();
    const app = await completedAssessment(employer);
    const t = employer.ownerToken;
    for (const step of ['evaluate', 'result', 'evidence']) await post(app, t, step);
    failStage(PROMPT.followUp);
    expect((await post(app, t, 'follow-up-plan')).status).toBeGreaterThanOrEqual(500);
    expect((await EmployerHiringFollowUpPlan.findOne({ applicationId: app.applicationId }).lean())!.status).toBe('failed');

    restoreFixtures();
    const plan = await post(app, t, 'follow-up-plan');
    expect(plan.status).toBe(201);
    expect(plan.body.data.followUpPlan.plan.competencies.map((c: { competencyName: string }) => c.competencyName)).toEqual(['Data Modelling']);
    expect(await EmployerHiringFollowUpPlan.countDocuments({ applicationId: app.applicationId })).toBe(1);
  });

  it('[TC-ASMT-036] the report pins scores from the deterministic result (never from AI), is generated once, recovers from an AI failure, and an all-empty AI reply fails closed', async () => {
    const employer = await createEmployer();
    const app = await completedAssessment(employer);
    const t = employer.ownerToken;
    for (const step of ['evaluate', 'result', 'evidence', 'follow-up-plan']) await post(app, t, step);

    ai.mock.clearFixtures();
    ai.mock.addFixture({ match: PROMPT.report, content: { executiveSummary: '', competencySummaries: [], overallScore: 100 } });
    expect((await post(app, t, 'report')).status).toBe(502);
    expect((await EmployerHiringAssessmentReport.findOne({ applicationId: app.applicationId }).lean())!.status).toBe('failed');

    restoreFixtures();
    const before = aiCallsFor(ai.mock, PROMPT.report);
    const report = await post(app, t, 'report');
    expect(report.status).toBe(201);
    expect(report.body.data.hiringReport.report).toMatchObject({ overallScore: 74, averageRubricScore: 3.7, competencyCoveragePercent: 100 });
    expect(report.body.data.hiringReport.report.competencySummary.map((c: { competencyName: string; score: number }) => [c.competencyName, c.score])).toEqual([
      ['API Design', 5],
      ['Data Modelling', 2],
      ['Team Communication', 4],
    ]);
    expect((await post(app, t, 'report')).body.data.hiringReport.id).toBe(report.body.data.hiringReport.id);
    expect(aiCallsFor(ai.mock, PROMPT.report) - before).toBe(1);
    expect(await EmployerHiringAssessmentReport.countDocuments({ applicationId: app.applicationId })).toBe(1);
  });

  it('[TC-ASMT-037] report export returns a PDF attachment built from the stored report (renderer replaced at the PDFService boundary); before a report exists it is 404', async () => {
    const employer = await createEmployer();
    const app = await completedAssessment(employer);
    const t = employer.ownerToken;
    const render = jest.spyOn(PDFService.prototype, 'generateHiringReportPDF').mockResolvedValue(Buffer.from('%PDF-1.4 qa'));
    expect((await get(app, t, 'report/export')).status).toBe(404);
    for (const step of ['evaluate', 'result', 'evidence', 'follow-up-plan', 'report']) await post(app, t, step);
    const res = await get(app, t, 'report/export').buffer(true);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe(`attachment; filename="hiring-report-${app.applicationId}.pdf"`);
    expect(render).toHaveBeenCalledTimes(1);
    expect(render.mock.calls[0][0]).toMatchObject({ overallScore: 74, executiveSummary: expect.stringContaining('QA executive summary') });
  });
});

describe('M11/M15 Reviews and finalization', () => {
  it('[TC-ASMT-038] reviews: each reviewer upserts their own review, notes are bounded; finalization requires the finalizer\'s own review, snapshots the package once and is idempotent', async () => {
    const employer = await createEmployer();
    const recruiter = await staff(employer, OrganizationMemberRole.RECRUITER);
    const app = await completedAssessment(employer);
    const t = employer.ownerToken;
    for (const step of ['evaluate', 'result', 'evidence', 'follow-up-plan', 'report']) await post(app, t, step);

    expect((await post(app, recruiter.token, 'report/reviews', { reviewNotes: 'n'.repeat(2001) })).status).toBe(400);
    const r1 = await post(app, recruiter.token, 'report/reviews', { reviewNotes: 'Looks consistent' });
    expect(r1.status).toBe(200);
    expect(r1.body.data.reviewSummary.currentUserReview).toMatchObject({ reviewerMembershipId: String(recruiter.member._id), status: 'reviewed' });
    await post(app, recruiter.token, 'report/reviews', { reviewNotes: 'Second pass' });
    const reviews = await get(app, t, 'report/reviews');
    expect(reviews.body.data.reviewSummary.reviews.filter((r: { reviewerMembershipId: string }) => r.reviewerMembershipId === String(recruiter.member._id))).toHaveLength(1);

    const readiness = await get(app, t, 'finalization');
    expect(readiness.body.data.finalization).toBeNull();
    // The finalizing member must have reviewed the report themselves.
    expect((await post(app, t, 'finalization')).body.message).toBe('Assessment package is not ready to be finalized yet.');
    await post(app, t, 'report/reviews', {});
    const fin = await post(app, t, 'finalization');
    expect(fin.status).toBe(201);
    expect(fin.body.data.finalization).toMatchObject({ finalizedByMembershipId: String(employer.ownerMember._id), snapshot: { overallScore: 74, evidenceSummary: { followUpCompetencyCount: 1 } } });
    const again = await post(app, t, 'finalization');
    expect(again.body.data.finalization.id).toBe(fin.body.data.finalization.id);
    expect(await EmployerHiringAssessmentFinalization.countDocuments({ applicationId: app.applicationId })).toBe(1);
    expect((await get(app, t, 'finalization')).body.data.finalization.id).toBe(fin.body.data.finalization.id);
  });

  it('[TC-ASMT-039] a member can neither read any report artifact (QA-BL-006: candidates:view required) nor evaluate, generate, review or finalize (403, no AI call)', async () => {
    const employer = await createEmployer();
    const member = await staff(employer, OrganizationMemberRole.MEMBER);
    const app = await completedAssessment(employer);
    const t = employer.ownerToken;
    for (const step of ['evaluate', 'result', 'evidence', 'follow-up-plan', 'report']) await post(app, t, step);
    for (const step of ['', '/questions', '/answers', '/result', '/evidence', '/follow-up-plan', '/report', '/report/reviews', '/finalization']) {
      // Phase 2D / QA-BL-006: was 200 for a plain member; candidate-derived reads now need candidates:view.
      expect({ step, status: (await api().get(`${app.appBase}/interview-session${step}`).set(authHeader(member.token))).status }).toEqual({ step, status: 403 });
      expect({ step, status: (await api().get(`${app.appBase}/interview-session${step}`).set(authHeader(t))).status }).toEqual({ step, status: 200 });
    }
    const calls = ai.mock.calls.length;
    for (const step of ['evaluate', 'result', 'evidence', 'follow-up-plan', 'report', 'report/reviews', 'finalization']) {
      expect({ step, status: (await post(app, member.token, step)).status }).toEqual({ step, status: 403 });
    }
    expect(ai.mock.calls.length).toBe(calls);
  });

  it('[TC-ASMT-040] another employer can neither read nor build org A\'s assessment report through its own URL (404) or A\'s URL (403)', async () => {
    const a = await createEmployer('QA Tenant A');
    const b = await createEmployer('QA Tenant B');
    const appA = await completedAssessment(a);
    for (const step of ['evaluate', 'result', 'evidence', 'follow-up-plan', 'report']) await post(appA, a.ownerToken, step);
    const viaB = `${b.base}/applications/${appA.applicationId}/interview-session`;
    const hb = authHeader(b.ownerToken);
    for (const step of ['', '/answers', '/report', '/report/export', '/result']) {
      expect({ step, status: (await api().get(`${viaB}${step}`).set(hb)).status }).toEqual({ step, status: 404 });
    }
    expect((await api().post(`${viaB}/finalization`).set(hb).send({})).status).toBe(404);
    expect((await api().get(`${appA.appBase}/interview-session/report`).set(hb)).status).toBe(403);
  });
});
