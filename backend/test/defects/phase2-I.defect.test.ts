/**
 * Open defects found by QA Phase 2, group I (institute structure, trainers, students,
 * student portal and placement readiness). Each test asserts the CORRECT behaviour and
 * fails while its defect is open. Placeholder bug ids (QA-BL-P2-I<n>) are renumbered
 * centrally. Fixtures come from test/api/institute/fixtures.ts.
 */
jest.mock('express-rate-limit', () => require('../api/helpers/rateLimitPassthrough'));

import { api } from '../api/helpers/app';
import { authHeader, createUser, tokenFor } from '../api/helpers/factories';
import { captureEmails, EmailSink } from '../api/helpers/emailSink';
import InstituteStudent from '../../src/models/InstituteStudent.model';
import {
  as,
  assignInterview,
  createBatch,
  createBranch,
  createCourse,
  createInstituteWorld,
  createStudent,
  createTemplate,
  grantInstituteCredits,
  instituteCreditBalance,
  Json,
  markAccountProvisionedBy,
} from '../api/institute/fixtures';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { startOpenAIMock } = require('../../../qa/mocks/openai-server');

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

/** An institute with one linked student in a batch and a template on that batch. */
async function oneStudent(templateName?: string) {
  const world = await createInstituteWorld();
  const course = await createCourse(world);
  const batch = await createBatch(world, course.id);
  const user = await markAccountProvisionedBy(world, await createUser({ label: 'defect-student' })); // QA-BL-009
  const student = await createStudent(world, { firstName: 'Defect', email: user.email, batchId: batch.id });
  const { templateId } = await createTemplate(world, { batchId: batch.id }, templateName ? { name: templateName } : {});
  const [assignmentId] = await assignInterview(world, templateId, [student.id]);
  return { world, batch, user, token: await tokenFor(user), student, assignmentId };
}

describe('QA Phase 2 group I open defects', () => {
  it('[TC-SP-017] QA-BL-068: an assignment of a template the API accepted with a 2-character name can be started by the student', async () => {
    const { world, token, assignmentId } = await oneStudent('AB');
    await grantInstituteCredits(world, 1);
    const res = await api().post(`/api/v1/student-portal/assignments/${assignmentId}/start`).set(authHeader(token));
    // Today: 400 "Interview validation failed: topic: Topic must be at least 3 characters" (credit refunded).
    expect(res.status).toBe(200);
    expect(await instituteCreditBalance(world)).toBe(0);
  });

  it('[TC-SP-018] QA-BL-076: placement readiness counts a completed, evaluated interview before anyone has opened its report', async () => {
    const { world, token, assignmentId } = await oneStudent();
    await grantInstituteCredits(world, 1);
    const started = await api().post(`/api/v1/student-portal/assignments/${assignmentId}/start`).set(authHeader(token));
    expect(started.status).toBe(200);
    for (const n of [1, 2]) {
      const answered = await api()
        .post('/api/v1/interview/answer')
        .set(authHeader(token))
        .send({ interviewId: started.body.data.interviewId, questionNumber: n, answer: 'A complete and correct answer for the readiness defect.' });
      expect(answered.status).toBe(200);
    }
    const readiness = await api().get('/api/v1/student-portal/readiness').set(authHeader(token));
    // Today: overallPerformance null, scoredInterviews 0, readinessScore 73.33 until the report is first opened (then 74).
    expect(readiness.body.data.readiness[0]).toMatchObject({
      scoredInterviews: 1,
      readinessScore: 74,
      components: { overallPerformance: 75, technical: 80, communication: 60, problemSolving: 70, confidence: 90 },
    });
  });

  it('[TC-TRN-018] QA-BL-077: a trainer who is not assigned to a batch cannot read that batch\'s placement readiness through the institute route', async () => {
    const world = await createInstituteWorld();
    const course = await createCourse(world);
    const batch = await createBatch(world, course.id);
    await createStudent(world, { firstName: 'Private', batchId: batch.id });
    // The trainer-scoped route already refuses (404); the institute-management route does not.
    expect((await as(world.trainer.token).get(`${world.base}/trainer-batches/${batch.id}/readiness`)).status).toBe(404);
    const res = await as(world.trainer.token).get(`${world.base}/batches/${batch.id}/readiness`);
    expect(res.status).toBe(403);
  });

  it('[TC-STU-021] QA-BL-069: the student form payload (blank optional fields sent as null) creates a student', async () => {
    const world = await createInstituteWorld();
    const res = await as(world.owner.token).post(`${world.base}/students`, {
      firstName: 'Only first name',
      lastName: null, email: null, phone: null, enrollmentNumber: null, graduationYear: null, batchId: null, courseId: null, branchId: null,
    });
    expect(res.status).toBe(201);
  });

  it('[TC-BAT-008] QA-BL-069: the batch form payload (blank optional fields sent as null) creates a batch', async () => {
    const world = await createInstituteWorld();
    const course = await createCourse(world);
    const res = await as(world.owner.token).post(`${world.base}/batches`, {
      name: 'Batch from form', courseId: course.id, code: '', branchId: null, academicYear: null, startDate: null, endDate: null, capacity: null,
    });
    expect(res.status).toBe(201);
  });

  it('[TC-CRS-007] QA-BL-069: the course form payload (blank duration sent as null) creates a course', async () => {
    const world = await createInstituteWorld();
    const res = await as(world.owner.token).post(`${world.base}/courses`, { name: 'Course from form', branchId: null, code: '', description: '', durationMonths: null });
    expect(res.status).toBe(201);
  });

  it('[TC-STU-022] QA-BL-064: uploading an unsupported file type to the people import is a 400, not a 500', async () => {
    const world = await createInstituteWorld();
    const res = await api().post(`${world.base}/people/import/preview`).set(authHeader(world.owner.token)).attach('file', Buffer.from('name,email,userType\n'), 'people.txt');
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Unsupported file type/);
  });

  it('[TC-STU-023] QA-BL-100: a student cannot be enrolled into a deactivated batch', async () => {
    const world = await createInstituteWorld();
    const batch = await createBatch(world, (await createCourse(world)).id);
    expect((await as(world.owner.token).del(`${world.base}/batches/${batch.id}`)).status).toBe(200);
    const res = await as(world.owner.token).post(`${world.base}/students`, { firstName: 'Late', batchId: batch.id });
    expect(res.status).toBe(400);
    expect(await InstituteStudent.countDocuments({ organizationId: world.organization._id })).toBe(0);
  });

  it('[TC-BAT-009] QA-BL-100: a batch cannot be created under a deactivated course', async () => {
    const world = await createInstituteWorld();
    const course = await createCourse(world);
    expect((await as(world.owner.token).del(`${world.base}/courses/${course.id}`)).status).toBe(200);
    expect((await as(world.owner.token).post(`${world.base}/batches`, { name: 'Orphan', courseId: course.id })).status).toBe(400);
  });

  it('[TC-CRS-008] QA-BL-100: a course cannot be created under a deactivated branch', async () => {
    const world = await createInstituteWorld();
    const branch = await createBranch(world);
    expect((await as(world.owner.token).del(`${world.base}/branches/${branch.id}`)).status).toBe(200);
    expect((await as(world.owner.token).post(`${world.base}/courses`, { name: 'Orphan', branchId: branch.id })).status).toBe(400);
  });

  it('[TC-STU-024] QA-BL-112: a student without a batch cannot combine a branch-scoped course with a different branch', async () => {
    const world = await createInstituteWorld();
    const branchA = await createBranch(world, { name: 'A' });
    const branchB = await createBranch(world, { name: 'B' });
    const course = await createCourse(world, { branchId: branchA.id });
    // The same combination is already refused for batches (400 "branchId does not match the selected course's branch").
    expect((await as(world.owner.token).post(`${world.base}/batches`, { name: 'X', courseId: course.id, branchId: branchB.id })).status).toBe(400);
    const res = await as(world.owner.token).post(`${world.base}/students`, { firstName: 'Split', courseId: course.id, branchId: branchB.id });
    expect(res.status).toBe(400);
  });

  it('[TC-STU-025] QA-BL-101: the email of a linked student cannot be changed to an address that does not belong to the linked account', async () => {
    const world = await createInstituteWorld();
    const user = await markAccountProvisionedBy(world, await createUser({ label: 'linked-owner' })); // QA-BL-009
    const student = await createStudent(world, { firstName: 'Linked', email: user.email });
    expect(student.userId).toBe(user._id.toString());
    const res = await as(world.owner.token).put(`${world.base}/students/${student.id}`, { email: 'someone-else@qa.example.com' });
    // Today: 200; the roster shows the new address while the record stays linked to the original account.
    expect(res.status).toBe(409);
    expect((await InstituteStudent.findById(student.id).lean())!.email).toBe(user.email);
  });
});
