/**
 * QA Phase 2, group D — AI evaluation of an executed coding attempt, the deterministic coding report, and the complete
 * multi-role coding-assessment workflow:
 *   POST/GET /api/v1/organizations/:organizationId/interviews/:interviewId/coding-submissions/:submissionId/evaluate
 *   POST     /api/v1/organizations/:organizationId/interviews/:interviewId/coding-report/build
 *   GET      /api/v1/organizations/:organizationId/interviews/:interviewId/coding-report
 *
 * AI calls go to this file's own instance of the local OpenAI mock (never the paid API); code execution goes to the
 * FakeExecutionProvider at the provider boundary. Both are therefore "mocked-only" verifications of the integrations.
 */
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader } from '../helpers/factories';
import EmployerCodingEvaluation from '../../../src/models/EmployerCodingEvaluation.model';
import EmployerCodingAssessmentReport from '../../../src/models/EmployerCodingAssessmentReport.model';
import EmployerCodingQuestion from '../../../src/models/EmployerCodingQuestion.model';
import EmployerJob from '../../../src/models/EmployerJob.model';
import Interview from '../../../src/models/interview.model';
import { OrganizationType } from '../../../src/constants/organization';
import {
  HIDDEN_INPUT,
  HIDDEN_OUTPUT,
  hiringChain,
  orgWithStaff,
  OrgWithStaff,
  seedCodingQuestion,
  startedCodingSession,
  submittedAttempt,
} from './fixtures';
import { installFakeProvider } from './fakeExecutionProvider';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { startOpenAIMock } = require('../../../../qa/mocks/openai-server');

interface MockCall {
  path: string;
  body: { messages?: Array<{ content: string }> } | null;
}
interface OpenAIMock {
  baseURL: string;
  calls: MockCall[];
  addFixture(fixture: { match?: RegExp | string; content?: string; status?: number; error?: string }): void;
  reset(): void;
  close(): Promise<void>;
}

const EVAL_PROMPT = /evaluating ONE candidate's submitted CODE/;
const HIDDEN_ACTUAL = 'HIDDEN-ACTUAL-OUTPUT-31aa';
const AI_EVALUATION = JSON.stringify({
  correctness: { assessment: 'strong' },
  codeQuality: { readability: 'strong', maintainability: 'sufficient', structure: 'excellent-not-a-level' },
  reasoning: { algorithmChoice: 'sufficient', complexityAwareness: 'limited', edgeCaseHandling: 'insufficient' },
  strengths: ['Clear variable names', 'clear variable names', '  '],
  concerns: ['No input validation'],
  evidence: ['Uses map/split to parse input'],
  competencyEvidence: [
    { competencyName: 'Problem Solving', evidenceState: 'sufficient', evidence: ['Correct decomposition'] },
    { competencyName: 'Telepathy', evidenceState: 'strong', evidence: ['invented'] },
  ],
  summary: 'Readable solution that misses edge cases.',
});

let mock: OpenAIMock;
let previousBase: string | undefined;
let acme: OrgWithStaff;
let rival: OrgWithStaff;

beforeAll(async () => {
  mock = await startOpenAIMock({ port: 0 });
  previousBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL = mock.baseURL;
  acme = await orgWithStaff(OrganizationType.COMPANY);
  rival = await orgWithStaff(OrganizationType.COMPANY);
});
afterAll(async () => {
  process.env.OPENAI_BASE_URL = previousBase;
  await mock.close();
});
beforeEach(() => mock.reset());
afterEach(() => jest.restoreAllMocks());

const orgUrl = (orgId: string, interviewId: Types.ObjectId | string) => `/api/v1/organizations/${orgId}/interviews/${interviewId}`;

/** A submitted attempt for a question with competencies; `passHidden` decides the fake sandbox's hidden-test verdict. */
async function executedAttempt(options: { passHidden: boolean; run?: boolean } = { passHidden: false }) {
  const chain = await hiringChain(acme.organization, acme.owner.member);
  const { question, testCases } = await seedCodingQuestion(acme.organization, acme.owner.member, chain.jobId);
  await EmployerCodingQuestion.updateOne({ _id: question._id }, { $set: { competencyNames: ['Problem Solving', 'Code Quality'] } });
  const session = await startedCodingSession(acme.organization, chain, [question._id]);
  const submission = await submittedAttempt(acme.organization, chain, session, question._id);
  const fake = installFakeProvider();
  fake.behaviour = (job) => ({
    available: true,
    results: job.testCases.map((t) => ({
      testCaseId: t.testCaseId,
      status: t.testCaseId === testCases[1]._id.toString() && !options.passHidden ? 'failed' : 'passed',
      actualOutput: t.testCaseId === testCases[1]._id.toString() ? HIDDEN_ACTUAL : t.expectedOutput,
    })),
  });
  if (options.run !== false) {
    const run = await api().post(`/api/v1/public/employer-interview-invitations/${chain.token}/session/coding/${question._id}/submissions/${submission._id}/run`);
    expect(run.status).toBe(200);
  }
  const evaluateUrl = `${orgUrl(acme.orgId, chain.interviewId)}/coding-submissions/${submission._id}/evaluate`;
  return { chain, question, session, submission, evaluateUrl, fake };
}

describe('Coding evaluation (AI, local mock)', () => {
  it('[TC-CODE-060] an attempt without a completed execution cannot be evaluated (409) and no AI call is made', async () => {
    const { evaluateUrl, submission } = await executedAttempt({ passHidden: true, run: false });
    const res = await api().post(evaluateUrl).set(authHeader(acme.owner.token));
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('This submission has not been successfully executed yet.');
    expect(mock.calls).toHaveLength(0);
    expect(await EmployerCodingEvaluation.countDocuments({ submissionId: submission._id })).toBe(0);
  });

  it('[TC-CODE-061] a recruiter evaluates an executed attempt: pass rate comes from execution (never the model), "strong" is clamped at 50%, unknown competencies dropped, missing ones not_observed; usage and cost are recorded', async () => {
    mock.addFixture({ match: EVAL_PROMPT, content: AI_EVALUATION });
    const { evaluateUrl, submission, chain } = await executedAttempt({ passHidden: false });
    const res = await api().post(evaluateUrl).set(authHeader(acme.recruiter.token));

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      evaluated: true,
      status: 'completed',
      correctness: { executionPassPercent: 50, assessment: 'sufficient' },
      codeQuality: { readability: 'strong', maintainability: 'sufficient', structure: 'insufficient' },
      reasoning: { algorithmChoice: 'sufficient', complexityAwareness: 'limited', edgeCaseHandling: 'insufficient' },
      strengths: ['Clear variable names'],
      summary: 'Readable solution that misses edge cases.',
    });
    expect(res.body.data.competencyEvidence).toEqual([
      { competencyName: 'Problem Solving', evidenceState: 'sufficient', evidence: ['Correct decomposition'] },
      { competencyName: 'Code Quality', evidenceState: 'not_observed', evidence: [] },
    ]);

    const evalCalls = mock.calls.filter((c) => c.path === '/v1/chat/completions');
    expect(evalCalls).toHaveLength(1);
    const prompt = JSON.stringify(evalCalls[0].body);
    expect(prompt).toContain(submission.sourceCode.split('\n')[0]);
    for (const secret of [HIDDEN_INPUT, HIDDEN_OUTPUT, HIDDEN_ACTUAL]) expect(prompt).not.toContain(secret);

    const stored = await EmployerCodingEvaluation.findOne({ submissionId: submission._id }).lean();
    expect(stored!.aiUsage).toMatchObject({ provider: 'openai' });
    expect(stored!.aiUsage!.totalTokens).toBeGreaterThan(0);
    const interview = await Interview.findById(chain.interviewId).lean();
    const usageCalls = (interview as unknown as { aiUsage?: { calls?: Array<{ operation: string }> } }).aiUsage?.calls ?? [];
    expect(usageCalls.map((c) => c.operation)).toEqual(['hiring-coding-evaluation']);
  });

  it('[TC-CODE-062] evaluation is idempotent: a second POST returns the stored evaluation without another AI call; GET returns it to a recruiter, never to a plain member (QA-BL-006)', async () => {
    mock.addFixture({ match: EVAL_PROMPT, content: AI_EVALUATION });
    const { evaluateUrl, submission } = await executedAttempt({ passHidden: true });
    // QA-BL-006 (Phase 2D policy): candidate coding data needs candidates:view; a plain member is refused.
    await api().get(evaluateUrl).set(authHeader(acme.member.token)).expect(403);
    const before = await api().get(evaluateUrl).set(authHeader(acme.recruiter.token));
    expect(before.body.data).toEqual({ evaluated: false });
    const first = await api().post(evaluateUrl).set(authHeader(acme.owner.token));
    const second = await api().post(evaluateUrl).set(authHeader(acme.owner.token));
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(second.body.data).toEqual(first.body.data);
    expect(first.body.data.correctness).toEqual({ executionPassPercent: 100, assessment: 'strong' });
    expect(mock.calls.filter((c) => c.path === '/v1/chat/completions')).toHaveLength(1);
    // QA-BL-006 (Phase 2D policy): candidate coding data needs candidates:view; a plain member is refused.
    await api().get(evaluateUrl).set(authHeader(acme.member.token)).expect(403);
    const read = await api().get(evaluateUrl).set(authHeader(acme.recruiter.token));
    expect(read.status).toBe(200);
    expect(read.body.data).toEqual(first.body.data);
    expect(await EmployerCodingEvaluation.countDocuments({ submissionId: submission._id })).toBe(1);
  });

  it('[TC-CODE-063] an AI provider failure leaves a failed evaluation with a safe message (no provider text); a later retry re-uses the row and completes', async () => {
    mock.addFixture({ match: EVAL_PROMPT, status: 400, error: 'QA forced provider rejection' });
    const { evaluateUrl, submission } = await executedAttempt({ passHidden: true });
    const failed = await api().post(evaluateUrl).set(authHeader(acme.owner.token));
    expect(failed.status).toBeGreaterThanOrEqual(500);
    const failedRow = await EmployerCodingEvaluation.findOne({ submissionId: submission._id }).lean();
    expect(failedRow).toMatchObject({ status: 'failed', errorMessage: 'Coding evaluation failed' });
    const read = await api().get(evaluateUrl).set(authHeader(acme.owner.token));
    expect(read.body.data).toEqual({ evaluated: true, status: 'failed', errorMessage: 'Coding evaluation failed' });

    mock.reset();
    mock.addFixture({ match: EVAL_PROMPT, content: AI_EVALUATION });
    const retried = await api().post(evaluateUrl).set(authHeader(acme.owner.token));
    expect(retried.status).toBe(200);
    expect(retried.body.data.status).toBe('completed');
    const rows = await EmployerCodingEvaluation.find({ submissionId: submission._id }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('completed');
    expect(rows[0].errorMessage).toBeUndefined();
  });

  it('[TC-CODE-064] a member cannot trigger an evaluation (403); another company gets 403 on our route and 404 through its own', async () => {
    const { evaluateUrl, chain, submission } = await executedAttempt({ passHidden: true });
    expect((await api().post(evaluateUrl).set(authHeader(acme.member.token))).status).toBe(403);
    expect((await api().post(evaluateUrl).set(authHeader(rival.owner.token))).status).toBe(403);
    const rivalUrl = `${orgUrl(rival.orgId, chain.interviewId)}/coding-submissions/${submission._id}/evaluate`;
    expect((await api().post(rivalUrl).set(authHeader(rival.owner.token))).status).toBe(404);
    expect(mock.calls).toHaveLength(0);
    expect(await EmployerCodingEvaluation.countDocuments({ submissionId: submission._id })).toBe(0);
  });
});

describe('Coding assessment report (deterministic)', () => {
  it('[TC-CODE-065] report prerequisites: GET before build is {built:false}; build without a session or without submissions is 409; a member cannot build (403)', async () => {
    const chain = await hiringChain(acme.organization, acme.owner.member);
    const url = `${orgUrl(acme.orgId, chain.interviewId)}/coding-report`;
    // QA-BL-006 (Phase 2D policy): candidate coding data needs candidates:view; a plain member is refused.
    await api().get(url).set(authHeader(acme.member.token)).expect(403);
    const before = await api().get(url).set(authHeader(acme.recruiter.token));
    expect(before.status).toBe(200);
    expect(before.body.data).toEqual({ built: false });
    const noSession = await api().post(`${url}/build`).set(authHeader(acme.owner.token));
    expect(noSession.status).toBe(409);
    const { question } = await seedCodingQuestion(acme.organization, acme.owner.member, chain.jobId);
    await startedCodingSession(acme.organization, chain, [question._id]);
    const noAttempts = await api().post(`${url}/build`).set(authHeader(acme.owner.token));
    expect(noAttempts.status).toBe(409);
    expect(noAttempts.body.message).toBe('No coding attempt has been submitted for this interview yet.');
    expect((await api().post(`${url}/build`).set(authHeader(acme.member.token))).status).toBe(403);
    expect(await EmployerCodingAssessmentReport.countDocuments({ interviewId: chain.interviewId })).toBe(0);
  });

  it('[TC-CODE-066] only the latest attempt per question counts; unattempted questions are shown; rebuilding updates the single report in place', async () => {
    const chain = await hiringChain(acme.organization, acme.owner.member);
    const q1 = await seedCodingQuestion(acme.organization, acme.owner.member, chain.jobId, { title: 'Attempted twice' });
    const q2 = await seedCodingQuestion(acme.organization, acme.owner.member, chain.jobId, { title: 'Never attempted' });
    const session = await startedCodingSession(acme.organization, chain, [q1.question._id, q2.question._id]);
    const first = await submittedAttempt(acme.organization, chain, session, q1.question._id, { attemptNumber: 1, sourceCode: 'print(0)' });
    const second = await submittedAttempt(acme.organization, chain, session, q1.question._id, { attemptNumber: 2 });
    const fake = installFakeProvider();
    const runUrl = (id: Types.ObjectId) => `/api/v1/public/employer-interview-invitations/${chain.token}/session/coding/${q1.question._id}/submissions/${id}/run`;
    fake.behaviour = (job) => ({ available: true, results: job.testCases.map((t) => ({ testCaseId: t.testCaseId, status: job.sourceCode === 'print(0)' ? 'failed' : 'passed' })) });
    expect((await api().post(runUrl(first._id))).status).toBe(200);
    expect((await api().post(runUrl(second._id))).status).toBe(200);

    const url = `${orgUrl(acme.orgId, chain.interviewId)}/coding-report`;
    const built = await api().post(`${url}/build`).set(authHeader(acme.recruiter.token));
    expect(built.status).toBe(200);
    expect(built.body.data.execution).toMatchObject({
      assignedQuestionCount: 2,
      attemptedQuestionCount: 1,
      executedQuestionCount: 1,
      evaluatedQuestionCount: 0,
      totalSubmissionCount: 2,
      totalExecutionCount: 2,
      totalTests: 2,
      passedTests: 2,
      passPercent: 100,
    });
    expect(built.body.data.questions).toEqual([
      expect.objectContaining({ title: 'Attempted twice', submittedAttemptCount: 2, latestSubmissionId: second._id.toString(), executionStatus: 'completed', passPercent: 100 }),
      expect.objectContaining({ title: 'Never attempted', submittedAttemptCount: 0 }),
    ]);
    expect(JSON.stringify(built.body)).not.toMatch(/recommend|hire\b|ranking/i);

    const rebuilt = await api().post(`${url}/build`).set(authHeader(acme.owner.token));
    expect(rebuilt.status).toBe(200);
    expect(await EmployerCodingAssessmentReport.countDocuments({ interviewId: chain.interviewId })).toBe(1);
    // QA-BL-006 (Phase 2D policy): candidate coding data needs candidates:view; a plain member is refused.
    await api().get(url).set(authHeader(acme.member.token)).expect(403);
    const read = await api().get(url).set(authHeader(acme.recruiter.token));
    expect(read.status).toBe(200);
    expect(read.body.data.execution).toEqual(rebuilt.body.data.execution);
    expect((await api().get(`${orgUrl(rival.orgId, chain.interviewId)}/coding-report`).set(authHeader(rival.owner.token))).status).toBe(404);
  });
});

describe('Coding assessment — complete multi-role workflow', () => {
  it('[TC-CODE-067] recruiter authors a question, owner assigns it, candidate drafts/submits/runs, recruiter evaluates, owner builds the report, a recruiter reads it (a plain member is refused, QA-BL-006); the candidate never sees hidden data', async () => {
    mock.addFixture({ match: EVAL_PROMPT, content: AI_EVALUATION });
    const fake = installFakeProvider();
    const chain = await hiringChain(acme.organization, acme.owner.member, {
      jobId: (await EmployerJob.create({ organizationId: acme.organization._id, title: 'Workflow role', createdByMembershipId: acme.owner.member._id }))._id,
    });
    const q = `/api/v1/organizations/${acme.orgId}/coding-questions`;
    const rec = authHeader(acme.recruiter.token);

    const created = await api().post(q).set(rec).send({ jobId: chain.jobId.toString(), title: 'Reverse a string', description: 'Print the input reversed.', difficulty: 'easy', supportedLanguages: ['python'], timeLimitMs: 1000, memoryLimitMb: 64 });
    expect(created.status).toBe(201);
    const qid = created.body.data.id as string;
    expect((await api().post(`${q}/${qid}/test-cases`).set(rec).send({ type: 'sample', input: 'abc', expectedOutput: 'cba' })).status).toBe(201);
    expect((await api().post(`${q}/${qid}/test-cases`).set(rec).send({ type: 'hidden', input: HIDDEN_INPUT, expectedOutput: HIDDEN_OUTPUT })).status).toBe(201);
    expect((await api().post(`${q}/${qid}/ready`).set(rec)).status).toBe(200);
    expect((await api().post(`${orgUrl(acme.orgId, chain.interviewId)}/coding-session`).set(authHeader(acme.owner.token)).send({ codingQuestionIds: [qid] })).status).toBe(200);

    const pub = `/api/v1/public/employer-interview-invitations/${chain.token}/session/coding`;
    const opened = await api().get(pub);
    expect(opened.body.data.questions[0].examples).toEqual([{ input: 'abc', output: 'cba' }]);
    expect((await api().put(`${pub}/${qid}/draft`).send({ language: 'python', sourceCode: 'print(input()[::-1])' })).status).toBe(200);
    const submitted = await api().post(`${pub}/${qid}/submit`).send({ language: 'python', sourceCode: 'print(input()[::-1])' });
    expect(submitted.body.data.status).toBe('submitted');
    const submissionId = submitted.body.data.questions[0].submissions[0].id as string;
    const ran = await api().post(`${pub}/${qid}/submissions/${submissionId}/run`);
    expect(ran.body.data.summary).toMatchObject({ totalTests: 2, passedTests: 2, passPercent: 100 });
    expect(fake.jobs[0]).toMatchObject({ language: 'python', sourceCode: 'print(input()[::-1])', timeLimitMs: 1000, memoryLimitMb: 64 });
    for (const body of [opened.body, submitted.body, ran.body]) {
      expect(JSON.stringify(body)).not.toContain(HIDDEN_INPUT);
      expect(JSON.stringify(body)).not.toContain(HIDDEN_OUTPUT);
    }

    const evaluation = await api().post(`${orgUrl(acme.orgId, chain.interviewId)}/coding-submissions/${submissionId}/evaluate`).set(rec);
    expect(evaluation.body.data).toMatchObject({ status: 'completed', correctness: { executionPassPercent: 100, assessment: 'strong' } });
    const report = await api().post(`${orgUrl(acme.orgId, chain.interviewId)}/coding-report/build`).set(authHeader(acme.owner.token));
    expect(report.status).toBe(200);
    // QA-BL-006 (Phase 2D policy): candidate coding data needs candidates:view; a plain member is refused.
    await api().get(`${orgUrl(acme.orgId, chain.interviewId)}/coding-report`).set(authHeader(acme.member.token)).expect(403);
    const read = await api().get(`${orgUrl(acme.orgId, chain.interviewId)}/coding-report`).set(authHeader(acme.recruiter.token));
    expect(read.body.data.execution).toMatchObject({ assignedQuestionCount: 1, attemptedQuestionCount: 1, executedQuestionCount: 1, evaluatedQuestionCount: 1, passPercent: 100 });
    expect(read.body.data.questions[0]).toMatchObject({ title: 'Reverse a string', evaluationStatus: 'completed', correctnessAssessment: 'strong' });
  });
});
