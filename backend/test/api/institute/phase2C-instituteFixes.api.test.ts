/**
 * QA Phase 2C (workstream D) — regression tests for the institute-management fixes:
 * QA-BL-068 (template name vs Interview topic), QA-BL-069 (null optional fields from the forms),
 * QA-BL-076 (scores before the report is opened), QA-BL-077 (management readiness route scope),
 * QA-BL-100 (deactivated parents), QA-BL-101 (linked student email), QA-BL-112 (course/branch match).
 * The linked defect tests live in test/defects/phase2-I.defect.test.ts; these cover the surrounding
 * positive, negative, role and update/bulk paths.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { api } from '../helpers/app';
import { authHeader, createUser, tokenFor } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import InstituteStudent from '../../../src/models/InstituteStudent.model';
import InstituteCourse from '../../../src/models/InstituteCourse.model';
import InstituteBatch from '../../../src/models/InstituteBatch.model';
import Interview from '../../../src/models/interview.model';
import { deriveInterviewTopic } from '../../../src/services/InstituteStudentInterviewAssignmentService';
import {
  addTrainer,
  as,
  assignInterview,
  assignTrainer,
  createBatch,
  createBranch,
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

let mock: { baseURL: string; addFixture(f: Json): void; close(): Promise<void> };
let previousBase: string | undefined;
let mail: EmailSink;

beforeAll(async () => {
  mock = await startOpenAIMock({ port: 0 });
  previousBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL = mock.baseURL;
  mock.addFixture({
    match: /IMPORTANT: For EACH dimension, provide/,
    content: JSON.stringify({
      dimensions: [
        { name: 'technical', label: 'Technical Knowledge', score: 8, description: 'Accuracy' },
        { name: 'problemSolving', label: 'Problem Solving', score: 7, description: 'Approach' },
        { name: 'communication', label: 'Communication', score: 6, description: 'Clarity' },
        { name: 'confidence', label: 'Confidence', score: 9, description: 'Presence' },
      ],
      overallScore: 7.5,
      strengths: ['Clear'],
      weaknesses: ['Depth'],
      suggestions: ['Examples'],
      missingPoints: [],
    }),
  });
});
afterAll(async () => {
  process.env.OPENAI_BASE_URL = previousBase;
  await mock.close();
});
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

/** One linked student in a batch with a template assigned; returns everything a flow needs. */
async function linkedStudentWithAssignment(world: InstituteWorld, templateName?: string) {
  const course = await createCourse(world);
  const batch = await createBatch(world, course.id);
  const user = await markAccountProvisionedBy(world, await createUser({ label: 'p2c-student' })); // QA-BL-009
  const student = await createStudent(world, { firstName: 'P2C', email: user.email, batchId: batch.id });
  const { templateId } = await createTemplate(world, { batchId: batch.id }, templateName ? { name: templateName } : {});
  const [assignmentId] = await assignInterview(world, templateId, [student.id]);
  return { course, batch, user, token: await tokenFor(user), student, assignmentId, templateId };
}

/** The student starts the assignment and answers every question (the interview completes; no report is opened). */
async function completeAssignment(token: string, assignmentId: string): Promise<string> {
  const started = await api().post(`/api/v1/student-portal/assignments/${assignmentId}/start`).set(authHeader(token));
  expect(started.status).toBe(200);
  const interviewId = started.body.data.interviewId as string;
  for (const n of [1, 2]) {
    const answered = await api()
      .post('/api/v1/interview/answer')
      .set(authHeader(token))
      .send({ interviewId, questionNumber: n, answer: 'A complete and correct answer for the phase 2C regression.' });
    expect(answered.status).toBe(200);
  }
  return interviewId;
}

describe('QA-BL-068: institute template names always give a startable interview', () => {
  it('[TC-INST-P2CD-001] deriveInterviewTopic keeps valid names and makes 1-character and over-long names fit the Interview topic rules (2-100)', () => {
    expect(deriveInterviewTopic('Java Basics')).toBe('Java Basics');
    expect(deriveInterviewTopic('  AB  ')).toBe('AB');
    expect(deriveInterviewTopic('A')).toBe('A interview');
    expect(deriveInterviewTopic('')).toBe('Interview');
    const long = 'L'.repeat(150);
    expect(deriveInterviewTopic(long)).toHaveLength(100);
  });

  it('[TC-INST-P2CD-002] a 1-character template name can be started; exactly one institute credit is consumed and the interview topic satisfies the schema', async () => {
    const world = await createInstituteWorld();
    const { token, assignmentId } = await linkedStudentWithAssignment(world, 'Q');
    await grantInstituteCredits(world, 2);
    const res = await api().post(`/api/v1/student-portal/assignments/${assignmentId}/start`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(await instituteCreditBalance(world)).toBe(1);
    const interview = await Interview.findById(res.body.data.interviewId).lean();
    expect(interview!.topic).toBe('Q interview');
  });

  it('[TC-INST-P2CD-003] a 150-character template name can be started; the interview topic is cut to 100 characters', async () => {
    const world = await createInstituteWorld();
    const { token, assignmentId } = await linkedStudentWithAssignment(world, 'N'.repeat(150));
    await grantInstituteCredits(world, 1);
    const res = await api().post(`/api/v1/student-portal/assignments/${assignmentId}/start`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect((await Interview.findById(res.body.data.interviewId).lean())!.topic).toBe('N'.repeat(100));
    expect(await instituteCreditBalance(world)).toBe(0);
  });
});

describe('QA-BL-069: blank optional fields sent as null', () => {
  it('[TC-INST-P2CD-004] null optional fields are stored as "not provided" on create (course, batch, student)', async () => {
    const world = await createInstituteWorld();
    const course = await as(world.owner.token).post(`${world.base}/courses`, { name: 'Null course', branchId: null, code: null, description: null, durationMonths: null });
    expect(course.status).toBe(201);
    const storedCourse = await InstituteCourse.findById(course.body.data.course.id).lean();
    expect(storedCourse!.durationMonths).toBeUndefined();
    expect(storedCourse!.code).toBeUndefined();

    const batch = await as(world.owner.token).post(`${world.base}/batches`, { name: 'Null batch', courseId: course.body.data.course.id, code: null, academicYear: null, capacity: null, startDate: null, endDate: null });
    expect(batch.status).toBe(201);
    const storedBatch = await InstituteBatch.findById(batch.body.data.batch.id).lean();
    expect(storedBatch!.capacity).toBeUndefined();
    expect(storedBatch!.academicYear).toBeUndefined();

    const student = await as(world.owner.token).post(`${world.base}/students`, { firstName: 'Nully', lastName: null, email: null, phone: null, enrollmentNumber: null, graduationYear: null });
    expect(student.status).toBe(201);
    const storedStudent = await InstituteStudent.findById(student.body.data.student.id).lean();
    expect(storedStudent).toMatchObject({ firstName: 'Nully' });
    expect(storedStudent!.email).toBeUndefined();
    expect(storedStudent!.graduationYear).toBeUndefined();
  });

  it('[TC-INST-P2CD-005] null on update clears an optional field (course durationMonths, batch capacity/academicYear, student phone/graduationYear)', async () => {
    const world = await createInstituteWorld();
    const course = await createCourse(world, { durationMonths: 6, code: 'C6' });
    const batch = await createBatch(world, course.id, { capacity: 30, academicYear: '2026-27' });
    const student = await createStudent(world, { phone: '+91 99999 00000', graduationYear: 2027 });

    expect((await as(world.owner.token).put(`${world.base}/courses/${course.id}`, { durationMonths: null, code: null })).status).toBe(200);
    expect((await as(world.owner.token).put(`${world.base}/batches/${batch.id}`, { capacity: null, academicYear: null })).status).toBe(200);
    expect((await as(world.owner.token).put(`${world.base}/students/${student.id}`, { phone: null, graduationYear: null, lastName: null })).status).toBe(200);

    const c = await InstituteCourse.findById(course.id).lean();
    expect(c!.durationMonths).toBeUndefined();
    expect(c!.code).toBeUndefined();
    const b = await InstituteBatch.findById(batch.id).lean();
    expect(b!.capacity).toBeUndefined();
    expect(b!.academicYear).toBeUndefined();
    const s = await InstituteStudent.findById(student.id).lean();
    expect(s!.phone).toBeUndefined();
    expect(s!.graduationYear).toBeUndefined();
    expect(s!.lastName).toBeUndefined();
  });

  it('[TC-INST-P2CD-006] required fields are not loosened: null name/firstName/courseId and invalid optional values are still 400', async () => {
    const world = await createInstituteWorld();
    const course = await createCourse(world);
    expect((await as(world.owner.token).post(`${world.base}/courses`, { name: null })).status).toBe(400);
    expect((await as(world.owner.token).post(`${world.base}/batches`, { name: 'B', courseId: null })).status).toBe(400);
    expect((await as(world.owner.token).post(`${world.base}/students`, { firstName: null })).status).toBe(400);
    expect((await as(world.owner.token).post(`${world.base}/courses`, { name: 'Bad', durationMonths: 0 })).status).toBe(400);
    expect((await as(world.owner.token).post(`${world.base}/batches`, { name: 'Bad', courseId: course.id, capacity: -1 })).status).toBe(400);
    expect((await as(world.owner.token).post(`${world.base}/students`, { firstName: 'Bad', email: 'not-an-email' })).status).toBe(400);
    expect(await InstituteStudent.countDocuments({ organizationId: world.organization._id })).toBe(0);
  });
});

describe('QA-BL-100: deactivated parents accept no new children', () => {
  it('[TC-INST-P2CD-007] moving an existing batch to a deactivated course, or a course to a deactivated branch, is refused (400) and nothing changes', async () => {
    const world = await createInstituteWorld();
    const branch = await createBranch(world, { name: 'Closed branch' });
    const liveCourse = await createCourse(world, { name: 'Live course' });
    const deadCourse = await createCourse(world, { name: 'Dead course' });
    const batch = await createBatch(world, liveCourse.id);
    expect((await as(world.owner.token).del(`${world.base}/courses/${deadCourse.id}`)).status).toBe(200);
    expect((await as(world.owner.token).del(`${world.base}/branches/${branch.id}`)).status).toBe(200);

    const moveBatch = await as(world.owner.token).put(`${world.base}/batches/${batch.id}`, { courseId: deadCourse.id });
    expect(moveBatch.status).toBe(400);
    expect(moveBatch.body.message).toBe('Course is not active');
    expect((await InstituteBatch.findById(batch.id).lean())!.courseId.toString()).toBe(liveCourse.id);

    const moveCourse = await as(world.owner.token).put(`${world.base}/courses/${liveCourse.id}`, { branchId: branch.id });
    expect(moveCourse.status).toBe(400);
    expect(moveCourse.body.message).toBe('Branch is not active');
  });

  it('[TC-INST-P2CD-008] children of a parent deactivated later can still be edited (the edit form re-sends the current parent)', async () => {
    const world = await createInstituteWorld();
    const course = await createCourse(world);
    const batch = await createBatch(world, course.id);
    const student = await createStudent(world, { batchId: batch.id });
    expect((await as(world.owner.token).del(`${world.base}/batches/${batch.id}`)).status).toBe(200);
    expect((await as(world.owner.token).del(`${world.base}/courses/${course.id}`)).status).toBe(200);

    const editStudent = await as(world.owner.token).put(`${world.base}/students/${student.id}`, { firstName: 'Renamed', batchId: batch.id, courseId: course.id, branchId: null });
    expect(editStudent.status).toBe(200);
    expect(editStudent.body.data.student.firstName).toBe('Renamed');
    const editBatch = await as(world.owner.token).put(`${world.base}/batches/${batch.id}`, { name: 'Renamed batch', courseId: course.id });
    expect(editBatch.status).toBe(200);
  });

  it('[TC-INST-P2CD-009] bulk create and bulk assign refuse a deactivated batch per row, and still process valid rows', async () => {
    const world = await createInstituteWorld();
    const course = await createCourse(world);
    const live = await createBatch(world, course.id, { name: 'Live' });
    const dead = await createBatch(world, course.id, { name: 'Dead' });
    expect((await as(world.owner.token).del(`${world.base}/batches/${dead.id}`)).status).toBe(200);

    const bulk = await as(world.owner.token).post(`${world.base}/students/bulk`, { students: [{ firstName: 'Ok', batchId: live.id }, { firstName: 'No', batchId: dead.id }] });
    expect(bulk.status).toBe(200);
    expect(bulk.body.data).toMatchObject({ total: 2, created: 1, failed: 1 });

    const student = await createStudent(world, { firstName: 'Mover' });
    const assign = await as(world.owner.token).post(`${world.base}/students/assign`, { studentIds: [student.id], batchId: dead.id });
    expect(assign.status).toBe(200);
    expect(assign.body.data).toMatchObject({ assigned: 0, failed: 1 });
    expect(assign.body.data.results[0].error).toBe('Batch is not active');
    expect((await InstituteStudent.findById(student.id).lean())!.batchId).toBeUndefined();
  });

  it('[TC-INST-P2CD-010] a student cannot be given a deactivated course or branch directly (no batch)', async () => {
    const world = await createInstituteWorld();
    const course = await createCourse(world);
    const branch = await createBranch(world);
    expect((await as(world.owner.token).del(`${world.base}/courses/${course.id}`)).status).toBe(200);
    expect((await as(world.owner.token).del(`${world.base}/branches/${branch.id}`)).status).toBe(200);
    expect((await as(world.owner.token).post(`${world.base}/students`, { firstName: 'X', courseId: course.id })).status).toBe(400);
    expect((await as(world.owner.token).post(`${world.base}/students`, { firstName: 'Y', branchId: branch.id })).status).toBe(400);
    expect(await InstituteStudent.countDocuments({ organizationId: world.organization._id })).toBe(0);
  });
});

describe('QA-BL-112: course and branch of a student without a batch must agree', () => {
  it('[TC-INST-P2CD-011] matching branch is accepted on create; a mismatch on update and in bulk assign is refused', async () => {
    const world = await createInstituteWorld();
    const a = await createBranch(world, { name: 'A' });
    const b = await createBranch(world, { name: 'B' });
    const courseA = await createCourse(world, { branchId: a.id });
    const ok = await as(world.owner.token).post(`${world.base}/students`, { firstName: 'Match', courseId: courseA.id, branchId: a.id });
    expect(ok.status).toBe(201);
    const id = ok.body.data.student.id;

    const update = await as(world.owner.token).put(`${world.base}/students/${id}`, { branchId: b.id });
    expect(update.status).toBe(400);
    expect(update.body.message).toBe("branchId does not match the selected course's branch");
    expect((await InstituteStudent.findById(id).lean())!.branchId!.toString()).toBe(a.id);

    const other = await createStudent(world, { firstName: 'Other' });
    const assign = await as(world.owner.token).post(`${world.base}/students/assign`, { studentIds: [other.id], courseId: courseA.id, branchId: b.id });
    expect(assign.body.data).toMatchObject({ assigned: 0, failed: 1 });

    // A course without a branch can be combined with any branch.
    const openCourse = await createCourse(world, { name: 'Open course' });
    expect((await as(world.owner.token).post(`${world.base}/students`, { firstName: 'Free', courseId: openCourse.id, branchId: b.id })).status).toBe(201);
  });
});

describe('QA-BL-101: a linked student keeps the linked account\'s email', () => {
  it('[TC-INST-P2CD-012] an unchanged email, or the linked account\'s own email, is accepted; blanking it is refused (409)', async () => {
    const world = await createInstituteWorld();
    const user = await markAccountProvisionedBy(world, await createUser({ label: 'p2c-linked' })); // QA-BL-009
    const student = await createStudent(world, { firstName: 'Linked', email: user.email });
    expect(student.userId).toBe(user._id.toString());

    const same = await as(world.owner.token).put(`${world.base}/students/${student.id}`, { firstName: 'Linked again', email: user.email.toUpperCase() });
    expect(same.status).toBe(200);

    const blank = await as(world.owner.token).put(`${world.base}/students/${student.id}`, { email: null });
    expect(blank.status).toBe(409);
    expect(blank.body.code).toBe('STUDENT_LINKED_EMAIL_MISMATCH');
    expect((await InstituteStudent.findById(student.id).lean())!.email).toBe(user.email);
  });

  it('[TC-INST-P2CD-013] an unlinked student\'s email can still be changed freely', async () => {
    const world = await createInstituteWorld();
    const student = await createStudent(world, { firstName: 'Unlinked' });
    const res = await as(world.owner.token).put(`${world.base}/students/${student.id}`, { email: 'new-address@qa.example.com' });
    expect(res.status).toBe(200);
    expect((await InstituteStudent.findById(student.id).lean())!.email).toBe('new-address@qa.example.com');
  });
});

describe('QA-BL-077: the institute-management batch readiness route is for owners and admins', () => {
  it('[TC-INST-P2CD-014] owner and admin read it (200); trainer, recruiter and member are refused (403); an assigned trainer keeps the scoped trainer route', async () => {
    const world = await createInstituteWorld();
    const course = await createCourse(world);
    const batch = await createBatch(world, course.id);
    await createStudent(world, { firstName: 'Ready', batchId: batch.id });
    const url = `${world.base}/batches/${batch.id}/readiness`;

    for (const token of [world.owner.token, world.admin.token]) {
      const res = await as(token).get(url);
      expect(res.status).toBe(200);
      expect(res.body.data.summary.totalStudents).toBe(1);
    }
    for (const token of [world.trainer.token, world.recruiter.token, world.member.token]) {
      const res = await as(token).get(url);
      expect(res.status).toBe(403);
      expect(res.body.data).toBeUndefined();
    }

    const assigned = await addTrainer(world, 'p2c-assigned-trainer');
    await assignTrainer(world, assigned, { batchId: batch.id });
    expect((await as(assigned.token).get(url)).status).toBe(403);
    const scoped = await as(assigned.token).get(`${world.base}/trainer-batches/${batch.id}/readiness`);
    expect(scoped.status).toBe(200);
    expect(scoped.body.data.summary.totalStudents).toBe(1);
  });
});

describe('QA-BL-076: scores of a completed interview count before its report is opened', () => {
  it('[TC-INST-P2CD-015] trainer batch analytics, trainer student reports and the student history show the score as soon as the interview completes', async () => {
    const world = await createInstituteWorld();
    const { batch, student, token, assignmentId } = await linkedStudentWithAssignment(world);
    await assignTrainer(world, world.trainer, { batchId: batch.id });
    await grantInstituteCredits(world, 1);
    const interviewId = await completeAssignment(token, assignmentId);
    expect((await Interview.findById(interviewId).lean())!.finalReport).toBeFalsy();

    const analytics = await as(world.trainer.token).get(`${world.base}/trainer-batches/${batch.id}/analytics`);
    expect(analytics.status).toBe(200);
    expect(analytics.body.data.summary.averageScore).toBe(7.5);

    const reports = await as(world.trainer.token).get(`${world.base}/trainer-students/${student.id}/reports`);
    expect(reports.status).toBe(200);
    expect(reports.body.data.reports[0].score).toBe(7.5);

    const history = await api().get('/api/v1/student-portal/history').set(authHeader(token));
    expect(history.status).toBe(200);
    expect(history.body.data.history[0].score).toBe(7.5);

    const owner = await as(world.owner.token).get(`${world.base}/batches/${batch.id}/readiness`);
    expect(owner.body.data.students[0]).toMatchObject({ scoredInterviews: 1, components: { overallPerformance: 75 } });
  });
});
