/**
 * Institute trainers over real HTTP (QA Phase 2, group I — module M07):
 * trainer directory and profiles, trainer-to-course/batch assignments, and the
 * trainer-scoped views (dashboard, batch analytics, skill gaps, batch readiness,
 * student reports). A trainer must see only what is assigned to them, and lose it
 * when the assignment is removed. Trainer invitations are covered in
 * test/api/people/staffInvitations.api.test.ts.
 *
 * The global limiter is the shared pass-through (several hundred requests from one
 * test IP); limits are covered in rateLimits.api.test.ts.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import OrganizationMember from '../../../src/models/OrganizationMember.model';
import InstituteTrainerProfile from '../../../src/models/InstituteTrainerProfile.model';
import InstituteTrainerAssignment from '../../../src/models/InstituteTrainerAssignment.model';
import Organization from '../../../src/models/Organization.model';
import { OrganizationStatus } from '../../../src/constants/organization';
import { OrganizationMemberStatus } from '../../../src/constants/organizationMember';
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
  ids,
  InstituteWorld,
  Json,
} from './fixtures';

const unknownId = () => new Types.ObjectId().toString();

describe('Trainer directory and profiles', () => {
  let world: InstituteWorld;
  beforeAll(async () => {
    world = await createInstituteWorld();
  });

  it('[TC-TRN-001] the trainer list contains only trainer memberships with their user name/email, supports search, status filter and pagination', async () => {
    const second = await addTrainer(world, 'zeta-trainer');
    const third = await addTrainer(world, 'retired-trainer');
    await OrganizationMember.updateOne({ _id: third.membership!._id }, { status: OrganizationMemberStatus.INACTIVE });
    const owner = as(world.owner.token);

    const all = await owner.get(`${world.base}/trainers?limit=100`);
    expect(all.status).toBe(200);
    expect(ids(all.body.data.trainers, 'membershipId')).toEqual([world.trainer, second, third].map((t) => t.membership!._id.toString()).sort());
    const row = all.body.data.trainers.find((t: Json) => t.membershipId === world.trainer.membership!._id.toString());
    expect(row).toMatchObject({ organizationId: world.orgId, status: 'active', user: { id: world.trainer.user._id.toString(), email: world.trainer.user.email }, profile: null });

    const search = await owner.get(`${world.base}/trainers?search=${encodeURIComponent('zeta-trainer')}`);
    expect(ids(search.body.data.trainers, 'membershipId')).toEqual([second.membership!._id.toString()]);
    const inactive = await owner.get(`${world.base}/trainers?status=inactive`);
    expect(ids(inactive.body.data.trainers, 'membershipId')).toEqual([third.membership!._id.toString()]);
    const page = await owner.get(`${world.base}/trainers?limit=2&page=2`);
    expect(page.body.data.pagination).toEqual({ page: 2, limit: 2, total: 3, pages: 2 });
    expect(page.body.data.trainers).toHaveLength(1);
    // A search that matches a user who is not a trainer here returns nothing.
    expect((await owner.get(`${world.base}/trainers?search=${encodeURIComponent(world.recruiter.user.email)}`)).body.data.trainers).toEqual([]);
    expect((await owner.get(`${world.base}/trainers?status=pending`)).status).toBe(400);
  });

  it('[TC-TRN-002] trainer detail resolves trainer memberships only; other roles, unknown and foreign ids are 404', async () => {
    const owner = as(world.owner.token);
    const detail = await owner.get(`${world.base}/trainers/${world.trainer.membership!._id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.trainer).toMatchObject({ membershipId: world.trainer.membership!._id.toString(), user: { email: world.trainer.user.email } });
    expect((await owner.get(`${world.base}/trainers/${world.recruiter.membership!._id}`)).status).toBe(404);
    expect((await owner.get(`${world.base}/trainers/${unknownId()}`)).status).toBe(404);
    const other = await createInstituteWorld();
    expect((await as(other.owner.token).get(`${other.base}/trainers/${world.trainer.membership!._id}`)).status).toBe(404);
    expect((await as(other.owner.token).get(`${world.base}/trainers/${world.trainer.membership!._id}`)).status).toBe(403);
  });

  it('[TC-TRN-003] owner/admin maintain the trainer profile (created on first update, merged afterwards, normalized) and it reads back everywhere', async () => {
    const path = `${world.base}/trainers/${world.trainer.membership!._id}/profile`;
    const first = await as(world.owner.token).put(path, { employeeCode: ' emp-7 ', designation: 'Senior Trainer', specialization: [' Java ', 'DSA'] });
    expect(first.status).toBe(200);
    expect(first.body.data.trainer.profile).toMatchObject({ employeeCode: 'EMP-7', designation: 'Senior Trainer', specialization: ['Java', 'DSA'], status: 'active' });
    const second = await as(world.admin.token).put(path, { bio: 'Teaches placement prep' });
    expect(second.body.data.trainer.profile).toMatchObject({ employeeCode: 'EMP-7', bio: 'Teaches placement prep' });
    expect((await as(world.trainer.token).get(`${world.base}/trainers/${world.trainer.membership!._id}`)).body.data.trainer.profile).toMatchObject({ employeeCode: 'EMP-7', bio: 'Teaches placement prep' });
    const profiles = await InstituteTrainerProfile.find({ membershipId: world.trainer.membership!._id }).lean();
    expect(profiles).toHaveLength(1);
    expect(profiles[0].userId.toString()).toBe(world.trainer.user._id.toString());
  });

  it('[TC-TRN-004] trainer profile updates: duplicate employee codes conflict, invalid bodies are 400, and trainers/recruiters/members cannot edit profiles', async () => {
    const other = await addTrainer(world, 'code-clash');
    const path = `${world.base}/trainers/${other.membership!._id}/profile`;
    await as(world.owner.token).put(`${world.base}/trainers/${world.trainer.membership!._id}/profile`, { employeeCode: 'EMP-CLASH' });
    expect((await as(world.owner.token).put(path, { employeeCode: 'emp-clash' })).status).toBe(409);
    for (const body of [{}, { role: 'admin' }, { specialization: 'Java' }, { specialization: ['Java', '   '] }, { specialization: Array.from({ length: 31 }, (_, i) => `S${i}`) }, { bio: 'b'.repeat(1001) }]) {
      expect((await as(world.owner.token).put(path, body)).status).toBe(400);
    }
    for (const actor of [world.trainer, world.recruiter, world.member]) {
      expect((await as(actor.token).put(path, { designation: 'Self-promoted' })).status).toBe(403);
    }
    expect((await as(world.owner.token).put(`${world.base}/trainers/${world.recruiter.membership!._id}/profile`, { designation: 'X' })).status).toBe(404);
    expect(await InstituteTrainerProfile.countDocuments({ membershipId: other.membership!._id })).toBe(0);
    // members:view is needed to read the directory; plain members do not have it.
    expect((await as(world.member.token).get(`${world.base}/trainers`)).status).toBe(403);
    expect((await as(world.recruiter.token).get(`${world.base}/trainers`)).status).toBe(200);
  });
});

describe('Trainer assignments', () => {
  let world: InstituteWorld;
  let course: Json;
  let batch: Json;
  beforeAll(async () => {
    world = await createInstituteWorld();
    course = await createCourse(world, { name: 'Assignable course' });
    batch = await createBatch(world, course.id, { name: 'Assignable batch' });
  });

  it('[TC-TRN-005] the owner assigns a trainer to a batch and to a course; both read back and are stored once', async () => {
    const base = `${world.base}/trainers/${world.trainer.membership!._id}/assignments`;
    const toBatch = await as(world.owner.token).post(base, { batchId: batch.id });
    expect(toBatch.status).toBe(201);
    expect(toBatch.body.data.assignment).toMatchObject({ trainerMembershipId: world.trainer.membership!._id.toString(), batchId: batch.id });
    expect(toBatch.body.data.assignment.courseId).toBeUndefined();
    const toCourse = await as(world.admin.token).post(base, { courseId: course.id });
    expect(toCourse.status).toBe(201);
    const list = await as(world.trainer.token).get(base);
    expect(list.status).toBe(200);
    expect(ids(list.body.data.assignments, 'assignmentId')).toEqual([toBatch.body.data.assignment.assignmentId, toCourse.body.data.assignment.assignmentId].sort());
    expect(list.body.data.pagination.total).toBe(2);
    expect(await InstituteTrainerAssignment.countDocuments({ trainerMembershipId: world.trainer.membership!._id })).toBe(2);
  });

  it('[TC-TRN-006] duplicate and concurrent assignments of the same target conflict (409) and leave a single record', async () => {
    const trainer = await addTrainer(world, 'dup-trainer');
    const base = `${world.base}/trainers/${trainer.membership!._id}/assignments`;
    const racing = await Promise.all([1, 2, 3].map(() => as(world.owner.token).post(base, { batchId: batch.id })));
    expect(racing.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect((await as(world.owner.token).post(base, { batchId: batch.id })).status).toBe(409);
    expect(await InstituteTrainerAssignment.countDocuments({ trainerMembershipId: trainer.membership!._id, batchId: batch.id })).toBe(1);
  });

  it('[TC-TRN-007] assignment input rules: exactly one target, same-institute targets only, active trainer memberships only', async () => {
    const trainer = await addTrainer(world, 'rules-trainer');
    const base = `${world.base}/trainers/${trainer.membership!._id}/assignments`;
    const owner = as(world.owner.token);
    expect((await owner.post(base, {})).status).toBe(400);
    expect((await owner.post(base, { batchId: batch.id, courseId: course.id })).status).toBe(400);
    expect((await owner.post(base, { batchId: 'nope' })).status).toBe(400);
    expect((await owner.post(base, { batchId: unknownId() })).status).toBe(404);
    const other = await createInstituteWorld();
    const foreignBatch = await createBatch(other, (await createCourse(other)).id);
    expect((await owner.post(base, { batchId: foreignBatch.id })).status).toBe(404);
    expect((await owner.post(`${world.base}/trainers/${world.recruiter.membership!._id}/assignments`, { batchId: batch.id })).status).toBe(404);
    await OrganizationMember.updateOne({ _id: trainer.membership!._id }, { status: OrganizationMemberStatus.INACTIVE });
    const inactive = await owner.post(base, { batchId: batch.id });
    expect(inactive.status).toBe(400);
    expect(inactive.body.message).toMatch(/must be active/);
    expect(await InstituteTrainerAssignment.countDocuments({ trainerMembershipId: trainer.membership!._id })).toBe(0);
  });

  it('[TC-TRN-008] removing an assignment deletes it once (then 404), and only through the trainer it belongs to', async () => {
    const t1 = await addTrainer(world, 'remove-one');
    const t2 = await addTrainer(world, 'remove-two');
    const assignment = await assignTrainer(world, t1, { batchId: batch.id });
    const owner = as(world.owner.token);
    expect((await owner.del(`${world.base}/trainers/${t2.membership!._id}/assignments/${assignment.assignmentId}`)).status).toBe(404);
    expect((await owner.del(`${world.base}/trainers/${t1.membership!._id}/assignments/${assignment.assignmentId}`)).status).toBe(200);
    expect((await owner.del(`${world.base}/trainers/${t1.membership!._id}/assignments/${assignment.assignmentId}`)).status).toBe(404);
    expect(await InstituteTrainerAssignment.countDocuments({ _id: assignment.assignmentId })).toBe(0);
  });

  it('[TC-TRN-009] trainers and recruiters can view assignments but not change them; members cannot view; other institutes are isolated; an archived institute refuses changes', async () => {
    const trainer = await addTrainer(world, 'perm-trainer');
    const assignment = await assignTrainer(world, trainer, { courseId: course.id });
    const base = `${world.base}/trainers/${trainer.membership!._id}/assignments`;
    for (const actor of [world.trainer, world.recruiter]) {
      expect((await as(actor.token).get(base)).status).toBe(200);
      expect((await as(actor.token).post(base, { batchId: batch.id })).status).toBe(403);
      expect((await as(actor.token).del(`${base}/${assignment.assignmentId}`)).status).toBe(403);
    }
    expect((await as(world.member.token).get(base)).status).toBe(403);
    const other = await createInstituteWorld();
    expect((await as(other.owner.token).get(`${other.base}/trainers/${trainer.membership!._id}/assignments`)).status).toBe(404);
    expect((await as(other.owner.token).del(`${other.base}/trainers/${trainer.membership!._id}/assignments/${assignment.assignmentId}`)).status).toBe(404);
    expect(await InstituteTrainerAssignment.countDocuments({ _id: assignment.assignmentId })).toBe(1);

    const archived = await createInstituteWorld();
    const aCourse = await createCourse(archived);
    await Organization.updateOne({ _id: archived.organization._id }, { status: OrganizationStatus.ARCHIVED });
    const archivedBase = `${archived.base}/trainers/${archived.trainer.membership!._id}/assignments`;
    expect((await as(archived.owner.token).get(archivedBase)).status).toBe(200);
    expect((await as(archived.owner.token).post(archivedBase, { courseId: aCourse.id })).status).toBe(409);
  });
});

describe('Trainer-scoped views', () => {
  let world: InstituteWorld;
  let course: Json;
  let assignedBatch: Json;
  let otherBatch: Json;
  let assignedStudents: Json[];
  let otherStudent: Json;
  let assignmentId: string;
  beforeAll(async () => {
    world = await createInstituteWorld();
    course = await createCourse(world, { name: 'Scoped course' });
    assignedBatch = await createBatch(world, course.id, { name: 'Assigned batch' });
    otherBatch = await createBatch(world, course.id, { name: 'Other batch' });
    assignedStudents = [
      await createStudent(world, { firstName: 'Anika', batchId: assignedBatch.id }),
      await createStudent(world, { firstName: 'Bala', batchId: assignedBatch.id }),
    ];
    otherStudent = await createStudent(world, { firstName: 'Charu', batchId: otherBatch.id });
    const inactive = await createStudent(world, { firstName: 'Dropped', batchId: assignedBatch.id });
    await as(world.owner.token).del(`${world.base}/students/${inactive.id}`);

    const assignedTpl = await createTemplate(world, { batchId: assignedBatch.id }, { name: 'Assigned batch mock' });
    const otherTpl = await createTemplate(world, { batchId: otherBatch.id }, { name: 'Other batch mock' });
    await assignInterview(world, assignedTpl.templateId, [assignedStudents[0].id], { dueAt: '2020-01-01T00:00:00.000Z' });
    await assignInterview(world, assignedTpl.templateId, [assignedStudents[1].id]);
    await assignInterview(world, otherTpl.templateId, [otherStudent.id]);
    assignmentId = (await assignTrainer(world, world.trainer, { batchId: assignedBatch.id })).assignmentId;
  });

  it('[TC-TRN-010] the trainer dashboard covers only the active students of the assigned batch and counts their interview assignments (pending, overdue)', async () => {
    const res = await as(world.trainer.token).get(`${world.base}/trainer-dashboard`);
    expect(res.status).toBe(200);
    expect(res.body.data.summary).toEqual({
      assignedCourses: 0, assignedBatches: 1, totalStudents: 2, totalInterviewAssignments: 2,
      pending: 2, inProgress: 0, completed: 0, overdue: 1,
    });
    expect(res.body.data.recentActivity.map((r: Json) => r.student.id).sort()).toEqual(ids(assignedStudents));
    expect(res.body.data.recentActivity.every((r: Json) => r.templateName === 'Assigned batch mock')).toBe(true);
    expect(JSON.stringify(res.body)).not.toContain(otherStudent.id);
  });

  it('[TC-TRN-011] a course-level assignment widens the scope to every batch of that course', async () => {
    const courseTrainer = await addTrainer(world, 'course-trainer');
    await assignTrainer(world, courseTrainer, { courseId: course.id });
    const res = await as(courseTrainer.token).get(`${world.base}/trainer-dashboard`);
    expect(res.body.data.summary).toMatchObject({ assignedCourses: 1, assignedBatches: 0, totalStudents: 3, totalInterviewAssignments: 3 });
    expect((await as(courseTrainer.token).get(`${world.base}/trainer-batches/${otherBatch.id}/analytics`)).status).toBe(200);
  });

  it('[TC-TRN-012] batch analytics, skill gaps and readiness are available for the assigned batch and 404 for any other batch', async () => {
    const trainer = as(world.trainer.token);
    const analytics = await trainer.get(`${world.base}/trainer-batches/${assignedBatch.id}/analytics`);
    expect(analytics.status).toBe(200);
    expect(analytics.body.data.summary).toEqual({
      totalStudents: 2, studentsWithAssignments: 2, totalAssignments: 2, pending: 2, inProgress: 0,
      completed: 0, overdue: 1, completionRate: 0, averageScore: null,
    });
    expect(analytics.body.data.students.map((s: Json) => s.student.firstName)).toEqual(['Anika', 'Bala']);

    const gaps = await trainer.get(`${world.base}/trainer-batches/${assignedBatch.id}/skill-gaps`);
    expect(gaps.status).toBe(200);
    expect(gaps.body.data.summary).toEqual({ totalStudents: 2, studentsAssessed: 0, completedInterviews: 0, skillsObserved: 0 });
    const readiness = await trainer.get(`${world.base}/trainer-batches/${assignedBatch.id}/readiness`);
    expect(readiness.status).toBe(200);
    expect(readiness.body.data.summary).toMatchObject({ totalStudents: 2, insufficientData: 2, averageReadinessScore: null });

    for (const view of ['analytics', 'skill-gaps', 'readiness']) {
      expect((await trainer.get(`${world.base}/trainer-batches/${otherBatch.id}/${view}`)).status).toBe(404);
      expect((await trainer.get(`${world.base}/trainer-batches/${unknownId()}/${view}`)).status).toBe(404);
    }
  });

  it('[TC-TRN-013] trainer student reports are scoped: an in-scope student has an empty report list; out-of-scope and inactive students are 404; an unstarted assignment has no report (409)', async () => {
    const trainer = as(world.trainer.token);
    const inScope = await trainer.get(`${world.base}/trainer-students/${assignedStudents[0].id}/reports`);
    expect(inScope.status).toBe(200);
    expect(inScope.body.data).toEqual({ reports: [], pagination: { page: 1, limit: 20, total: 0, pages: 0 } });
    expect((await trainer.get(`${world.base}/trainer-students/${otherStudent.id}/reports`)).status).toBe(404);
    const listed = await as(world.owner.token).get(`${world.base}/interview-assignments?studentId=${assignedStudents[0].id}`);
    const pendingAssignment = listed.body.data.assignments[0].assignmentId;
    const detail = await trainer.get(`${world.base}/trainer-students/${assignedStudents[0].id}/reports/${pendingAssignment}`);
    expect(detail.status).toBe(409);
    expect(detail.body.message).toMatch(/not been started/);
    expect((await trainer.get(`${world.base}/trainer-students/${assignedStudents[0].id}/reports/${unknownId()}`)).status).toBe(404);
  });

  it('[TC-TRN-014] owners, admins and recruiters cannot impersonate a trainer on the trainer-only views (403); members lack the permission (403)', async () => {
    for (const actor of [world.owner, world.admin, world.recruiter]) {
      const c = as(actor.token);
      expect((await c.get(`${world.base}/trainer-dashboard`)).status).toBe(403);
      expect((await c.get(`${world.base}/trainer-batches/${assignedBatch.id}/analytics`)).status).toBe(403);
      expect((await c.get(`${world.base}/trainer-batches/${assignedBatch.id}/readiness`)).status).toBe(403);
      expect((await c.get(`${world.base}/trainer-students/${assignedStudents[0].id}/reports`)).status).toBe(403);
    }
    expect((await as(world.member.token).get(`${world.base}/trainer-batches/${assignedBatch.id}/analytics`)).status).toBe(403);
    expect((await as(world.outsider.token).get(`${world.base}/trainer-dashboard`)).status).toBe(403);
  });

  it('[TC-TRN-015] a trainer of another institute cannot see this institute\'s batch or students through its own institute URL', async () => {
    const other = await createInstituteWorld();
    const otherCourse = await createCourse(other);
    await assignTrainer(other, other.trainer, { courseId: otherCourse.id });
    const intruder = as(other.trainer.token);
    expect((await intruder.get(`${other.base}/trainer-batches/${assignedBatch.id}/analytics`)).status).toBe(404);
    expect((await intruder.get(`${other.base}/trainer-students/${assignedStudents[0].id}/reports`)).status).toBe(404);
    expect((await intruder.get(`${world.base}/trainer-dashboard`)).status).toBe(403);
  });

  it('[TC-TRN-016] after the assignment is removed the trainer loses the batch and its students immediately; a deactivated trainer loses all access', async () => {
    const removable = await addTrainer(world, 'temporary-trainer');
    const a = await assignTrainer(world, removable, { batchId: assignedBatch.id });
    const c = as(removable.token);
    expect((await c.get(`${world.base}/trainer-batches/${assignedBatch.id}/analytics`)).status).toBe(200);
    expect((await as(world.owner.token).del(`${world.base}/trainers/${removable.membership!._id}/assignments/${a.assignmentId}`)).status).toBe(200);
    expect((await c.get(`${world.base}/trainer-batches/${assignedBatch.id}/analytics`)).status).toBe(404);
    expect((await c.get(`${world.base}/trainer-students/${assignedStudents[0].id}/reports`)).status).toBe(404);
    expect((await c.get(`${world.base}/trainer-dashboard`)).body.data.summary).toMatchObject({ assignedBatches: 0, totalStudents: 0 });

    // The original trainer is still assigned; deactivating the membership cuts access entirely.
    expect(await InstituteTrainerAssignment.countDocuments({ _id: assignmentId })).toBe(1);
    await OrganizationMember.updateOne({ _id: world.trainer.membership!._id }, { status: OrganizationMemberStatus.INACTIVE });
    expect((await as(world.trainer.token).get(`${world.base}/trainer-dashboard`)).status).toBe(403);
    expect((await as(world.trainer.token).get(`${world.base}/trainer-batches/${assignedBatch.id}/analytics`)).status).toBe(403);
    await OrganizationMember.updateOne({ _id: world.trainer.membership!._id }, { status: OrganizationMemberStatus.ACTIVE });
    expect((await as(world.trainer.token).get(`${world.base}/trainer-dashboard`)).status).toBe(200);
  });

  it('[TC-TRN-017] a trainer with no assignments gets an empty dashboard, never another trainer\'s data', async () => {
    const idle = await addTrainer(world, 'idle-trainer');
    const res = await as(idle.token).get(`${world.base}/trainer-dashboard`);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      summary: { assignedCourses: 0, assignedBatches: 0, totalStudents: 0, totalInterviewAssignments: 0, pending: 0, inProgress: 0, completed: 0, overdue: 0 },
      recentActivity: [],
    });
  });
});
