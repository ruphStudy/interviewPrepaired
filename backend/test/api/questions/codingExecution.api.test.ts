/**
 * QA Phase 2, group D — code execution of a candidate's submitted attempt:
 *   POST /api/v1/public/employer-interview-invitations/:token/session/coding/:codingQuestionId/submissions/:submissionId/run
 *   GET  /api/v1/organizations/:organizationId/interviews/:interviewId/coding-submissions/:submissionId/execution
 *
 * The execution provider is replaced at its boundary (getCodeExecutionProvider) by FakeExecutionProvider; the real
 * orchestration (single-claim per submission, retries up to 5, failure mapping, persistence) and both projections
 * (candidate-safe and employer-full) run unchanged. The production provider is "unavailable" (no sandbox exists), which
 * TC-CODE-040 verifies without any mock. Hidden test inputs, expected outputs and actual outputs must never reach the
 * candidate.
 */
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader } from '../helpers/factories';
import EmployerCodingExecution from '../../../src/models/EmployerCodingExecution.model';
import EmployerCodingSubmission from '../../../src/models/EmployerCodingSubmission.model';
import EmployerCodingTestCase from '../../../src/models/EmployerCodingTestCase.model';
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

const HIDDEN_ACTUAL = 'HIDDEN-ACTUAL-OUTPUT-5d2b';
const PROVIDER_SECRET = 'sandbox-node-17 /var/run/secret-path';

let acme: OrgWithStaff;
let rival: OrgWithStaff;

beforeAll(async () => {
  acme = await orgWithStaff(OrganizationType.COMPANY);
  rival = await orgWithStaff(OrganizationType.COMPANY);
});
afterEach(() => jest.restoreAllMocks());

/** Chain + one READY question (1 sample, 1 hidden, 1 archived hidden) + in-progress session + one submitted attempt. */
async function attempt(options: { timeLimitMs?: number; memoryLimitMb?: number } = {}) {
  const chain = await hiringChain(acme.organization, acme.owner.member);
  const { question, testCases } = await seedCodingQuestion(acme.organization, acme.owner.member, chain.jobId, {
    timeLimitMs: options.timeLimitMs,
    memoryLimitMb: options.memoryLimitMb,
    testCases: [
      { type: 'sample', input: '1 2', expectedOutput: '3' },
      { type: 'hidden', input: HIDDEN_INPUT, expectedOutput: HIDDEN_OUTPUT },
      { type: 'hidden', input: 'ARCHIVED-INPUT', expectedOutput: 'ARCHIVED-OUTPUT' },
    ],
  });
  await EmployerCodingTestCase.updateOne({ _id: testCases[2]._id }, { $set: { status: 'archived' } });
  const session = await startedCodingSession(acme.organization, chain, [question._id]);
  const submission = await submittedAttempt(acme.organization, chain, session, question._id);
  const run = () => api().post(`/api/v1/public/employer-interview-invitations/${chain.token}/session/coding/${question._id}/submissions/${submission._id}/run`);
  const employerUrl = `/api/v1/organizations/${acme.orgId}/interviews/${chain.interviewId}/coding-submissions/${submission._id}/execution`;
  return { chain, question, testCases, session, submission, run, employerUrl };
}

const sampleId = (testCases: Array<{ _id: Types.ObjectId }>) => testCases[0]._id.toString();
const hiddenId = (testCases: Array<{ _id: Types.ObjectId }>) => testCases[1]._id.toString();

describe('Code execution — provider availability', () => {
  it('[TC-CODE-040] with the production provider (no sandbox configured) a run is recorded as executor_unavailable: no fabricated results, submission execution_failed', async () => {
    const { run, submission, employerUrl } = await attempt();
    const res = await run();
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ executed: true, status: 'executor_unavailable', language: 'python', results: [] });
    expect(res.body.data.summary).toMatchObject({ totalTests: 0, passedTests: 0, passPercent: 0 });
    const execution = await EmployerCodingExecution.findOne({ submissionId: submission._id }).lean();
    expect(execution).toMatchObject({ status: 'executor_unavailable', attemptCount: 1, executionEnvironment: { provider: 'unavailable' } });
    expect((await EmployerCodingSubmission.findById(submission._id).lean())!.status).toBe('execution_failed');
    const employer = await api().get(employerUrl).set(authHeader(acme.recruiter.token));
    expect(employer.body.data).toMatchObject({ executed: true, status: 'executor_unavailable' });
  });

  it('[TC-CODE-041] a provider that does not support the language yields executor_unavailable without ever being asked to execute', async () => {
    const fake = installFakeProvider();
    fake.languages = ['javascript'];
    const { run } = await attempt();
    const res = await run();
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('executor_unavailable');
    expect(fake.jobs).toHaveLength(0);
  });
});

describe('Code execution — results and hidden-test confidentiality', () => {
  it('[TC-CODE-042] a passing run: the provider gets the code, the question limits and only ACTIVE test cases; the candidate sees sample IO but hidden tests only as a label and status', async () => {
    const fake = installFakeProvider();
    fake.behaviour = (job) => ({
      available: true,
      environment: { runtime: 'python', version: '3.12' },
      results: job.testCases.map((t) => ({ testCaseId: t.testCaseId, status: 'passed', durationMs: 20, memoryMb: 9, actualOutput: t.input === '1 2' ? '3' : HIDDEN_ACTUAL })),
    });
    const { run, testCases, submission } = await attempt({ timeLimitMs: 1500, memoryLimitMb: 64 });
    const res = await run();

    expect(res.status).toBe(200);
    expect(fake.jobs).toHaveLength(1);
    expect(fake.jobs[0]).toMatchObject({ language: 'python', sourceCode: submission.sourceCode, timeLimitMs: 1500, memoryLimitMb: 64 });
    expect(fake.jobs[0].testCases.map((t) => t.testCaseId)).toEqual([sampleId(testCases), hiddenId(testCases)]);

    expect(res.body.data).toMatchObject({ executed: true, status: 'completed' });
    expect(res.body.data.results).toEqual([
      { input: '1 2', expectedOutput: '3', actualOutput: '3', status: 'passed' },
      { label: 'Hidden test 1', status: 'passed' },
    ]);
    expect(res.body.data.summary).toEqual({ totalTests: 2, passedTests: 2, failedTests: 0, hiddenTests: 1, hiddenPassed: 1, sampleTests: 1, samplePassed: 1, passPercent: 100 });
    const raw = JSON.stringify(res.body);
    for (const secret of [HIDDEN_INPUT, HIDDEN_OUTPUT, HIDDEN_ACTUAL, hiddenId(testCases), 'ARCHIVED-INPUT', 'executionEnvironment', 'durationMs']) {
      expect(raw).not.toContain(secret);
    }
    expect((await EmployerCodingSubmission.findById(submission._id).lean())!.status).toBe('executed');
  });

  it('[TC-CODE-043] mixed outcomes (wrong answer on the sample, timeout on the hidden test) are stored per test; pass rate is exact; the candidate gets no hidden error text', async () => {
    const fake = installFakeProvider();
    const { run, testCases, submission, employerUrl } = await attempt();
    fake.behaviour = () => ({
      available: true,
      results: [
        { testCaseId: sampleId(testCases), status: 'failed', actualOutput: '4', durationMs: 5 },
        { testCaseId: hiddenId(testCases), status: 'timeout', durationMs: 2000, errorMessage: `Killed after 2000 ms on ${PROVIDER_SECRET}` },
      ],
    });
    const res = await run();
    expect(res.status).toBe(200);
    expect(res.body.data.results).toEqual([
      { input: '1 2', expectedOutput: '3', actualOutput: '4', status: 'failed' },
      { label: 'Hidden test 1', status: 'timeout' },
    ]);
    expect(res.body.data.summary).toMatchObject({ totalTests: 2, passedTests: 0, failedTests: 2, hiddenPassed: 0, passPercent: 0 });
    expect(JSON.stringify(res.body)).not.toContain(PROVIDER_SECRET);

    const employer = await api().get(employerUrl).set(authHeader(acme.owner.token));
    expect(employer.status).toBe(200);
    expect(employer.body.data.results).toEqual([
      expect.objectContaining({ testCaseId: sampleId(testCases), type: 'sample', status: 'failed', actualOutput: '4' }),
      expect.objectContaining({ testCaseId: hiddenId(testCases), type: 'hidden', status: 'timeout', durationMs: 2000, errorMessage: expect.stringContaining('Killed after 2000 ms') }),
    ]);
    expect((await EmployerCodingExecution.findOne({ submissionId: submission._id }).lean())!.summary!.passPercent).toBe(0);
  });

  it('[TC-CODE-044] question limits above the platform caps are clamped before reaching the provider (10 s, 1024 MB)', async () => {
    const fake = installFakeProvider();
    const { run, question } = await attempt();
    await question.collection.updateOne({ _id: question._id }, { $set: { timeLimitMs: 60_000, memoryLimitMb: 8192 } });
    expect((await run()).status).toBe(200);
    expect(fake.jobs[0]).toMatchObject({ timeLimitMs: 10_000, memoryLimitMb: 1024 });
  });

  it('[TC-CODE-045] results for test cases the question does not have are ignored, and very long outputs are truncated to 4000 characters', async () => {
    const fake = installFakeProvider();
    const { run, testCases, submission } = await attempt();
    fake.behaviour = () => ({
      available: true,
      results: [
        { testCaseId: sampleId(testCases), status: 'passed', actualOutput: 'x'.repeat(5000) },
        { testCaseId: hiddenId(testCases), status: 'passed', actualOutput: 'ok' },
        { testCaseId: new Types.ObjectId().toString(), status: 'passed', actualOutput: 'phantom' },
      ],
    });
    const res = await run();
    expect(res.status).toBe(200);
    const execution = await EmployerCodingExecution.findOne({ submissionId: submission._id }).lean();
    expect(execution!.results).toHaveLength(2);
    expect(execution!.results[0].actualOutput).toHaveLength(4000);
    expect(execution!.summary).toMatchObject({ totalTests: 2, passedTests: 2 });
  });
});

describe('Code execution — failures, retries and idempotency', () => {
  it('[TC-CODE-046] a completed run is idempotent: running again returns the same result without re-executing', async () => {
    const fake = installFakeProvider();
    const { run, submission } = await attempt();
    const first = await run();
    const second = await run();
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(second.body.data).toEqual(first.body.data);
    expect(fake.jobs).toHaveLength(1);
    expect(await EmployerCodingExecution.countDocuments({ submissionId: submission._id })).toBe(1);
  });

  it('[TC-CODE-047] a provider infrastructure error marks the execution failed; a retry re-claims the same execution row and completes it (attemptCount 2)', async () => {
    const fake = installFakeProvider();
    const { run, submission } = await attempt();
    const healthy = fake.behaviour;
    fake.behaviour = () => ({ available: true, errorMessage: 'sandbox pool exhausted' });
    const failed = await run();
    expect(failed.status).toBe(200);
    expect(failed.body.data).toMatchObject({ status: 'failed', results: [] });
    expect(failed.body.data.errorMessage).toBeUndefined();
    expect((await EmployerCodingSubmission.findById(submission._id).lean())!.status).toBe('execution_failed');

    fake.behaviour = healthy;
    const retried = await run();
    expect(retried.body.data.status).toBe('completed');
    const executions = await EmployerCodingExecution.find({ submissionId: submission._id }).lean();
    expect(executions).toHaveLength(1);
    expect(executions[0]).toMatchObject({ status: 'completed', attemptCount: 2 });
    expect(executions[0].errorMessage).toBeUndefined();
    expect((await EmployerCodingSubmission.findById(submission._id).lean())!.status).toBe('executed');
  });

  it('[TC-CODE-048] a provider that throws is recorded as failed with a generic message; the internal error text is stored nowhere and returned to nobody', async () => {
    const fake = installFakeProvider();
    const { run, submission, employerUrl } = await attempt();
    fake.behaviour = () => {
      throw new Error(`ECONNRESET ${PROVIDER_SECRET}`);
    };
    const res = await run();
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('failed');
    const execution = await EmployerCodingExecution.findOne({ submissionId: submission._id }).lean();
    expect(execution!.errorMessage).toBe('Execution failed unexpectedly.');
    const employer = await api().get(employerUrl).set(authHeader(acme.owner.token));
    expect(employer.body.data.errorMessage).toBe('Execution failed unexpectedly.');
    expect(JSON.stringify([res.body, employer.body, execution])).not.toContain(PROVIDER_SECRET);
  });

  it('[TC-CODE-049] after 5 failed execution attempts a further run is refused (409) and the provider is not called again', async () => {
    const fake = installFakeProvider();
    fake.behaviour = () => ({ available: true, errorMessage: 'still broken' });
    const { run, submission } = await attempt();
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await run()).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 409]);
    expect(fake.jobs).toHaveLength(5);
    expect((await EmployerCodingExecution.findOne({ submissionId: submission._id }).lean())!.attemptCount).toBe(5);
  });

  it('[TC-CODE-050] two runs fired in parallel: one executes, the other is told it is already in progress (409); one execution row, one provider call', async () => {
    const fake = installFakeProvider();
    fake.delayMs = 400;
    const { run, submission } = await attempt();
    const responses = await Promise.all([run(), run()]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(fake.jobs).toHaveLength(1);
    expect(await EmployerCodingExecution.countDocuments({ submissionId: submission._id })).toBe(1);
    expect((await EmployerCodingExecution.findOne({ submissionId: submission._id }).lean())!.status).toBe('completed');
  });
});

describe('Code execution — what can be run, and by whom', () => {
  it('[TC-CODE-051] a draft, a submission of another question, an unknown id and another candidate\'s submission are all 404; nothing is executed', async () => {
    const fake = installFakeProvider();
    const a = await attempt();
    const draftRow = await submittedAttempt(acme.organization, a.chain, a.session, a.question._id, { attemptNumber: 0, status: 'draft' });
    const b = await attempt();
    const base = `/api/v1/public/employer-interview-invitations/${a.chain.token}/session/coding/${a.question._id}/submissions`;
    const statuses = [
      (await api().post(`${base}/${draftRow._id}/run`)).status,
      (await api().post(`${base}/${new Types.ObjectId()}/run`)).status,
      (await api().post(`${base}/${b.submission._id}/run`)).status,
      (await api().post(`/api/v1/public/employer-interview-invitations/${a.chain.token}/session/coding/${b.question._id}/submissions/${b.submission._id}/run`)).status,
    ];
    expect(statuses).toEqual([404, 404, 404, 404]);
    expect(fake.jobs).toHaveLength(0);
    expect(await EmployerCodingExecution.countDocuments({ submissionId: { $in: [draftRow._id, b.submission._id] } })).toBe(0);
  });

  it('[TC-CODE-052] employer execution read: {executed:false} before a run; a recruiter can read and a plain member cannot (QA-BL-006); another company cannot (403 on our route, 404 on theirs); malformed id is 400', async () => {
    const { employerUrl, chain, submission } = await attempt();
    // QA-BL-006 (Phase 2D policy): candidate coding data needs candidates:view; a plain member is refused.
    await api().get(employerUrl).set(authHeader(acme.member.token)).expect(403);
    const before = await api().get(employerUrl).set(authHeader(acme.recruiter.token));
    expect(before.status).toBe(200);
    expect(before.body.data).toEqual({ executed: false });
    expect((await api().get(employerUrl).set(authHeader(rival.owner.token))).status).toBe(403);
    const rivalUrl = `/api/v1/organizations/${rival.orgId}/interviews/${chain.interviewId}/coding-submissions/${submission._id}/execution`;
    expect((await api().get(rivalUrl).set(authHeader(rival.owner.token))).status).toBe(404);
    expect((await api().get(employerUrl.replace(String(submission._id), 'bad-id')).set(authHeader(acme.owner.token))).status).toBe(400);
  });
});
