/**
 * QA-6B — QA-BL-130 (approved policy, module M08): an assessment already STARTED when its organization is suspended
 * may still be answered and submitted, but AI evaluation and report generation are HELD until the organization is
 * reactivated. The held state is explicit and queryable (Interview.evaluationHold), reactivation queues one
 * OperationalJob per hold, and the release evaluates the saved answers and generates the report exactly once.
 * Starting a new assessment stays refused while suspended. An ARCHIVED organization is never reactivated, so its held
 * work is never released.
 *
 * AI goes to this file's own loopback OpenAI mock (no paid call possible); `ai.mock.calls` proves when AI ran.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import Interview from '../../../src/models/interview.model';
import Organization from '../../../src/models/Organization.model';
import InstituteStudentInterviewAssignment from '../../../src/models/InstituteStudentInterviewAssignment.model';
import { OperationalJob } from '../../../src/models/OperationalJob.model';
import { OrganizationStatus } from '../../../src/constants/organization';
import { OperationalJobType } from '../../../src/constants/operationalJob';
import { ASSESSMENT_UNAVAILABLE_CODE } from '../../../src/services/PublicEmployerInterviewInvitationService';
import { operationalJobService } from '../../../src/services/OperationalJobService';
import interviewService from '../../../src/services/InterviewService';
import { api } from '../helpers/app';
import { authHeader, createUser, tokenFor } from '../helpers/factories';
import {
  assignInterview,
  createBatch,
  createCourse,
  createInstituteWorld,
  createStudent,
  createTemplate,
  grantInstituteCredits,
  InstituteWorld,
  markAccountProvisionedBy,
} from './fixtures';
import { AIScript, PROMPT, startInterviewAI, stopInterviewAI } from '../interview/fixtures';

let ai: AIScript;
beforeAll(async () => {
  ai = await startInterviewAI();
});
afterAll(async () => {
  await stopInterviewAI(ai);
});

interface World {
  world: InstituteWorld;
  token: string;
  templateId: string;
  studentId: string;
}

async function instituteWithStudent(): Promise<World> {
  const world = await createInstituteWorld();
  const course = await createCourse(world, { name: 'Hold course' });
  const batch = await createBatch(world, course.id, { name: 'Hold batch' });
  const { templateId } = await createTemplate(world, { batchId: batch.id }, { questions: ['What is a closure in JavaScript?', 'Explain how REST APIs use HTTP verbs.'] });
  const user = await markAccountProvisionedBy(world, await createUser({ label: 'hold-student' }));
  const student = await createStudent(world, { firstName: 'Hold', email: user.email, batchId: batch.id });
  await grantInstituteCredits(world, 5);
  return { world, token: await tokenFor(user), templateId, studentId: student.id };
}

const setStatus = (w: World, status: OrganizationStatus) => Organization.updateOne({ _id: w.world.organization._id }, { $set: { status } });
const start = (w: World, assignmentId: string) => api().post(`/api/v1/student-portal/assignments/${assignmentId}/start`).set(authHeader(w.token));
const answer = (w: World, interviewId: string, questionNumber: number, text: string) =>
  api().post('/api/v1/interview/answer').set(authHeader(w.token)).send({ interviewId, questionNumber, answer: text });
const report = (w: World, interviewId: string) => api().get(`/api/v1/interview/report/${interviewId}`).set(authHeader(w.token));
const reactivate = (w: World) => api().post(`/api/v1/admin/organizations/${w.world.orgId}/reactivate`).set(authHeader(w.world.superAdmin.token));
const chatCalls = () => ai.mock.calls.filter((c) => c.path === '/v1/chat/completions').length;

// Each test reads the AI call count after draining jobs queued by earlier tests in this file (shared database).
beforeEach(async () => {
  await operationalJobService.runOnce();
});

const A1 = 'A closure keeps access to its lexical scope after the outer function returns.';
const A2 = 'GET reads, POST creates, PUT replaces and DELETE removes a resource.';

/** Starts the assignment while ACTIVE, then suspends the institute. */
async function startedThenSuspended(): Promise<{ w: World; interviewId: string; assignmentId: string }> {
  const w = await instituteWithStudent();
  const [assignmentId] = await assignInterview(w.world, w.templateId, [w.studentId]);
  const started = await start(w, assignmentId);
  expect(started.status).toBe(200);
  await setStatus(w, OrganizationStatus.SUSPENDED);
  return { w, interviewId: started.body.data.interviewId as string, assignmentId };
}

/** Answers both questions while suspended (asserting the held contract) and returns the AI call count before. */
async function answerAllWhileHeld(w: World, interviewId: string): Promise<void> {
  const first = await answer(w, interviewId, 1, A1);
  expect(first.status).toBe(200);
  expect(first.body.data.evaluationHeld).toBe(true);
  expect(first.body.data.evaluation).toBeUndefined();
  expect(first.body.data.nextQuestion.question).toBe('Explain how REST APIs use HTTP verbs.');
  const second = await answer(w, interviewId, 2, A2);
  expect(second.status).toBe(200);
  expect(second.body.data).toMatchObject({ evaluationHeld: true, interview: { isCompleted: true, status: 'completed' } });
}

describe('QA-BL-130 — submit while suspended, AI work held', () => {
  it('[TC-QA6B-SUS-001] an attempt started before the suspension can still be answered and submitted; no AI call is made and the held state is explicit', async () => {
    const { w, interviewId, assignmentId } = await startedThenSuspended();
    const before = chatCalls();
    await answerAllWhileHeld(w, interviewId);
    expect(chatCalls()).toBe(before);

    const stored = await Interview.findById(interviewId).lean();
    expect(stored!.status).toBe('completed');
    expect(stored!.questions.map((q) => q.answerText)).toEqual([A1, A2]);
    expect(stored!.questions.every((q) => !q.evaluation)).toBe(true);
    expect(stored!.finalReport).toBeUndefined();
    expect(stored!.evaluationHold).toMatchObject({ status: 'held', reason: 'organization_suspended', holdId: expect.any(String) });
    expect((await InstituteStudentInterviewAssignment.findById(assignmentId).lean())!.status).toBe('completed');
    // Queryable: the organization's held work is found by the dedicated index fields.
    expect(await Interview.countDocuments({ organizationId: w.world.organization._id, 'evaluationHold.status': 'held' })).toBe(1);
  });

  it('[TC-QA6B-SUS-002] while held the student sees a "results pending" state, not an error: the report is status held with no report and no AI call; history shows no partial score', async () => {
    const { w, interviewId, assignmentId } = await startedThenSuspended();
    await answerAllWhileHeld(w, interviewId);
    const before = chatCalls();

    const res = await report(w, interviewId);
    expect(res.status).toBe(200);
    expect(res.body.data.report.reportStatus).toBe('held');
    expect(res.body.data.report.finalReport).toBeUndefined();

    const result = await api().get(`/api/v1/student-portal/assignments/${assignmentId}/result`).set(authHeader(w.token));
    expect(result.status).toBe(200);
    expect(result.body.data.report.reportStatus).toBe('held');

    const history = await api().get('/api/v1/student-portal/history').set(authHeader(w.token));
    expect(history.status).toBe(200);
    expect(history.body.data.history[0]).toMatchObject({ assignmentId, status: 'completed' });
    expect(history.body.data.history[0].score).toBeUndefined();
    expect(chatCalls()).toBe(before);
  });

  it('[TC-QA6B-SUS-003] starting a NEW assessment stays refused while suspended (candidate-safe 409), and a retried held answer replays without AI', async () => {
    const w = await instituteWithStudent();
    const extra = await createTemplate(w.world, {}, { name: 'Second mock' });
    const [first, second] = [
      ...(await assignInterview(w.world, w.templateId, [w.studentId])),
      ...(await assignInterview(w.world, extra.templateId, [w.studentId])),
    ];
    const interviewId = (await start(w, first)).body.data.interviewId as string;
    await setStatus(w, OrganizationStatus.SUSPENDED);
    const refused = await start(w, second);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe(ASSESSMENT_UNAVAILABLE_CODE);

    const answered = await answer(w, interviewId, 1, A1);
    expect(answered.status).toBe(200);
    const before = chatCalls();
    const retry = await answer(w, interviewId, 1, A1);
    expect(retry.status).toBe(200);
    expect(retry.body.data.evaluationHeld).toBe(true);
    expect(chatCalls()).toBe(before);
  });
});

describe('QA-BL-130 — release on reactivation, exactly once', () => {
  it('[TC-QA6B-SUS-010] reactivation queues one release job; the release evaluates every held answer and generates the report exactly once', async () => {
    const { w, interviewId } = await startedThenSuspended();
    await answerAllWhileHeld(w, interviewId);
    const evalBefore = ai.callsMatching(PROMPT.evaluation);
    const reportBefore = ai.callsMatching(PROMPT.finalReport);

    expect((await reactivate(w)).status).toBe(200);
    const jobs = await OperationalJob.find({ jobType: OperationalJobType.INTERVIEW_HELD_EVALUATION_RELEASE, 'payload.interviewId': interviewId }).lean();
    expect(jobs).toHaveLength(1);
    await operationalJobService.runOnce();

    expect(ai.callsMatching(PROMPT.evaluation) - evalBefore).toBe(2);
    expect(ai.callsMatching(PROMPT.finalReport) - reportBefore).toBe(1);
    const stored = await Interview.findById(interviewId).lean();
    expect(stored!.questions.every((q) => typeof q.evaluation?.overallScore === 'number')).toBe(true);
    expect(stored!.finalReport).toBeDefined();
    expect(stored!.evaluationHold).toMatchObject({ status: 'released', releasedAt: expect.any(Date) });

    const res = await report(w, interviewId);
    expect(res.status).toBe(200);
    expect(res.body.data.report.reportStatus).toBe('ready');
    expect(ai.callsMatching(PROMPT.finalReport) - reportBefore).toBe(1);
  });

  it('[TC-QA6B-SUS-011] repeated reactivation, repeated job runs, concurrent releases and report views cause no duplicate evaluation or report', async () => {
    const { w, interviewId } = await startedThenSuspended();
    await answerAllWhileHeld(w, interviewId);
    const evalBefore = ai.callsMatching(PROMPT.evaluation);
    const reportBefore = ai.callsMatching(PROMPT.finalReport);

    expect((await reactivate(w)).status).toBe(200);
    expect((await reactivate(w)).status).toBe(200);
    await interviewService.enqueueHeldEvaluationReleases(w.world.orgId);
    await Promise.all([interviewService.releaseHeldEvaluation(interviewId), interviewService.releaseHeldEvaluation(interviewId), operationalJobService.runOnce()]);
    await operationalJobService.runOnce();
    await report(w, interviewId);
    await report(w, interviewId);

    expect(ai.callsMatching(PROMPT.evaluation) - evalBefore).toBe(2);
    expect(ai.callsMatching(PROMPT.finalReport) - reportBefore).toBe(1);
    expect(await OperationalJob.countDocuments({ jobType: OperationalJobType.INTERVIEW_HELD_EVALUATION_RELEASE, 'payload.interviewId': interviewId })).toBe(1);
    expect((await Interview.findById(interviewId).lean())!.evaluationHold!.status).toBe('released');
  });

  it('[TC-QA6B-SUS-012] an interview completed before the suspension without a report is held on view (no AI) and its report is generated once after reactivation', async () => {
    const w = await instituteWithStudent();
    const [assignmentId] = await assignInterview(w.world, w.templateId, [w.studentId]);
    const interviewId = (await start(w, assignmentId)).body.data.interviewId as string;
    expect((await answer(w, interviewId, 1, A1)).status).toBe(200);
    expect((await answer(w, interviewId, 2, A2)).status).toBe(200);
    await setStatus(w, OrganizationStatus.SUSPENDED);
    const before = chatCalls();

    const held = await report(w, interviewId);
    expect(held.status).toBe(200);
    expect(held.body.data.report.reportStatus).toBe('held');
    expect(chatCalls()).toBe(before);
    expect((await Interview.findById(interviewId).lean())!.evaluationHold!.status).toBe('held');

    const reportBefore = ai.callsMatching(PROMPT.finalReport);
    const evalBefore = ai.callsMatching(PROMPT.evaluation);
    expect((await reactivate(w)).status).toBe(200);
    await operationalJobService.runOnce();
    expect(ai.callsMatching(PROMPT.evaluation)).toBe(evalBefore); // both answers were evaluated before the suspension
    expect(ai.callsMatching(PROMPT.finalReport) - reportBefore).toBe(1);
    expect((await report(w, interviewId)).body.data.report.reportStatus).toBe('ready');
  });

  it('[TC-QA6B-SUS-013] a reactivation that happens before the job could run still releases on the next report view (self-healing enqueue), exactly once', async () => {
    const { w, interviewId } = await startedThenSuspended();
    await answerAllWhileHeld(w, interviewId);
    // Reactivated outside the admin route (no release queued).
    await setStatus(w, OrganizationStatus.ACTIVE);
    const evalBefore = ai.callsMatching(PROMPT.evaluation);

    const view = await report(w, interviewId);
    expect(view.body.data.report.reportStatus).toBe('held');
    expect(ai.callsMatching(PROMPT.evaluation)).toBe(evalBefore);
    await operationalJobService.runOnce();
    await report(w, interviewId);
    await operationalJobService.runOnce();
    expect(ai.callsMatching(PROMPT.evaluation) - evalBefore).toBe(2);
    expect((await report(w, interviewId)).body.data.report.reportStatus).toBe('ready');
  });
});

describe('QA-BL-130 — archived organizations', () => {
  it('[TC-QA6B-SUS-020] an archived institute: an in-progress answer is saved but held (reason archived), reactivation is refused and the held work is never released', async () => {
    const w = await instituteWithStudent();
    const [assignmentId] = await assignInterview(w.world, w.templateId, [w.studentId]);
    const interviewId = (await start(w, assignmentId)).body.data.interviewId as string;
    await setStatus(w, OrganizationStatus.ARCHIVED);
    await operationalJobService.runOnce();
    const before = chatCalls();

    const first = await answer(w, interviewId, 1, A1);
    expect(first.status).toBe(200);
    expect(first.body.data.evaluationHeld).toBe(true);
    expect((await Interview.findById(interviewId).lean())!.evaluationHold).toMatchObject({ status: 'held', reason: 'organization_archived' });

    expect((await reactivate(w)).status).toBe(409);
    await interviewService.enqueueHeldEvaluationReleases(w.world.orgId);
    await operationalJobService.runOnce();
    await interviewService.releaseHeldEvaluation(interviewId);
    expect(chatCalls()).toBe(before);
    const stored = await Interview.findById(interviewId).lean();
    expect(stored!.evaluationHold!.status).toBe('held');
    expect(stored!.questions[0].evaluation).toBeUndefined();
  });
});
