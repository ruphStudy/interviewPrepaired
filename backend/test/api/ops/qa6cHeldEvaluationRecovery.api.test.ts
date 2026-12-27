/**
 * QA-6C — operational job-worker reliability and held-evaluation recovery (modules M18/M08; QA-BL-070, QA-BL-130).
 *
 * Verifies, on the in-memory MongoDB with the loopback AI mock (never a real provider), that an
 * INTERVIEW_HELD_EVALUATION_RELEASE job:
 *   (a) whose worker crashed mid-run is reclaimed after its lease expired and completes exactly once (QA-BL-451: also
 *       when the job lease expires before the hold's own release claim);
 *   (b) re-enqueued by repeated suspend/reactivate cycles never double-evaluates or double-releases;
 *   (c) never releases the work of an archived organization;
 *   (d) once dead-lettered, still leaves the interview recoverable (Super Admin job retry), without automatic re-runs;
 *   (e) is processed once when the separate worker process and the in-process poller run together (claim atomicity).
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import Interview from '../../../src/models/interview.model';
import Organization from '../../../src/models/Organization.model';
import { OperationalJob } from '../../../src/models/OperationalJob.model';
import { OrganizationStatus } from '../../../src/constants/organization';
import { OperationalJobType } from '../../../src/constants/operationalJob';
import { operationalJobService } from '../../../src/services/OperationalJobService';
import { fileStorageService } from '../../../src/services/FileStorageService';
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
} from '../institute/fixtures';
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
  const course = await createCourse(world, { name: 'Recovery course' });
  const batch = await createBatch(world, course.id, { name: 'Recovery batch' });
  const { templateId } = await createTemplate(world, { batchId: batch.id }, { questions: ['What is a closure in JavaScript?', 'Explain how REST APIs use HTTP verbs.'] });
  const user = await markAccountProvisionedBy(world, await createUser({ label: 'recovery-student' }));
  const student = await createStudent(world, { firstName: 'Recovery', email: user.email, batchId: batch.id });
  await grantInstituteCredits(world, 5);
  return { world, token: await tokenFor(user), templateId, studentId: student.id };
}

const A1 = 'A closure keeps access to its lexical scope after the outer function returns.';
const A2 = 'GET reads, POST creates, PUT replaces and DELETE removes a resource.';
const setStatus = (w: World, status: OrganizationStatus) => Organization.updateOne({ _id: w.world.organization._id }, { $set: { status } });
const reactivate = (w: World) => api().post(`/api/v1/admin/organizations/${w.world.orgId}/reactivate`).set(authHeader(w.world.superAdmin.token));
const suspend = (w: World) =>
  api().post(`/api/v1/admin/organizations/${w.world.orgId}/suspend`).set(authHeader(w.world.superAdmin.token)).send({ reason: 'QA-6C recovery test' });
const report = (w: World, interviewId: string) => api().get(`/api/v1/interview/report/${interviewId}`).set(authHeader(w.token));
const releaseJobs = (interviewId: string) =>
  OperationalJob.find({ jobType: OperationalJobType.INTERVIEW_HELD_EVALUATION_RELEASE, 'payload.interviewId': interviewId }).sort({ createdAt: 1 }).lean();
const holdOf = async (interviewId: string) => (await Interview.findById(interviewId).lean())!.evaluationHold!;
const evaluations = () => ai.callsMatching(PROMPT.evaluation);
const reports = () => ai.callsMatching(PROMPT.finalReport);
const chatCalls = () => ai.mock.calls.filter((c) => c.path === '/v1/chat/completions').length;
const minutesFromNow = (m: number) => new Date(Date.now() + m * 60_000);

/** Started while ACTIVE, suspended, then both answers submitted while held. */
async function heldInterview(): Promise<{ w: World; interviewId: string }> {
  const w = await instituteWithStudent();
  const [assignmentId] = await assignInterview(w.world, w.templateId, [w.studentId]);
  const started = await api().post(`/api/v1/student-portal/assignments/${assignmentId}/start`).set(authHeader(w.token));
  expect(started.status).toBe(200);
  const interviewId = started.body.data.interviewId as string;
  await setStatus(w, OrganizationStatus.SUSPENDED);
  for (const [n, text] of [[1, A1], [2, A2]] as const) {
    const res = await api().post('/api/v1/interview/answer').set(authHeader(w.token)).send({ interviewId, questionNumber: n, answer: text });
    expect(res.status).toBe(200);
    expect(res.body.data.evaluationHeld).toBe(true);
  }
  expect((await holdOf(interviewId)).status).toBe('held');
  return { w, interviewId };
}

/** A second, independent job runner — what the separate worker process (worker.ts) runs next to server.ts's poller. */
const secondPoller = () => new (operationalJobService.constructor as new () => typeof operationalJobService)();

beforeEach(async () => {
  ai.installStandardFixtures();
  await operationalJobService.runOnce();
});

describe('(a) crashed worker: lease expiry and reclaim', () => {
  it('[TC-QA6C-OPS-020] a release job whose worker died mid-run (job active with an expired lease, hold claimed "releasing") is reclaimed and completes exactly once', async () => {
    const { w, interviewId } = await heldInterview();
    expect((await reactivate(w)).status).toBe(200);
    const [job] = await releaseJobs(interviewId);
    // The dead worker: it claimed the job and the hold, then stopped renewing both.
    await OperationalJob.updateOne({ _id: job._id }, { $set: { status: 'active', claimToken: 'dead-worker', leaseExpiresAt: minutesFromNow(-1) } });
    await Interview.updateOne({ _id: interviewId }, { $set: { 'evaluationHold.status': 'releasing', 'evaluationHold.releaseClaimedUntil': minutesFromNow(-0.5) } });
    const [evalBefore, reportBefore] = [evaluations(), reports()];

    await operationalJobService.runOnce();
    const done = (await releaseJobs(interviewId))[0];
    expect(done).toMatchObject({ status: 'completed', attemptCount: 1, failureCode: 'LEASE_EXPIRED' });
    expect(done.claimToken).toBeUndefined();
    expect(evaluations() - evalBefore).toBe(2);
    expect(reports() - reportBefore).toBe(1);
    expect(await holdOf(interviewId)).toMatchObject({ status: 'released' });

    await operationalJobService.runOnce();
    await report(w, interviewId);
    expect(evaluations() - evalBefore).toBe(2);
    expect(reports() - reportBefore).toBe(1);
  });

  it('[TC-QA6C-OPS-021] QA-BL-451: when the job lease expires BEFORE the hold\'s release claim, the reclaimed job retries instead of completing as a no-op (which left the interview "releasing" for good), then releases exactly once', async () => {
    const { w, interviewId } = await heldInterview();
    expect((await reactivate(w)).status).toBe(200);
    const [job] = await releaseJobs(interviewId);
    await OperationalJob.updateOne({ _id: job._id }, { $set: { status: 'active', claimToken: 'dead-worker', leaseExpiresAt: minutesFromNow(-1) } });
    await Interview.updateOne({ _id: interviewId }, { $set: { 'evaluationHold.status': 'releasing', 'evaluationHold.releaseClaimedUntil': minutesFromNow(5) } });
    const before = chatCalls();

    await operationalJobService.runOnce();
    const retried = (await releaseJobs(interviewId))[0];
    expect(retried.status).toBe('pending'); // was 'completed' before the fix
    expect(retried.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    expect(await holdOf(interviewId)).toMatchObject({ status: 'releasing' });
    expect(chatCalls()).toBe(before);
    expect((await report(w, interviewId)).body.data.report.reportStatus).toBe('held');

    // The interrupted attempt's claim lapses; the retry is due.
    await Interview.updateOne({ _id: interviewId }, { $set: { 'evaluationHold.releaseClaimedUntil': minutesFromNow(-0.1) } });
    await OperationalJob.updateOne({ _id: job._id }, { $set: { nextAttemptAt: new Date() } });
    const [evalBefore, reportBefore] = [evaluations(), reports()];
    await operationalJobService.runOnce();
    expect((await releaseJobs(interviewId))[0].status).toBe('completed');
    expect(evaluations() - evalBefore).toBe(2);
    expect(reports() - reportBefore).toBe(1);
    expect((await report(w, interviewId)).body.data.report.reportStatus).toBe('ready');
  });
});

describe('(b) repeated enqueueing', () => {
  it('[TC-QA6C-OPS-022] suspend -> reactivate -> suspend -> reactivate (and duplicate reactivations) evaluates and releases exactly once; a later cycle after release queues nothing', async () => {
    const { w, interviewId } = await heldInterview();
    const [evalBefore, reportBefore] = [evaluations(), reports()];
    const firstHoldId = (await holdOf(interviewId)).holdId;

    expect((await reactivate(w)).status).toBe(200);
    expect((await suspend(w)).status).toBe(200); // suspended again before the job ran
    await operationalJobService.runOnce(); // runs while suspended: re-held under a new holdId, no AI
    const reheld = await holdOf(interviewId);
    expect(reheld.status).toBe('held');
    expect(reheld.holdId).not.toBe(firstHoldId);
    expect(evaluations()).toBe(evalBefore);
    expect((await report(w, interviewId)).body.data.report.reportStatus).toBe('held');

    expect((await reactivate(w)).status).toBe(200);
    expect((await reactivate(w)).status).toBe(200);
    await interviewService.enqueueHeldEvaluationReleases(w.world.orgId);
    const jobs = await releaseJobs(interviewId);
    expect(jobs).toHaveLength(2);
    expect(jobs.map((j) => j.payload.holdId)).toEqual([firstHoldId, reheld.holdId]);

    await Promise.all([operationalJobService.runOnce(), secondPoller().runOnce()]);
    await operationalJobService.runOnce();
    expect(evaluations() - evalBefore).toBe(2);
    expect(reports() - reportBefore).toBe(1);
    expect(await holdOf(interviewId)).toMatchObject({ status: 'released' });

    expect((await suspend(w)).status).toBe(200);
    expect((await reactivate(w)).status).toBe(200);
    await operationalJobService.runOnce();
    expect(await releaseJobs(interviewId)).toHaveLength(2);
    expect(evaluations() - evalBefore).toBe(2);
    expect(reports() - reportBefore).toBe(1);
    expect((await report(w, interviewId)).body.data.report.reportStatus).toBe('ready');
  });
});

describe('(c) archived organizations', () => {
  it('[TC-QA6C-OPS-023] a release queued by reactivation but run after the organization was ARCHIVED makes no AI call and keeps the work held; report views and later enqueues never release it', async () => {
    const { w, interviewId } = await heldInterview();
    expect((await reactivate(w)).status).toBe(200);
    await setStatus(w, OrganizationStatus.ARCHIVED);
    const before = chatCalls();

    await operationalJobService.runOnce();
    expect(await holdOf(interviewId)).toMatchObject({ status: 'held', reason: 'organization_archived' });
    expect((await report(w, interviewId)).body.data.report.reportStatus).toBe('held');
    await interviewService.enqueueHeldEvaluationReleases(w.world.orgId);
    await Promise.all([operationalJobService.runOnce(), secondPoller().runOnce()]);
    await interviewService.releaseHeldEvaluation(interviewId);

    expect(chatCalls()).toBe(before);
    const stored = await Interview.findById(interviewId).lean();
    expect(stored!.evaluationHold!.status).toBe('held');
    expect(stored!.questions.every((q) => !q.evaluation)).toBe(true);
    expect(stored!.finalReport).toBeUndefined();
  });
});

describe('(d) dead-lettered release', () => {
  it('[TC-QA6C-OPS-024] a release whose AI evaluation keeps failing dead-letters with the work back in "held"; report views neither re-run it nor call AI; a Super Admin retry then releases it exactly once', async () => {
    const { w, interviewId } = await heldInterview();
    ai.override({ match: PROMPT.evaluation, status: 400, error: 'QA-6C evaluation failure' });
    expect((await reactivate(w)).status).toBe(200);
    const [job] = await releaseJobs(interviewId);
    await OperationalJob.updateOne({ _id: job._id }, { $set: { attemptCount: job.maxAttempts - 1 } }); // last attempt
    const failingBefore = evaluations();

    await operationalJobService.runOnce();
    const dead = (await releaseJobs(interviewId))[0];
    expect(dead.status).toBe('dead_letter');
    expect(evaluations() - failingBefore).toBe(1);
    expect(await holdOf(interviewId)).toMatchObject({ status: 'held' });

    // No automatic re-run (no repeated paid AI calls): the on-open fallback finds the same job by its idempotency key.
    const before = chatCalls();
    expect((await report(w, interviewId)).body.data.report.reportStatus).toBe('held');
    await report(w, interviewId);
    await operationalJobService.runOnce();
    expect(chatCalls()).toBe(before);
    expect(await releaseJobs(interviewId)).toHaveLength(1);

    ai.installStandardFixtures();
    const retry = await api().post(`/api/v1/admin/operational-jobs/${job._id}/retry`).set(authHeader(w.world.superAdmin.token));
    expect(retry.status).toBe(200);
    const [evalBefore, reportBefore] = [evaluations(), reports()];
    await operationalJobService.runOnce();
    expect((await releaseJobs(interviewId))[0].status).toBe('completed');
    expect(evaluations() - evalBefore).toBe(2);
    expect(reports() - reportBefore).toBe(1);
    expect(await holdOf(interviewId)).toMatchObject({ status: 'released' });
    expect((await report(w, interviewId)).body.data.report.reportStatus).toBe('ready');
  });
});

describe('(e) worker process and in-process poller together', () => {
  it('[TC-QA6C-OPS-025] two job runners polling the same database process every job exactly once (atomic claim), including a held-evaluation release', async () => {
    const deleted: string[] = [];
    const spy = jest.spyOn(fileStorageService, 'deleteFile').mockImplementation(async (key: string) => {
      deleted.push(key);
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    try {
      const keys = Array.from({ length: 16 }, (_v, i) => `qa6c/ops-025/${i}`);
      for (const objectKey of keys) {
        await operationalJobService.enqueue({ jobType: OperationalJobType.STORAGE_DELETE_RETRY, payload: { objectKey }, idempotencyKey: `qa6c-ops-025:${objectKey}` });
      }
      const { w, interviewId } = await heldInterview();
      expect((await reactivate(w)).status).toBe(200);
      const [evalBefore, reportBefore] = [evaluations(), reports()];

      const worker = secondPoller();
      await Promise.all([operationalJobService.runOnce(), worker.runOnce(), operationalJobService.runOnce(), worker.runOnce()]);
      await Promise.all([operationalJobService.runOnce(), worker.runOnce()]);

      expect([...deleted].sort()).toEqual([...keys].sort());
      const storageJobs = await OperationalJob.find({ 'payload.objectKey': { $in: keys } }).lean();
      expect(storageJobs.every((j) => j.status === 'completed' && j.attemptCount === 0)).toBe(true);
      expect(evaluations() - evalBefore).toBe(2);
      expect(reports() - reportBefore).toBe(1);
      expect((await releaseJobs(interviewId))[0].status).toBe('completed');
    } finally {
      spy.mockRestore();
    }
  });
});
