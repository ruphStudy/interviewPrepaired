/**
 * Student portal and placement readiness over real HTTP with REAL interview records
 * (QA Phase 2, group I — module M08, plus the trainer/institute views of the same data).
 *
 * Flow under test: institute assigns a template -> the linked student starts it from the
 * portal (one institute credit is consumed, a real Interview is created) -> the student
 * answers every question through POST /interview/answer -> the assignment completes ->
 * report, history, readiness, trainer dashboard/analytics/skill gaps/reports and the
 * institute batch readiness all agree.
 *
 * AI: this file starts its own instance of the local OpenAI mock (qa/mocks/openai-server.js)
 * with fixtures for answer evaluation and the final report, so scores are deterministic.
 * No paid call is possible (loopback only). The global limiter is the shared pass-through.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import Interview from '../../../src/models/interview.model';
import InstituteStudentInterviewAssignment from '../../../src/models/InstituteStudentInterviewAssignment.model';
import { organizationInterviewCreditService } from '../../../src/services/OrganizationInterviewCreditService';
import { IUser } from '../../../src/models/user.model';
import { api } from '../helpers/app';
import { authHeader, createUser, tokenFor } from '../helpers/factories';
import {
  addTrainer,
  as,
  assignInterview,
  assignTrainer,
  createBatch,
  createCourse,
  createInstituteWorld,
  createStudent,
  createTemplate,
  grantInstituteCredits,
  instituteCreditBalance,
  InstituteWorld,
  Json,
  markAccountProvisionedBy,
} from './fixtures';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { startOpenAIMock } = require('../../../../qa/mocks/openai-server');

interface MockServer {
  baseURL: string;
  addFixture(f: Json): void;
  close(): Promise<void>;
}

let mock: MockServer;
let previousBase: string | undefined;

/** Per-question evaluation: technical 8, problem solving 7, communication 6, confidence 9; overall 7.5. */
const EVALUATION = {
  dimensions: [
    { name: 'technical', label: 'Technical Knowledge', score: 8, description: 'Accuracy' },
    { name: 'problemSolving', label: 'Problem Solving', score: 7, description: 'Approach' },
    { name: 'communication', label: 'Communication', score: 6, description: 'Clarity' },
    { name: 'confidence', label: 'Confidence', score: 9, description: 'Presence' },
  ],
  overallScore: 7.5,
  strengths: ['Clear structure'],
  weaknesses: ['Limited depth'],
  suggestions: ['Add examples'],
  missingPoints: [],
};
// Expected readiness: 0.40*75 + 0.25*80 + 0.15*60 + 0.15*70 + 0.05*90 = 74 -> interview_ready.
const EXPECTED_COMPONENTS = { overallPerformance: 75, technical: 80, communication: 60, problemSolving: 70, confidence: 90 };
const EXPECTED_READINESS = 74;

beforeAll(async () => {
  mock = await startOpenAIMock({ port: 0 });
  previousBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL = mock.baseURL;
  mock.addFixture({ match: /IMPORTANT: For EACH dimension, provide/, content: JSON.stringify(EVALUATION) });
  mock.addFixture({
    match: /EXPERT CAREER COACH/,
    content: JSON.stringify({
      summary: 'The student answered both questions clearly and accurately, with room for deeper examples.',
      recommendations: ['Practise explaining trade-offs with concrete examples'],
      strengthsOverview: ['Clarity'],
      weaknessesOverview: ['Depth'],
      nextSteps: ['Attempt another mock interview'],
    }),
  });
});
afterAll(async () => {
  process.env.OPENAI_BASE_URL = previousBase;
  await mock.close();
});

interface PortalWorld {
  world: InstituteWorld;
  batch: Json;
  otherBatch: Json;
  templateId: string;
  students: Array<{ user: IUser; token: string; student: Json }>;
}

/** An institute with one batch of `count` linked students (accounts the institute created — QA-BL-009), a 2-question template, and a second batch. */
async function portalWorld(count: number, credits: number): Promise<PortalWorld> {
  const world = await createInstituteWorld();
  const course = await createCourse(world, { name: 'Placement course' });
  const batch = await createBatch(world, course.id, { name: 'Placement batch' });
  const otherBatch = await createBatch(world, course.id, { name: 'Other batch' });
  const { templateId } = await createTemplate(world, { batchId: batch.id });
  const students = [];
  for (let i = 0; i < count; i++) {
    const user = await markAccountProvisionedBy(world, await createUser({ label: `portal-student-${i}` }));
    const student = await createStudent(world, { firstName: `Student${i}`, email: user.email, batchId: batch.id });
    students.push({ user, token: await tokenFor(user), student });
  }
  if (credits > 0) await grantInstituteCredits(world, credits);
  return { world, batch, otherBatch, templateId, students };
}

const portal = (token: string) => ({
  get: (path: string) => api().get(`/api/v1/student-portal${path}`).set(authHeader(token)),
  start: (assignmentId: string) => api().post(`/api/v1/student-portal/assignments/${assignmentId}/start`).set(authHeader(token)),
});

/** Answers every question of a started interview through the real answer endpoint. */
async function answerAll(token: string, interviewId: string, total: number): Promise<void> {
  for (let n = 1; n <= total; n++) {
    const res = await api()
      .post('/api/v1/interview/answer')
      .set(authHeader(token))
      .send({ interviewId, questionNumber: n, answer: `Answer ${n}: a closure keeps access to its lexical scope; REST maps resources to HTTP verbs.` });
    if (res.status !== 200) throw new Error(`answer ${n} failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
}

describe('Student portal: assignments and access', () => {
  let pw: PortalWorld;
  let assignmentIds: string[];
  beforeAll(async () => {
    pw = await portalWorld(2, 5);
    assignmentIds = await assignInterview(pw.world, pw.templateId, pw.students.map((s) => s.student.id), { dueAt: '2030-01-15T00:00:00.000Z', instructions: 'Use a quiet room' });
  });

  it('[TC-SP-001] a linked student\'s dashboard shows only their own institute block, counts and upcoming assignment; a user with no student record gets no blocks', async () => {
    const me = pw.students[0];
    const res = await portal(me.token).get('/dashboard');
    expect(res.status).toBe(200);
    expect(res.body.data.dashboards).toHaveLength(1);
    const block = res.body.data.dashboards[0];
    expect(block.organization).toEqual({ id: pw.world.orgId, name: pw.world.organization.name });
    expect(block.student).toMatchObject({ id: me.student.id, firstName: 'Student0', batchId: pw.batch.id });
    expect(block.summary).toEqual({ totalAssignments: 1, pending: 1, inProgress: 0, completed: 0, overdue: 0 });
    expect(block.upcomingAssignments).toEqual([
      expect.objectContaining({ assignmentId: assignmentIds[0], templateName: 'QA Placement Template', status: 'assigned', instructions: 'Use a quiet room' }),
    ]);
    expect(JSON.stringify(res.body)).not.toContain(pw.students[1].student.id);

    const nobody = await createUser({ label: 'portal-nobody' });
    expect((await portal(await tokenFor(nobody)).get('/dashboard')).body.data).toEqual({ dashboards: [] });
    expect((await api().get('/api/v1/student-portal/dashboard')).status).toBe(401);
  });

  it('[TC-SP-002] the assignment list returns only the caller\'s assignments, honours status/organization filters and paging, and validates them', async () => {
    const me = portal(pw.students[0].token);
    const res = await me.get('/assignments');
    expect(res.status).toBe(200);
    expect(res.body.data.assignments.map((a: Json) => a.assignmentId)).toEqual([assignmentIds[0]]);
    expect(res.body.data.assignments[0]).toMatchObject({ organization: { id: pw.world.orgId }, student: { id: pw.students[0].student.id }, template: { name: 'QA Placement Template' }, status: 'assigned' });
    expect(res.body.data.pagination).toEqual({ page: 1, limit: 20, total: 1, pages: 1 });
    expect((await me.get('/assignments?status=completed')).body.data.assignments).toEqual([]);
    expect((await me.get(`/assignments?organizationId=${new Types.ObjectId()}`)).body.data.pagination.total).toBe(0);
    expect((await me.get(`/assignments?organizationId=${pw.world.orgId}&status=assigned`)).body.data.pagination.total).toBe(1);
    for (const q of ['status=done', 'organizationId=xyz', 'page=0', 'limit=101']) {
      expect({ q, status: (await me.get(`/assignments?${q}`)).status }).toEqual({ q, status: 400 });
    }
  });

  it('[TC-SP-003] a student cannot open, start, read the session of, or read the result of another student\'s assignment (404, no state change)', async () => {
    const intruder = portal(pw.students[1].token);
    const victimAssignment = assignmentIds[0];
    expect((await intruder.get(`/assignments/${victimAssignment}`)).status).toBe(404);
    expect((await intruder.start(victimAssignment)).status).toBe(404);
    expect((await intruder.get(`/assignments/${victimAssignment}/session`)).status).toBe(404);
    expect((await intruder.get(`/assignments/${victimAssignment}/result`)).status).toBe(404);
    expect((await intruder.get('/assignments/not-an-id')).status).toBe(400);
    expect((await intruder.get(`/assignments/${new Types.ObjectId()}`)).status).toBe(404);
    expect((await InstituteStudentInterviewAssignment.findById(victimAssignment).lean())!).toMatchObject({ status: 'assigned' });
    expect(await instituteCreditBalance(pw.world)).toBe(5);
  });

  it('[TC-SP-004] before starting, the session and result are 409 "not started"; institute staff cannot use the student portal to reach the assignment', async () => {
    const me = portal(pw.students[0].token);
    const session = await me.get(`/assignments/${assignmentIds[0]}/session`);
    expect(session.status).toBe(409);
    expect(session.body.message).toMatch(/not been started/);
    expect((await me.get(`/assignments/${assignmentIds[0]}/result`)).status).toBe(409);
    expect((await portal(pw.world.owner.token).get(`/assignments/${assignmentIds[0]}`)).status).toBe(404);
    expect((await portal(pw.world.trainer.token).start(assignmentIds[0])).status).toBe(404);
  });

  it('[TC-SP-005] a deactivated student loses portal access to everything, and regains it when reactivated; an unlinked student loses access too', async () => {
    const target = pw.students[1];
    const me = portal(target.token);
    const owner = as(pw.world.owner.token);
    expect((await owner.del(`${pw.world.base}/students/${target.student.id}`)).status).toBe(200);
    expect((await me.get('/dashboard')).body.data.dashboards).toEqual([]);
    expect((await me.get('/assignments')).body.data.assignments).toEqual([]);
    expect((await me.get(`/assignments/${assignmentIds[1]}`)).status).toBe(404);
    expect((await me.start(assignmentIds[1])).status).toBe(404);
    expect((await me.get('/readiness')).body.data.readiness).toEqual([]);
    expect((await me.get('/history')).body.data.history).toEqual([]);
    expect(await instituteCreditBalance(pw.world)).toBe(5);

    expect((await owner.post(`${pw.world.base}/students/${target.student.id}/reactivate`)).status).toBe(200);
    expect((await me.get(`/assignments/${assignmentIds[1]}`)).status).toBe(200);

    expect((await owner.del(`${pw.world.base}/students/${target.student.id}/link-user`)).status).toBe(200);
    expect((await me.get(`/assignments/${assignmentIds[1]}`)).status).toBe(404);
    expect((await me.get('/dashboard')).body.data.dashboards).toEqual([]);
    expect((await owner.post(`${pw.world.base}/students/${target.student.id}/link-user`)).status).toBe(200);
    expect((await me.get(`/assignments/${assignmentIds[1]}`)).status).toBe(200);
  });

  it('[TC-SP-006] a cancelled assignment is shown as cancelled and cannot be started; no credit is consumed', async () => {
    const extra = await createTemplate(pw.world, { batchId: pw.batch.id }, { name: 'Cancelled mock' });
    const [assignmentId] = await assignInterview(pw.world, extra.templateId, [pw.students[0].student.id]);
    expect((await as(pw.world.owner.token).post(`${pw.world.base}/interview-assignments/${assignmentId}/cancel`)).status).toBe(200);
    const me = portal(pw.students[0].token);
    expect((await me.get(`/assignments/${assignmentId}`)).body.data.assignment.status).toBe('cancelled');
    const start = await me.start(assignmentId);
    expect(start.status).toBe(409);
    expect(start.body.message).toMatch(/cancelled/);
    expect(await instituteCreditBalance(pw.world)).toBe(5);
    expect(await Interview.countDocuments({ organizationId: pw.world.organization._id })).toBe(0);
  });
});

describe('Student portal: starting an interview (credits, idempotency, concurrency, recovery)', () => {
  it('[TC-SP-007] with no institute credits the start is refused (402) and the assignment stays assigned; after a grant it starts, debits exactly one credit and creates a real interview for the student', async () => {
    const pw = await portalWorld(1, 0);
    const [assignmentId] = await assignInterview(pw.world, pw.templateId, [pw.students[0].student.id]);
    const me = portal(pw.students[0].token);

    const refused = await me.start(assignmentId);
    expect(refused.status).toBe(402);
    expect(refused.body.code).toBe('INSUFFICIENT_INTERVIEW_CREDITS'); // QA-BL-317 (QA-5B): one shared insufficient-credit code
    expect((await InstituteStudentInterviewAssignment.findById(assignmentId).lean())!.status).toBe('assigned');
    expect(await Interview.countDocuments({ organizationId: pw.world.organization._id })).toBe(0);

    await grantInstituteCredits(pw.world, 2);
    const started = await me.start(assignmentId);
    expect(started.status).toBe(200);
    expect(started.body.data).toMatchObject({ assignmentId, status: 'in_progress' });
    expect(started.body.data.session).toMatchObject({ status: 'in-progress', interviewMode: 'uploaded', totalQuestions: 2, currentQuestion: { questionText: 'What is a closure in JavaScript?' } });
    const interview = await Interview.findById(started.body.data.interviewId).lean();
    expect(interview!.userId!.toString()).toBe(pw.students[0].user._id.toString());
    expect(interview!.organizationId!.toString()).toBe(pw.world.orgId);
    expect(interview!.questions.map((q) => q.questionText)).toEqual(['What is a closure in JavaScript?', 'Explain how REST APIs use HTTP verbs.']);
    expect(await instituteCreditBalance(pw.world)).toBe(1);
    const ledger = await organizationInterviewCreditService.getLedger(pw.world.orgId);
    expect(ledger.transactions.map((t) => t.type).sort()).toEqual(['CONSUME', 'GRANT']);

    // Starting again is idempotent: same interview, no second debit.
    const again = await me.start(assignmentId);
    expect(again.status).toBe(200);
    expect(again.body.data.interviewId).toBe(started.body.data.interviewId);
    expect(await instituteCreditBalance(pw.world)).toBe(1);
    expect(await Interview.countDocuments({ organizationId: pw.world.organization._id })).toBe(1);
  });

  it('[TC-SP-008] concurrent starts of the same assignment create one interview and debit one credit', async () => {
    const pw = await portalWorld(1, 3);
    const [assignmentId] = await assignInterview(pw.world, pw.templateId, [pw.students[0].student.id]);
    const me = portal(pw.students[0].token);
    const results = await Promise.all([1, 2, 3].map(() => me.start(assignmentId)));
    const ok = results.filter((r) => r.status === 200);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(results.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    expect(new Set(ok.map((r) => r.body.data.interviewId)).size).toBe(1);
    expect(await Interview.countDocuments({ organizationId: pw.world.organization._id })).toBe(1);
    expect(await instituteCreditBalance(pw.world)).toBe(2);
    const stored = await InstituteStudentInterviewAssignment.findById(assignmentId).lean();
    expect(stored!.interviewId!.toString()).toBe(ok[0].body.data.interviewId);
  });

  it('[TC-SP-009] if the interview cannot be written after the credit is taken, the credit is refunded, the assignment returns to "assigned", and a retry succeeds with a single net debit', async () => {
    const pw = await portalWorld(1, 1);
    const [assignmentId] = await assignInterview(pw.world, pw.templateId, [pw.students[0].student.id]);
    const me = portal(pw.students[0].token);
    const failure = jest.spyOn(Interview.prototype, 'save').mockRejectedValueOnce(new Error('QA simulated database write failure'));
    const failed = await me.start(assignmentId);
    failure.mockRestore();
    expect(failed.status).toBe(500);
    expect(failed.body.error).toBe('Internal Server Error');
    expect(await instituteCreditBalance(pw.world)).toBe(1);
    const ledger = await organizationInterviewCreditService.getLedger(pw.world.orgId);
    expect(ledger.transactions.map((t) => t.type).sort()).toEqual(['CONSUME', 'GRANT', 'REFUND']);
    const stored = await InstituteStudentInterviewAssignment.findById(assignmentId).lean();
    expect(stored!.status).toBe('assigned');
    expect(stored!.interviewId).toBeUndefined();
    expect(await Interview.countDocuments({ organizationId: pw.world.organization._id })).toBe(0);

    const retry = await me.start(assignmentId);
    expect(retry.status).toBe(200);
    expect(await instituteCreditBalance(pw.world)).toBe(0);
  });
});

describe('Completed interview: student, trainer and institute views agree', () => {
  let pw: PortalWorld;
  let assignmentId: string;
  let interviewId: string;
  beforeAll(async () => {
    pw = await portalWorld(2, 5);
    [assignmentId] = await assignInterview(pw.world, pw.templateId, [pw.students[0].student.id]);
    await assignInterview(pw.world, pw.templateId, [pw.students[1].student.id]);
    await assignTrainer(pw.world, pw.world.trainer, { batchId: pw.batch.id });
    const started = await portal(pw.students[0].token).start(assignmentId);
    interviewId = started.body.data.interviewId;
    await answerAll(pw.students[0].token, interviewId, 2);
  });

  it('[TC-SP-010] answering every question completes the interview and flips the assignment to completed; the session reports completion', async () => {
    const interview = await Interview.findById(interviewId).lean();
    expect(interview!.status).toBe('completed');
    expect(interview!.questions.every((q) => q.evaluation && q.evaluation.overallScore === 7.5)).toBe(true);
    const me = portal(pw.students[0].token);
    expect((await me.get(`/assignments/${assignmentId}`)).body.data.assignment.status).toBe('completed');
    const session = await me.get(`/assignments/${assignmentId}/session`);
    expect(session.status).toBe(200);
    expect(session.body.data.session).toMatchObject({ interviewId, status: 'completed', progress: { answered: 2, total: 2 } });
    // Starting a completed assignment again returns it without a new debit.
    const restart = await me.start(assignmentId);
    expect(restart.status).toBe(200);
    expect(restart.body.data.interviewId).toBe(interviewId);
    expect(await instituteCreditBalance(pw.world)).toBe(4);
  });

  it('[TC-SP-011] the student reads the result (full report from real evaluations) and the history row carries the score', async () => {
    const me = portal(pw.students[0].token);
    const result = await me.get(`/assignments/${assignmentId}/result`);
    expect(result.status).toBe(200);
    expect(result.body.data.assignment).toMatchObject({ assignmentId, status: 'completed' });
    expect(result.body.data.report.interview).toMatchObject({ id: interviewId, totalQuestions: 2, answeredQuestions: 2 });
    expect(result.body.data.report.questions).toHaveLength(2);
    const stored = await Interview.findById(interviewId).lean();
    expect(stored!.finalReport!.overallScore).toBe(7.5);

    const history = await me.get('/history');
    expect(history.status).toBe(200);
    expect(history.body.data.history).toEqual([
      expect.objectContaining({ assignmentId, interviewId, status: 'completed', score: 7.5, organization: { id: pw.world.orgId, name: pw.world.organization.name } }),
    ]);
    expect((await portal(pw.students[1].token).get('/history')).body.data.history).toEqual([]);
    expect((await portal(pw.students[1].token).get(`/assignments/${assignmentId}/result`)).status).toBe(404);
  });

  it('[TC-SP-012] the result of an in-progress assignment is 409 "not completed"', async () => {
    const other = pw.students[1];
    const list = await portal(other.token).get('/assignments');
    const theirs = list.body.data.assignments[0].assignmentId;
    expect((await portal(other.token).start(theirs)).status).toBe(200);
    const res = await portal(other.token).get(`/assignments/${theirs}/result`);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/not completed/);
  });

  it('[TC-SP-013] placement readiness from real interview results is identical in the student portal, the trainer batch view and the institute batch view', async () => {
    // The final report has been generated (TC-SP-011). See QA-BL-076 for readiness before that.
    const mine = await portal(pw.students[0].token).get('/readiness');
    expect(mine.status).toBe(200);
    expect(mine.body.data.readiness).toHaveLength(1);
    const row = mine.body.data.readiness[0];
    expect(row).toMatchObject({
      organization: { id: pw.world.orgId },
      student: { id: pw.students[0].student.id, batchId: pw.batch.id },
      readinessScore: EXPECTED_READINESS,
      readinessLevel: 'interview_ready',
      insufficientData: false,
      interviewsCompleted: 1,
      scoredInterviews: 1,
      components: EXPECTED_COMPONENTS,
    });

    const trainerView = await as(pw.world.trainer.token).get(`${pw.world.base}/trainer-batches/${pw.batch.id}/readiness`);
    const instituteView = await as(pw.world.owner.token).get(`${pw.world.base}/batches/${pw.batch.id}/readiness`);
    for (const view of [trainerView, instituteView]) {
      expect(view.status).toBe(200);
      expect(view.body.data.summary).toEqual({
        totalStudents: 2, studentsAssessed: 1, insufficientData: 1, averageReadinessScore: EXPECTED_READINESS,
        needsFoundation: 0, developing: 0, interviewReady: 1, strong: 0, excellent: 0,
      });
      const studentRow = view.body.data.students.find((s: Json) => s.student.id === pw.students[0].student.id);
      expect(studentRow).toMatchObject({ readinessScore: row.readinessScore, readinessLevel: row.readinessLevel, components: row.components, scoredInterviews: 1 });
      expect(view.body.data.students[0].student.id).toBe(pw.students[0].student.id);
    }
    expect(trainerView.body.data).toEqual(instituteView.body.data);
  });

  it('[TC-SP-014] the trainer dashboard, batch analytics and skill gaps reflect the completed interview and its scores', async () => {
    const trainer = as(pw.world.trainer.token);
    const dashboard = await trainer.get(`${pw.world.base}/trainer-dashboard`);
    expect(dashboard.body.data.summary).toMatchObject({ totalStudents: 2, totalInterviewAssignments: 2, completed: 1, inProgress: 1, pending: 0 });

    const analytics = await trainer.get(`${pw.world.base}/trainer-batches/${pw.batch.id}/analytics`);
    expect(analytics.body.data.summary).toEqual({
      totalStudents: 2, studentsWithAssignments: 2, totalAssignments: 2, pending: 0, inProgress: 1,
      completed: 1, overdue: 0, completionRate: 50, averageScore: 7.5,
    });
    expect(analytics.body.data.students[0]).toMatchObject({ student: { id: pw.students[0].student.id }, completed: 1, averageScore: 7.5 });

    const gaps = await trainer.get(`${pw.world.base}/trainer-batches/${pw.batch.id}/skill-gaps`);
    expect(gaps.status).toBe(200);
    expect(gaps.body.data.summary).toEqual({ totalStudents: 2, studentsAssessed: 1, completedInterviews: 1, skillsObserved: 4 });
    expect(gaps.body.data.strongestSkills[0]).toEqual({ skill: 'Confidence', evidenceCount: 2, averageScore: 9 });
    expect(gaps.body.data.skillGaps[0]).toEqual({ skill: 'Communication', evidenceCount: 2, averageScore: 6 });
  });

  it('[TC-SP-015] the assigned trainer lists and opens the student\'s report; an unassigned trainer cannot', async () => {
    const trainer = as(pw.world.trainer.token);
    const list = await trainer.get(`${pw.world.base}/trainer-students/${pw.students[0].student.id}/reports`);
    expect(list.status).toBe(200);
    expect(list.body.data.reports).toEqual([expect.objectContaining({ assignmentId, interviewId, score: 7.5, template: { id: pw.templateId, name: 'QA Placement Template' } })]);
    const detail = await trainer.get(`${pw.world.base}/trainer-students/${pw.students[0].student.id}/reports/${assignmentId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.student).toEqual({ id: pw.students[0].student.id, firstName: 'Student0', lastName: 'Student' });
    expect(detail.body.data.report.interview.id).toBe(interviewId);
    expect(JSON.stringify(detail.body.data.student)).not.toContain('@');

    const unassigned = await addTrainer(pw.world, 'unassigned-trainer');
    const stranger = as(unassigned.token);
    expect((await stranger.get(`${pw.world.base}/trainer-students/${pw.students[0].student.id}/reports`)).status).toBe(404);
    expect((await stranger.get(`${pw.world.base}/trainer-students/${pw.students[0].student.id}/reports/${assignmentId}`)).status).toBe(404);
  });

  it('[TC-SP-016] a student of two institutes sees one block per institute and can filter by organization', async () => {
    const second = await createInstituteWorld();
    const course = await createCourse(second);
    const batch = await createBatch(second, course.id);
    const me = pw.students[0];
    // QA-BL-009: the second institute did not create this account; the provenance stands in for a link the person
    // agreed to (no student consent flow exists yet). Links that existed before QA-5C are untouched.
    await markAccountProvisionedBy(second, me.user);
    const there = await createStudent(second, { firstName: 'Twice', email: me.user.email, batchId: batch.id });
    expect(there.userId).toBe(me.user._id.toString());
    const { templateId } = await createTemplate(second, { batchId: batch.id }, { name: 'Second institute mock' });
    await assignInterview(second, templateId, [there.id]);

    const dash = await portal(me.token).get('/dashboard');
    expect(dash.body.data.dashboards.map((d: Json) => d.organization.id).sort()).toEqual([pw.world.orgId, second.orgId].sort());
    const all = await portal(me.token).get('/assignments');
    expect(all.body.data.pagination.total).toBe(2);
    const filtered = await portal(me.token).get(`/assignments?organizationId=${second.orgId}`);
    expect(filtered.body.data.assignments.map((a: Json) => a.template.name)).toEqual(['Second institute mock']);
    const readiness = await portal(me.token).get(`/readiness?organizationId=${second.orgId}`);
    expect(readiness.body.data.readiness).toEqual([expect.objectContaining({ organization: { id: second.orgId, name: second.organization.name }, insufficientData: true, readinessScore: null })]);
  });
});
