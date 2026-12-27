/**
 * Institute student roster over real HTTP (QA Phase 2, group I — module M07):
 * create with account linking, read-back, search/filter/pagination, transfers
 * between batches, bulk create and bulk assign, deactivate/reactivate,
 * link/unlink of user accounts, duplicates and concurrency, people import
 * (CSV), per-role permissions and cross-tenant isolation.
 *
 * Emails are captured (never sent). The global limiter is the shared pass-through
 * (several hundred requests from one test IP); limits are covered in rateLimits.api.test.ts.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { User } from '../../../src/models/user.model';
import Organization from '../../../src/models/Organization.model';
import InstituteStudent from '../../../src/models/InstituteStudent.model';
import OrganizationInvitation from '../../../src/models/OrganizationInvitation.model';
import { OrganizationProvisioningAudit } from '../../../src/models/OrganizationProvisioningAudit.model';
import { OrganizationStatus } from '../../../src/constants/organization';
import { OrganizationInvitationStatus } from '../../../src/constants/organizationInvitation';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { api } from '../helpers/app';
import { addMember, authHeader, createUser, testEmail } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import { as, createBatch, createBranch, createCourse, createInstituteWorld, createStudent, ids, InstituteWorld, Json, markAccountProvisionedBy } from './fixtures';

const unknownId = () => new Types.ObjectId().toString();

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

describe('Student roster: create, read, update', () => {
  let world: InstituteWorld;
  let branchA: Json;
  let branchB: Json;
  let courseA: Json;
  let batchA1: Json;
  let batchA2: Json;
  let batchB: Json;
  beforeAll(async () => {
    world = await createInstituteWorld();
    branchA = await createBranch(world, { name: 'Branch A' });
    branchB = await createBranch(world, { name: 'Branch B' });
    courseA = await createCourse(world, { name: 'Course A', branchId: branchA.id });
    const courseB = await createCourse(world, { name: 'Course B', branchId: branchB.id });
    batchA1 = await createBatch(world, courseA.id, { name: 'A1', branchId: branchA.id });
    batchA2 = await createBatch(world, courseA.id, { name: 'A2', branchId: branchA.id });
    batchB = await createBatch(world, courseB.id, { name: 'B1', branchId: branchB.id });
  });

  it('[TC-STU-001] a roster-only student (no email) is created unlinked, audited, and reads back identically', async () => {
    const res = await as(world.owner.token).post(`${world.base}/students`, {
      firstName: '  Riya ',
      lastName: 'Sharma',
      phone: '+91 90000 00000',
      enrollmentNumber: ' ENR-001 ',
      graduationYear: 2027,
    });
    expect(res.status).toBe(201);
    expect(res.body.data.accountLinkStatus).toBe('not_linked');
    const student = res.body.data.student;
    expect(student).toMatchObject({ organizationId: world.orgId, firstName: 'Riya', enrollmentNumber: 'ENR-001', graduationYear: 2027, status: 'active', accountLinked: false });
    expect(student.userId).toBeUndefined();
    // QA-BL-434 (QA-6C): student records are for owner, admin and trainers — read back as the trainer; a member is 403.
    expect((await as(world.trainer.token).get(`${world.base}/students/${student.id}`)).body.data.student).toEqual(student);
    expect((await as(world.member.token).get(`${world.base}/students/${student.id}`)).status).toBe(403);
    expect(await OrganizationProvisioningAudit.countDocuments({ action: 'student_added', organizationId: world.organization._id, 'metadata.studentId': student.id })).toBe(1);
    expect(mail.messages).toHaveLength(0);
  });

  it('[TC-STU-002] a student with the email of a new person gets an account awaiting activation, is linked to it, and only that address receives the set-up email', async () => {
    const email = testEmail('new-student');
    const res = await as(world.admin.token).post(`${world.base}/students`, { firstName: 'Kabir', lastName: 'Rao', email: email.toUpperCase() });
    expect(res.status).toBe(201);
    expect(res.body.data.accountLinkStatus).toBe('linked_new_user');
    const user = await User.findOne({ email }).lean();
    expect(user).toMatchObject({ name: 'Kabir Rao', isVerified: false, pendingPasswordActivation: true });
    expect(res.body.data.student).toMatchObject({ email, userId: user!._id.toString(), accountLinked: true });
    expect(mail.messages.map((m) => m.to)).toEqual([email]);
    expect(mail.messages[0].subject).toMatch(/set up/i);
    expect(JSON.stringify(res.body)).not.toMatch(/token|password/i);
  });

  it('[TC-STU-003] a student with the email of a person\'s own existing account is created unlinked (QA-BL-009: consent required) and no set-up email is sent', async () => {
    const existing = await createUser({ label: 'existing-student' });
    const res = await as(world.owner.token).post(`${world.base}/students`, { firstName: 'Meera', email: existing.email });
    expect(res.status).toBe(201);
    // QA-5C (approved QA-BL-009): was 'linked_existing_user' with the account linked.
    expect(res.body.data.accountLinkStatus).toBe('consent_required');
    expect(res.body.data.student.accountLinked).toBe(false);
    expect(mail.messages).toHaveLength(0);
    expect(await User.countDocuments({ email: existing.email })).toBe(1);
  });

  it('[TC-STU-004] enrolling into a batch derives course and branch from the batch; conflicting or foreign references are rejected and nothing is written', async () => {
    const student = await createStudent(world, { firstName: 'Derived', batchId: batchA1.id });
    expect(student).toMatchObject({ batchId: batchA1.id, courseId: courseA.id, branchId: branchA.id });

    const owner = as(world.owner.token);
    const before = await InstituteStudent.countDocuments({ organizationId: world.organization._id });
    const wrongCourse = await owner.post(`${world.base}/students`, { firstName: 'X', batchId: batchB.id, courseId: courseA.id });
    expect(wrongCourse.status).toBe(400);
    expect(wrongCourse.body.message).toMatch(/courseId does not match/);
    const wrongBranch = await owner.post(`${world.base}/students`, { firstName: 'X', batchId: batchA1.id, branchId: branchB.id });
    expect(wrongBranch.status).toBe(400);
    expect(wrongBranch.body.message).toMatch(/branchId does not match/);

    const other = await createInstituteWorld();
    const foreignCourse = await createCourse(other);
    const foreignBatch = await createBatch(other, foreignCourse.id);
    expect((await owner.post(`${world.base}/students`, { firstName: 'X', batchId: foreignBatch.id })).status).toBe(404);
    expect((await owner.post(`${world.base}/students`, { firstName: 'X', courseId: foreignCourse.id })).status).toBe(404);
    expect((await owner.post(`${world.base}/students`, { firstName: 'X', batchId: unknownId() })).status).toBe(404);
    expect(await InstituteStudent.countDocuments({ organizationId: world.organization._id })).toBe(before);
  });

  it('[TC-STU-005] a student is transferred between batches (course/branch follow the batch), and clearing the batch keeps the course', async () => {
    const student = await createStudent(world, { firstName: 'Mover', batchId: batchA1.id });
    const owner = as(world.owner.token);
    const sameCourse = await owner.put(`${world.base}/students/${student.id}`, { batchId: batchA2.id });
    expect(sameCourse.status).toBe(200);
    expect(sameCourse.body.data.student).toMatchObject({ batchId: batchA2.id, courseId: courseA.id, branchId: branchA.id });

    // Moving to a batch of another branch requires the stale course/branch to follow (they are re-derived from the new batch).
    const otherBranch = await owner.put(`${world.base}/students/${student.id}`, { batchId: batchB.id });
    expect(otherBranch.status).toBe(400);
    const moved = await owner.put(`${world.base}/students/${student.id}`, { batchId: batchB.id, courseId: null, branchId: null });
    expect(moved.status).toBe(200);
    expect(moved.body.data.student).toMatchObject({ batchId: batchB.id, courseId: batchB.courseId, branchId: branchB.id });

    const cleared = await owner.put(`${world.base}/students/${student.id}`, { batchId: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.student.batchId).toBeUndefined();
    expect(cleared.body.data.student.courseId).toBe(batchB.courseId);
    const stored = await InstituteStudent.findById(student.id).lean();
    expect(stored!.batchId).toBeUndefined();
    expect(stored!.courseId!.toString()).toBe(batchB.courseId);
  });

  it('[TC-STU-006] invalid student input is a 400 with the field, unknown ids are 404, and nothing changes', async () => {
    const owner = as(world.owner.token);
    const cases: Array<[Json, string]> = [
      [{}, 'firstName'],
      [{ firstName: '   ' }, 'firstName'],
      [{ firstName: 'X', status: 'inactive' }, 'status'],
      [{ firstName: 'X', organizationId: unknownId() }, 'organizationId'],
      [{ firstName: 'X', graduationYear: 1800 }, 'graduationYear'],
      [{ firstName: 'X', email: 'not-mail' }, 'email'],
      [{ firstName: 'X', batchId: 'abc' }, 'batchId'],
      [{ firstName: 'X', enrollmentNumber: 'E'.repeat(101) }, 'enrollmentNumber'],
    ];
    const before = await InstituteStudent.countDocuments({ organizationId: world.organization._id });
    for (const [body, field] of cases) {
      const res = await owner.post(`${world.base}/students`, body);
      expect(res.status).toBe(400);
      expect(res.body.errors.map((e: Json) => e.field)).toContain(field);
    }
    expect(await InstituteStudent.countDocuments({ organizationId: world.organization._id })).toBe(before);
    const student = await createStudent(world, { firstName: 'Stable' });
    expect((await owner.put(`${world.base}/students/${student.id}`, {})).status).toBe(400);
    expect((await owner.put(`${world.base}/students/${student.id}`, { nickname: 'x' })).status).toBe(400);
    expect((await owner.put(`${world.base}/students/${student.id}`, { firstName: '' })).status).toBe(400);
    expect((await owner.get(`${world.base}/students/bad-id`)).status).toBe(400);
    expect((await owner.get(`${world.base}/students/${unknownId()}`)).status).toBe(404);
    expect((await owner.put(`${world.base}/students/${unknownId()}`, { firstName: 'X' })).status).toBe(404);
    expect((await owner.del(`${world.base}/students/${unknownId()}`)).status).toBe(404);
    expect((await InstituteStudent.findById(student.id).lean())!.firstName).toBe('Stable');
  });
});

describe('Student roster: search, filters, pagination', () => {
  it('[TC-STU-007] search matches name, email and enrollment number case-insensitively, treats regex characters literally, and combines with filters and paging', async () => {
    const world = await createInstituteWorld();
    const course = await createCourse(world);
    const batch = await createBatch(world, course.id);
    const a = await createStudent(world, { firstName: 'Aarav', lastName: 'Patel', enrollmentNumber: 'CS-2026-001', batchId: batch.id });
    const b = await createStudent(world, { firstName: 'Diya', lastName: 'Iyer', email: testEmail('diya'), enrollmentNumber: 'CS-2026-002' });
    const c = await createStudent(world, { firstName: 'Ishaan', lastName: 'Gupta (Jr.)', enrollmentNumber: 'ME-2026-001', batchId: batch.id });
    await as(world.owner.token).del(`${world.base}/students/${c.id}`);
    const owner = as(world.owner.token);

    expect(ids((await owner.get(`${world.base}/students?search=aarav`)).body.data.students)).toEqual([a.id]);
    expect(ids((await owner.get(`${world.base}/students?search=CS-2026`)).body.data.students)).toEqual([a.id, b.id].sort());
    expect(ids((await owner.get(`${world.base}/students?search=${encodeURIComponent('diya-')}`)).body.data.students)).toEqual([b.id]);
    expect(ids((await owner.get(`${world.base}/students?search=${encodeURIComponent('(Jr.)')}`)).body.data.students)).toEqual([c.id]);
    expect((await owner.get(`${world.base}/students?search=${encodeURIComponent('.*')}`)).body.data.students).toEqual([]);
    expect(ids((await owner.get(`${world.base}/students?batchId=${batch.id}`)).body.data.students)).toEqual([a.id, c.id].sort());
    expect(ids((await owner.get(`${world.base}/students?batchId=${batch.id}&status=active`)).body.data.students)).toEqual([a.id]);
    expect(ids((await owner.get(`${world.base}/students?courseId=${course.id}&status=inactive`)).body.data.students)).toEqual([c.id]);

    const p1 = await owner.get(`${world.base}/students?limit=2&page=1`);
    expect(p1.body.data.pagination).toEqual({ page: 1, limit: 2, total: 3, pages: 2 });
    expect(p1.body.data.students.map((s: Json) => s.firstName)).toEqual(['Ishaan', 'Diya']);
    const p2 = await owner.get(`${world.base}/students?limit=2&page=2`);
    expect(p2.body.data.students.map((s: Json) => s.firstName)).toEqual(['Aarav']);
    for (const q of ['limit=500', 'page=-1', 'status=gone', `search=${'x'.repeat(151)}`, 'branchId=1']) {
      expect({ q, status: (await owner.get(`${world.base}/students?${q}`)).status }).toEqual({ q, status: 400 });
    }
  });
});

describe('Student lifecycle, duplicates and concurrency', () => {
  let world: InstituteWorld;
  beforeAll(async () => {
    world = await createInstituteWorld();
  });

  it('[TC-STU-008] enrollment numbers are unique per institute on create and update (409), including concurrent creates; another institute may reuse them', async () => {
    await createStudent(world, { firstName: 'First', enrollmentNumber: 'DUP-1' });
    expect((await as(world.owner.token).post(`${world.base}/students`, { firstName: 'Second', enrollmentNumber: ' DUP-1 ' })).status).toBe(409);
    const other = await createStudent(world, { firstName: 'Other', enrollmentNumber: 'DUP-2' });
    expect((await as(world.owner.token).put(`${world.base}/students/${other.id}`, { enrollmentNumber: 'DUP-1' })).status).toBe(409);
    expect((await InstituteStudent.findById(other.id).lean())!.enrollmentNumber).toBe('DUP-2');

    const racing = await Promise.all([1, 2, 3].map((n) => as(world.owner.token).post(`${world.base}/students`, { firstName: `Race ${n}`, enrollmentNumber: 'RACE-ENR' })));
    expect(racing.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await InstituteStudent.countDocuments({ organizationId: world.organization._id, enrollmentNumber: 'RACE-ENR' })).toBe(1);

    const second = await createInstituteWorld();
    expect((await as(second.owner.token).post(`${second.base}/students`, { firstName: 'Reuse', enrollmentNumber: 'DUP-1' })).status).toBe(201);
  });

  it('[TC-STU-009] two concurrent enrolments with the same new email create exactly one user account, one linked student and one set-up email', async () => {
    const email = testEmail('race-student');
    const results = await Promise.all([1, 2].map((n) => as(world.owner.token).post(`${world.base}/students`, { firstName: `Twin ${n}`, email })));
    expect(results.map((r) => r.status)).toEqual([201, 201]);
    expect(results.map((r) => r.body.data.accountLinkStatus).sort()).toEqual(['link_failed', 'linked_new_user']);
    expect(await User.countDocuments({ email })).toBe(1);
    const user = await User.findOne({ email }).lean();
    const rows = await InstituteStudent.find({ organizationId: world.organization._id, email }).lean();
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.userId?.toString() === user!._id.toString())).toHaveLength(1);
    expect(mail.to(email)).toHaveLength(1);
  });

  it('[TC-STU-010] DELETE deactivates a student (idempotent, audited once); reactivate restores it (idempotent, audited once)', async () => {
    const linkedUser = await markAccountProvisionedBy(world, await createUser({ label: 'lifecycle' })); // QA-BL-009
    const student = await createStudent(world, { firstName: 'Cycle', email: linkedUser.email });
    const owner = as(world.owner.token);
    expect((await owner.del(`${world.base}/students/${student.id}`)).status).toBe(200);
    expect((await owner.del(`${world.base}/students/${student.id}`)).status).toBe(200);
    expect((await InstituteStudent.findById(student.id).lean())!.status).toBe('inactive');
    expect(await OrganizationProvisioningAudit.countDocuments({ action: 'people_relationship_disabled', 'metadata.studentId': student.id, targetUserId: linkedUser._id })).toBe(1);

    const back = await owner.post(`${world.base}/students/${student.id}/reactivate`);
    expect(back.status).toBe(200);
    expect(back.body.data.student).toMatchObject({ status: 'active', userId: linkedUser._id.toString() });
    expect((await owner.post(`${world.base}/students/${student.id}/reactivate`)).status).toBe(200);
    expect(await OrganizationProvisioningAudit.countDocuments({ action: 'people_relationship_reactivated', 'metadata.studentId': student.id })).toBe(1);
    expect((await owner.post(`${world.base}/students/${unknownId()}/reactivate`)).status).toBe(404);
  });

  it('[TC-STU-011] link-user: email match, explicit userId, idempotent re-link, and every conflicting link is refused without changing the student', async () => {
    const owner = as(world.owner.token);
    // QA-BL-009 (QA-5C): accounts this institute created; a person's own account is refused (TC-QA5C-MEM-021).
    const u1 = await markAccountProvisionedBy(world, await createUser({ label: 'link-one' }));
    const u2 = await markAccountProvisionedBy(world, await createUser({ label: 'link-two' }));

    // A roster-only student whose email is later set to that of an existing account is linked by email match.
    const s1 = await createStudent(world, { firstName: 'Linkable' });
    expect(s1.accountLinked).toBe(false);
    const late = await markAccountProvisionedBy(world, await createUser({ label: 'late' }));
    expect((await owner.put(`${world.base}/students/${s1.id}`, { email: late.email })).body.data.student.accountLinked).toBe(false);
    const byEmail = await owner.post(`${world.base}/students/${s1.id}/link-user`);
    expect(byEmail.status).toBe(200);
    expect(byEmail.body.data.student.userId).toBe(late._id.toString());
    expect((await owner.post(`${world.base}/students/${s1.id}/link-user`, { userId: late._id.toString() })).status).toBe(200);

    // Explicit userId whose email differs from the student's email is refused.
    const mismatch = await owner.post(`${world.base}/students/${s1.id}/link-user`, { userId: u1._id.toString() });
    expect(mismatch.status).toBe(409);
    // A student without email can be linked by explicit userId.
    const noEmail = await createStudent(world, { firstName: 'NoEmail' });
    expect((await owner.post(`${world.base}/students/${noEmail.id}/link-user`)).status).toBe(400);
    expect((await owner.post(`${world.base}/students/${noEmail.id}/link-user`, { userId: u1._id.toString() })).body.data.student.userId).toBe(u1._id.toString());
    // Already linked to someone else.
    expect((await owner.post(`${world.base}/students/${noEmail.id}/link-user`, { userId: u2._id.toString() })).status).toBe(409);
    // The same account cannot back two students of one institute.
    const another = await createStudent(world, { firstName: 'Another' });
    expect((await owner.post(`${world.base}/students/${another.id}/link-user`, { userId: u1._id.toString() })).status).toBe(409);
    // Inactive accounts and unknown users are not linkable.
    const inactive = await markAccountProvisionedBy(world, await createUser({ label: 'inactive-user', isActive: false }));
    expect((await owner.post(`${world.base}/students/${another.id}/link-user`, { userId: inactive._id.toString() })).status).toBe(404);
    expect((await owner.post(`${world.base}/students/${another.id}/link-user`, { userId: unknownId() })).status).toBe(404);
    expect((await owner.post(`${world.base}/students/${another.id}/link-user`, { userId: 'bad' })).status).toBe(400);
    expect((await InstituteStudent.findById(another.id).lean())!.userId).toBeUndefined();

    // Unlink is idempotent, and afterwards the account can be linked elsewhere.
    expect((await owner.del(`${world.base}/students/${noEmail.id}/link-user`)).body.data.student.accountLinked).toBe(false);
    expect((await owner.del(`${world.base}/students/${noEmail.id}/link-user`)).status).toBe(200);
    expect((await owner.post(`${world.base}/students/${another.id}/link-user`, { userId: u1._id.toString() })).status).toBe(200);

    // The same account may be a student of a different institute (once that institute may link it).
    const second = await createInstituteWorld();
    await markAccountProvisionedBy(second, u1);
    const there = await createStudent(second, { firstName: 'Elsewhere' });
    expect((await as(second.owner.token).post(`${second.base}/students/${there.id}/link-user`, { userId: u1._id.toString() })).status).toBe(200);
  });
});

describe('Bulk create and bulk assign', () => {
  let world: InstituteWorld;
  let course: Json;
  let batch1: Json;
  let batch2: Json;
  beforeAll(async () => {
    world = await createInstituteWorld();
    course = await createCourse(world, { name: 'Bulk course' });
    batch1 = await createBatch(world, course.id, { name: 'Bulk 1' });
    batch2 = await createBatch(world, course.id, { name: 'Bulk 2' });
  });

  it('[TC-STU-012] bulk create reports a per-row outcome: valid rows are created, in-request and existing duplicates and bad references fail, and nothing else is written', async () => {
    await createStudent(world, { firstName: 'Existing', enrollmentNumber: 'BULK-EXISTING' });
    const other = await createInstituteWorld();
    const foreignBatch = await createBatch(other, (await createCourse(other)).id);
    const res = await as(world.owner.token).post(`${world.base}/students/bulk`, {
      students: [
        { firstName: 'Row0', enrollmentNumber: 'BULK-1', batchId: batch1.id },
        { firstName: 'Row1', enrollmentNumber: 'BULK-1' },
        { firstName: 'Row2', enrollmentNumber: 'BULK-EXISTING' },
        { firstName: 'Row3', batchId: foreignBatch.id },
        { firstName: 'Row4' },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ total: 5, created: 2, failed: 3 });
    expect(res.body.data.results.map((r: Json) => [r.index, r.status])).toEqual([[0, 'created'], [1, 'failed'], [2, 'failed'], [3, 'failed'], [4, 'created']]);
    expect(res.body.data.results[1].error).toMatch(/Duplicate enrollmentNumber/);
    expect(res.body.data.results[2].error).toMatch(/already exists/);
    expect(res.body.data.results[3].error).toBe('Batch not found');
    const createdRows = await InstituteStudent.find({ organizationId: world.organization._id, firstName: { $in: ['Row0', 'Row1', 'Row2', 'Row3', 'Row4'] } }).lean();
    expect(createdRows.map((r) => r.firstName).sort()).toEqual(['Row0', 'Row4']);
    expect(createdRows.find((r) => r.firstName === 'Row0')!.courseId!.toString()).toBe(course.id);
    expect(await InstituteStudent.countDocuments({ organizationId: other.organization._id })).toBe(0);
  });

  it('[TC-STU-013] bulk create validates the envelope and every row before writing anything', async () => {
    const before = await InstituteStudent.countDocuments({ organizationId: world.organization._id });
    const owner = as(world.owner.token);
    expect((await owner.post(`${world.base}/students/bulk`, {})).status).toBe(400);
    expect((await owner.post(`${world.base}/students/bulk`, { students: [] })).status).toBe(400);
    expect((await owner.post(`${world.base}/students/bulk`, { students: Array.from({ length: 201 }, (_, i) => ({ firstName: `S${i}` })) })).status).toBe(400);
    expect((await owner.post(`${world.base}/students/bulk`, { students: [{ firstName: 'Ok' }, { lastName: 'NoFirst' }] })).status).toBe(400);
    expect((await owner.post(`${world.base}/students/bulk`, { students: [{ firstName: 'Ok', userId: unknownId() }] })).status).toBe(400);
    expect((await owner.post(`${world.base}/students/bulk`, { students: [{ firstName: 'Ok', status: 'inactive' }] })).status).toBe(400);
    expect(await InstituteStudent.countDocuments({ organizationId: world.organization._id })).toBe(before);
  });

  it('[TC-STU-014] bulk assign moves many students into one batch, de-duplicates ids, reports foreign/unknown students per row, and leaves them untouched', async () => {
    const s1 = await createStudent(world, { firstName: 'Assign1', batchId: batch1.id });
    const s2 = await createStudent(world, { firstName: 'Assign2' });
    const s3 = await createStudent(world, { firstName: 'Assign3', batchId: batch2.id });
    const other = await createInstituteWorld();
    const foreign = await createStudent(other, { firstName: 'Foreign' });
    const res = await as(world.admin.token).post(`${world.base}/students/assign`, {
      studentIds: [s1.id, s2.id, s1.id, s3.id, foreign.id, unknownId()],
      batchId: batch2.id,
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ total: 5, assigned: 3, failed: 2 });
    expect(res.body.data.results.filter((r: Json) => r.status === 'failed').map((r: Json) => r.error)).toEqual(['Student not found', 'Student not found']);
    const rows = await InstituteStudent.find({ _id: { $in: [s1.id, s2.id, s3.id] } }).lean();
    expect(rows.every((r) => r.batchId!.toString() === batch2.id && r.courseId!.toString() === course.id)).toBe(true);
    expect((await InstituteStudent.findById(foreign.id).lean())!.batchId).toBeUndefined();

    const owner = as(world.owner.token);
    expect((await owner.post(`${world.base}/students/assign`, { studentIds: [s1.id] })).status).toBe(400);
    expect((await owner.post(`${world.base}/students/assign`, { studentIds: [] , batchId: batch1.id })).status).toBe(400);
    expect((await owner.post(`${world.base}/students/assign`, { studentIds: ['bad'], batchId: batch1.id })).status).toBe(400);
    expect((await owner.post(`${world.base}/students/assign`, { studentIds: [s1.id], batchId: batch1.id, extra: 1 })).status).toBe(400);
    const foreignTarget = await createBatch(other, (await createCourse(other)).id);
    const refused = await owner.post(`${world.base}/students/assign`, { studentIds: [s1.id], batchId: foreignTarget.id });
    expect(refused.body.data).toMatchObject({ assigned: 0, failed: 1 });
    expect((await InstituteStudent.findById(s1.id).lean())!.batchId!.toString()).toBe(batch2.id);
  });
});

describe('Student permissions and tenant isolation', () => {
  it('[TC-STU-015] trainers and recruiters can read the roster, members cannot (QA-BL-434); none of them can change it; outsiders and non-member Super Admins cannot read it', async () => {
    const world = await createInstituteWorld();
    const course = await createCourse(world);
    const batch = await createBatch(world, course.id);
    const student = await createStudent(world, { firstName: 'Guarded', batchId: batch.id });
    const someone = await createUser({ label: 'someone' });
    for (const actor of [world.trainer, world.recruiter, world.member]) {
      const c = as(actor.token);
      // QA-BL-434 (QA-6C): a plain member no longer reads student records (403); trainer/recruiter unchanged (200).
      const readStatus = actor === world.member ? 403 : 200;
      expect((await c.get(`${world.base}/students`)).status).toBe(readStatus);
      expect((await c.get(`${world.base}/students/${student.id}`)).status).toBe(readStatus);
      const writes = [
        await c.post(`${world.base}/students`, { firstName: 'Nope' }),
        await c.put(`${world.base}/students/${student.id}`, { firstName: 'Nope' }),
        await c.del(`${world.base}/students/${student.id}`),
        await c.post(`${world.base}/students/${student.id}/reactivate`),
        await c.post(`${world.base}/students/bulk`, { students: [{ firstName: 'Nope' }] }),
        await c.post(`${world.base}/students/assign`, { studentIds: [student.id], batchId: null }),
        await c.post(`${world.base}/students/${student.id}/link-user`, { userId: someone._id.toString() }),
        await c.del(`${world.base}/students/${student.id}/link-user`),
      ];
      expect(writes.map((r) => r.status)).toEqual([403, 403, 403, 403, 403, 403, 403, 403]);
    }
    for (const actor of [world.outsider, world.superAdmin]) {
      expect((await as(actor.token).get(`${world.base}/students`)).status).toBe(403);
      expect((await as(actor.token).get(`${world.base}/students/${student.id}`)).status).toBe(403);
    }
    expect((await api().get(`${world.base}/students`)).status).toBe(401);
    expect(await InstituteStudent.findById(student.id).lean()).toMatchObject({ firstName: 'Guarded', status: 'active', batchId: new Types.ObjectId(batch.id) });
    expect(await InstituteStudent.countDocuments({ firstName: 'Nope' })).toBe(0);
  });

  it('[TC-STU-016] institute B cannot read, change, link or reassign institute A\'s students by id', async () => {
    const a = await createInstituteWorld();
    const b = await createInstituteWorld();
    const victimUser = await markAccountProvisionedBy(a, await createUser({ label: 'victim' })); // QA-BL-009
    const victim = await createStudent(a, { firstName: 'Victim', email: victimUser.email });
    const bBatch = await createBatch(b, (await createCourse(b)).id);
    const intruder = as(b.owner.token);
    expect((await intruder.get(`${b.base}/students/${victim.id}`)).status).toBe(404);
    expect((await intruder.put(`${b.base}/students/${victim.id}`, { firstName: 'Hijacked' })).status).toBe(404);
    expect((await intruder.del(`${b.base}/students/${victim.id}`)).status).toBe(404);
    expect((await intruder.del(`${b.base}/students/${victim.id}/link-user`)).status).toBe(404);
    expect((await intruder.post(`${b.base}/students/${victim.id}/reactivate`)).status).toBe(404);
    const reassigned = await intruder.post(`${b.base}/students/assign`, { studentIds: [victim.id], batchId: bBatch.id });
    expect(reassigned.body.data).toMatchObject({ assigned: 0, failed: 1 });
    expect((await intruder.get(`${a.base}/students/${victim.id}`)).status).toBe(403);
    const listB = await intruder.get(`${b.base}/students?search=Victim`);
    expect(listB.body.data.students).toEqual([]);
    expect(await InstituteStudent.findById(victim.id).lean()).toMatchObject({ firstName: 'Victim', status: 'active', userId: victimUser._id });
  });

  it('[TC-STU-017] roster writes are refused with 409 on an archived or suspended institute while reads keep working', async () => {
    for (const status of [OrganizationStatus.ARCHIVED, OrganizationStatus.SUSPENDED]) {
      const world = await createInstituteWorld();
      const student = await createStudent(world, { firstName: 'Frozen' });
      await Organization.updateOne({ _id: world.organization._id }, { status });
      const owner = as(world.owner.token);
      expect((await owner.get(`${world.base}/students/${student.id}`)).status).toBe(200);
      const writes = [
        await owner.post(`${world.base}/students`, { firstName: 'New' }),
        await owner.put(`${world.base}/students/${student.id}`, { firstName: 'Changed' }),
        await owner.del(`${world.base}/students/${student.id}`),
        await owner.post(`${world.base}/students/bulk`, { students: [{ firstName: 'New' }] }),
      ];
      expect({ status, codes: writes.map((r) => r.status) }).toEqual({ status, codes: [409, 409, 409, 409] });
      expect((await InstituteStudent.findById(student.id).lean())!).toMatchObject({ firstName: 'Frozen', status: 'active' });
    }
  });
});

describe('People import (CSV)', () => {
  const csv = (rows: string[][]) => Buffer.from(['name,email,userType', ...rows.map((r) => r.join(','))].join('\n'));

  it('[TC-STU-018] the import template is a CSV with the expected header for members:view holders, and refused to outsiders', async () => {
    const world = await createInstituteWorld();
    const res = await api().get(`${world.base}/people/import/template`).set(authHeader(world.trainer.token));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.text.split('\n')[0]).toBe('name,email,userType');
    expect((await api().get(`${world.base}/people/import/template`).set(authHeader(world.member.token))).status).toBe(403);
    expect((await api().get(`${world.base}/people/import/template`).set(authHeader(world.outsider.token))).status).toBe(403);
  });

  it('[TC-STU-019] preview classifies every row without writing; commit creates students and trainer invitations, and a repeated commit is idempotent', async () => {
    const world = await createInstituteWorld();
    const existing = await createUser({ label: 'import-existing' });
    const staff = await createUser({ label: 'import-staff' });
    await addMember(world.organization, staff, OrganizationMemberRole.RECRUITER);
    const newStudent = testEmail('import-new');
    const newTrainer = testEmail('import-trainer');
    const file = csv([
      ['New Student', newStudent, 'STUDENT'],
      ['Existing Person', existing.email, 'student'],
      ['New Trainer', newTrainer, 'TRAINER'],
      ['Duplicate', newStudent, 'STUDENT'],
      ['Bad Email', 'not-an-email', 'STUDENT'],
      ['Bad Role', testEmail('import-role'), 'OWNER'],
      ['Staff Person', staff.email, 'STUDENT'],
    ]);
    const owner = world.owner.token;

    const preview = await api().post(`${world.base}/people/import/preview`).set(authHeader(owner)).attach('file', file, 'people.csv');
    expect(preview.status).toBe(200);
    expect(preview.body.data).toMatchObject({ totalRows: 7, validRows: 3, invalidRows: 2, newUsers: 2, existingUsers: 1, duplicateRows: 1 });
    expect(preview.body.data.rows.map((r: Json) => r.status)).toEqual(['valid_new_user', 'valid_existing_user', 'valid_new_user', 'duplicate_in_file', 'invalid', 'invalid', 'conflict']);
    expect(await InstituteStudent.countDocuments({ organizationId: world.organization._id })).toBe(0);
    expect(await User.countDocuments({ email: newStudent })).toBe(0);
    expect(mail.messages).toHaveLength(0);

    const commit = await api().post(`${world.base}/people/import/commit`).set(authHeader(owner)).attach('file', file, 'people.csv');
    expect(commit.status).toBe(200);
    // QA-5C (approved QA-BL-009): the existing person's row is created but not linked (was linkedExisting: 1).
    expect(commit.body.data).toMatchObject({ total: 7, created: 2, linkedExisting: 0, notLinked: 1, invited: 1, conflict: 1, failed: 3, alreadyExisted: 0 });
    const existingResult = commit.body.data.results.find((r: Json) => r.email === existing.email);
    expect(existingResult).toMatchObject({ outcome: 'created' });
    expect(existingResult.error).toMatch(/consent/);
    const students = await InstituteStudent.find({ organizationId: world.organization._id }).lean();
    expect(students.map((s) => s.email).sort()).toEqual([existing.email, newStudent].sort());
    expect(students.find((s) => s.email === newStudent)!.userId).toBeTruthy();
    expect(students.find((s) => s.email === existing.email)!.userId).toBeUndefined();
    expect(await OrganizationInvitation.countDocuments({ organizationId: world.organization._id, email: newTrainer, role: OrganizationMemberRole.TRAINER, status: OrganizationInvitationStatus.PENDING })).toBe(1);
    expect(mail.to(newStudent)).toHaveLength(1);
    expect(mail.to(newTrainer)).toHaveLength(1);
    expect(mail.to(existing.email)).toHaveLength(0);

    mail.clear();
    const again = await api().post(`${world.base}/people/import/commit`).set(authHeader(owner)).attach('file', file, 'people.csv');
    expect(again.body.data).toMatchObject({ created: 0, linkedExisting: 0, invited: 0, alreadyExisted: 3 });
    expect(await InstituteStudent.countDocuments({ organizationId: world.organization._id })).toBe(2);
    expect(mail.messages).toHaveLength(0);
  });

  it('[TC-STU-020] the import rejects empty files, a missing file and callers without members:manage', async () => {
    const world = await createInstituteWorld();
    const ok = csv([['Someone', testEmail('imp'), 'STUDENT']]);
    expect((await api().post(`${world.base}/people/import/preview`).set(authHeader(world.owner.token)).attach('file', Buffer.from('name,email,userType\n'), 'empty.csv')).status).toBe(400);
    expect((await api().post(`${world.base}/people/import/preview`).set(authHeader(world.owner.token))).status).toBe(400);
    expect((await api().post(`${world.base}/people/import/commit`).set(authHeader(world.trainer.token)).attach('file', ok, 'people.csv')).status).toBe(403);
    expect((await api().post(`${world.base}/people/import/commit`).set(authHeader(world.outsider.token)).attach('file', ok, 'people.csv')).status).toBe(403);
    expect(await InstituteStudent.countDocuments({ organizationId: world.organization._id })).toBe(0);
  });
});
