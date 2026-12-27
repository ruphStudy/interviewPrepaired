/**
 * Institute structure over real HTTP (QA Phase 2, group I — module M07):
 * institute profile and overview, branches, courses and batches, with the
 * branch -> course -> batch hierarchy, per-role permissions, cross-tenant
 * isolation, pagination/filters and organization lifecycle (archived/suspended).
 *
 * The global API rate limiter is replaced by the shared pass-through helper because
 * one file sends several hundred requests from a single test IP; the limiter itself
 * is covered in test/api/auth/rateLimits.api.test.ts.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import Organization from '../../../src/models/Organization.model';
import InstituteBranch from '../../../src/models/InstituteBranch.model';
import InstituteCourse from '../../../src/models/InstituteCourse.model';
import InstituteBatch from '../../../src/models/InstituteBatch.model';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { as, createBatch, createBranch, createCourse, createInstituteWorld, createStudent, ids, InstituteWorld, Json } from './fixtures';

const unknownId = () => new Types.ObjectId().toString();

describe('Institute profile and overview', () => {
  let world: InstituteWorld;
  beforeAll(async () => {
    world = await createInstituteWorld();
  });

  it('[TC-INST-ORG-001] the owner updates the institute profile (PATCH-like merge, normalized codes) and reads it back', async () => {
    const owner = as(world.owner.token);
    const first = await owner.put(`${world.base}/institute-profile`, {
      instituteKind: 'college',
      officialName: '  QA College of Engineering  ',
      instituteCode: ' qa-col-01 ',
      establishedYear: 1999,
      studentCount: 1200,
      placementEmail: 'Placements@QA.Example.com',
    });
    expect(first.status).toBe(200);
    expect(first.body.data.profile).toMatchObject({
      instituteKind: 'college',
      officialName: 'QA College of Engineering',
      instituteCode: 'QA-COL-01',
      establishedYear: 1999,
      studentCount: 1200,
      placementEmail: 'placements@qa.example.com',
    });

    // A second update changes only the supplied field; everything else is kept.
    const second = await owner.put(`${world.base}/institute-profile`, { affiliation: 'QA University' });
    expect(second.status).toBe(200);
    const read = await owner.get(`${world.base}/institute-profile`);
    expect(read.status).toBe(200);
    expect(read.body.data.organization).toMatchObject({ id: world.orgId, status: 'active' });
    expect(read.body.data.profile).toMatchObject({ affiliation: 'QA University', instituteCode: 'QA-COL-01', studentCount: 1200 });

    const stored = await Organization.findById(world.orgId).lean();
    expect(stored!.instituteProfile).toMatchObject({ instituteCode: 'QA-COL-01', affiliation: 'QA University', placementEmail: 'placements@qa.example.com' });
  });

  it('[TC-INST-ORG-002] every institute role can read the profile; only owner/admin can change it; outsiders, non-member Super Admins and guests are refused', async () => {
    for (const actor of [world.admin, world.trainer, world.recruiter, world.member]) {
      expect((await as(actor.token).get(`${world.base}/institute-profile`)).status).toBe(200);
    }
    expect((await as(world.admin.token).put(`${world.base}/institute-profile`, { description: 'Updated by admin' })).status).toBe(200);
    for (const actor of [world.trainer, world.recruiter, world.member]) {
      expect((await as(actor.token).put(`${world.base}/institute-profile`, { description: 'Not allowed' })).status).toBe(403);
    }
    expect((await as(world.outsider.token).get(`${world.base}/institute-profile`)).status).toBe(403);
    expect((await as(world.superAdmin.token).get(`${world.base}/institute-profile`)).status).toBe(403);
    expect((await api().get(`${world.base}/institute-profile`)).status).toBe(401);
    const stored = await Organization.findById(world.orgId).lean();
    expect(stored!.instituteProfile!.description).toBe('Updated by admin');
  });

  it('[TC-INST-ORG-003] invalid profile updates are rejected with field errors and change nothing', async () => {
    const before = (await Organization.findById(world.orgId).lean())!.instituteProfile;
    const owner = as(world.owner.token);
    const cases: Array<[Json, string]> = [
      [{}, ''],
      [{ instituteCode: 'X', unexpected: 'field' }, ''],
      [{ instituteKind: 'spaceship' }, 'instituteKind'],
      [{ establishedYear: 1700 }, 'establishedYear'],
      [{ studentCount: -1 }, 'studentCount'],
      [{ placementEmail: 'not-an-email' }, 'placementEmail'],
      [{ instituteCode: 'X'.repeat(51) }, 'instituteCode'],
    ];
    for (const [body, field] of cases) {
      const res = await owner.put(`${world.base}/institute-profile`, body);
      expect(res.status).toBe(400);
      if (field) expect(res.body.errors.map((e: Json) => e.field)).toContain(field);
    }
    expect((await Organization.findById(world.orgId).lean())!.instituteProfile).toEqual(before);
  });

  it('[TC-INST-ORG-004] a company organization cannot use any institute route (400 "not an institute"), even as its owner', async () => {
    const company = await createInstituteWorld({ type: OrganizationType.COMPANY });
    const owner = as(company.owner.token);
    const paths = ['institute-profile', 'institute-overview', 'branches', 'courses', 'batches', 'students', 'trainers'];
    for (const path of paths) {
      const res = await owner.get(`${company.base}/${path}`);
      expect({ path, status: res.status }).toEqual({ path, status: 400 });
      expect(res.body.message).toMatch(/not an institute/i);
    }
    expect((await owner.post(`${company.base}/branches`, { name: 'Should not exist' })).status).toBe(400);
    expect((await owner.post(`${company.base}/students`, { firstName: 'Nope' })).status).toBe(400);
    expect(await InstituteBranch.countDocuments({ organizationId: company.organization._id })).toBe(0);
  });

  it('[TC-INST-ORG-005] the overview counts active, inactive and branch-assigned courses from the database', async () => {
    const fresh = await createInstituteWorld();
    const b1 = await createBranch(fresh, { name: 'North' });
    const b2 = await createBranch(fresh, { name: 'South' });
    await createCourse(fresh, { name: 'Scoped', branchId: b1.id });
    const loose = await createCourse(fresh, { name: 'Unscoped' });
    await as(fresh.owner.token).del(`${fresh.base}/branches/${b2.id}`);
    await as(fresh.owner.token).del(`${fresh.base}/courses/${loose.id}`);

    const res = await as(fresh.member.token).get(`${fresh.base}/institute-overview`);
    expect(res.status).toBe(200);
    expect(res.body.data.organization.id).toBe(fresh.orgId);
    expect(res.body.data.branches).toEqual({ total: 2, active: 1, inactive: 1 });
    expect(res.body.data.courses).toEqual({ total: 2, active: 1, inactive: 1, assignedToBranch: 1, unassigned: 1 });
  });

  it('[TC-INST-ORG-006] an archived institute stays readable but every structure write is refused with 409; a suspended institute refuses writes too', async () => {
    const archived = await createInstituteWorld();
    const branch = await createBranch(archived);
    const course = await createCourse(archived);
    await Organization.updateOne({ _id: archived.organization._id }, { status: OrganizationStatus.ARCHIVED });
    const owner = as(archived.owner.token);
    expect((await owner.get(`${archived.base}/institute-overview`)).status).toBe(200);
    expect((await owner.get(`${archived.base}/branches/${branch.id}`)).status).toBe(200);
    const writes = [
      await owner.put(`${archived.base}/institute-profile`, { description: 'x' }),
      await owner.post(`${archived.base}/branches`, { name: 'New' }),
      await owner.put(`${archived.base}/branches/${branch.id}`, { name: 'Renamed' }),
      await owner.del(`${archived.base}/branches/${branch.id}`),
      await owner.post(`${archived.base}/courses`, { name: 'New' }),
      await owner.post(`${archived.base}/batches`, { name: 'New', courseId: course.id }),
    ];
    expect(writes.map((r) => r.status)).toEqual([409, 409, 409, 409, 409, 409]);
    expect((await InstituteBranch.findById(branch.id).lean())!).toMatchObject({ name: 'QA Branch', status: 'active' });

    const suspended = await createInstituteWorld({ status: OrganizationStatus.SUSPENDED });
    expect((await as(suspended.owner.token).get(`${suspended.base}/branches`)).status).toBe(200);
    const res = await as(suspended.owner.token).post(`${suspended.base}/branches`, { name: 'New' });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/suspended/i);
  });
});

describe('Branches', () => {
  let world: InstituteWorld;
  beforeAll(async () => {
    world = await createInstituteWorld();
  });

  it('[TC-BRN-001] the owner creates a branch with every field; codes are upper-cased, emails lower-cased, and the record reads back identically', async () => {
    const res = await as(world.owner.token).post(`${world.base}/branches`, {
      name: '  Pune Campus ',
      code: ' pune-01 ',
      addressLine1: '1 QA Road',
      city: 'Pune',
      state: 'MH',
      country: 'India',
      postalCode: '411001',
      contactEmail: 'Pune@QA.Example.com',
      contactPhone: '+91 20 0000 0000',
    });
    expect(res.status).toBe(201);
    const branch = res.body.data.branch;
    expect(branch).toMatchObject({ organizationId: world.orgId, name: 'Pune Campus', code: 'PUNE-01', contactEmail: 'pune@qa.example.com', status: 'active' });

    const read = await as(world.member.token).get(`${world.base}/branches/${branch.id}`);
    expect(read.status).toBe(200);
    expect(read.body.data.branch).toEqual(branch);
    const stored = await InstituteBranch.findById(branch.id).lean();
    expect(stored).toMatchObject({ code: 'PUNE-01', city: 'Pune', postalCode: '411001' });
  });

  it('[TC-BRN-002] an update changes only the supplied fields; an empty string clears an optional field', async () => {
    const branch = await createBranch(world, { name: 'Mumbai', code: 'MUM', city: 'Mumbai', contactPhone: '123' });
    const res = await as(world.admin.token).put(`${world.base}/branches/${branch.id}`, { name: 'Mumbai Central', contactPhone: '' });
    expect(res.status).toBe(200);
    expect(res.body.data.branch).toMatchObject({ name: 'Mumbai Central', code: 'MUM', city: 'Mumbai' });
    expect(res.body.data.branch.contactPhone).toBeUndefined();
    const stored = await InstituteBranch.findById(branch.id).lean();
    expect(stored!.name).toBe('Mumbai Central');
    expect(stored!.contactPhone).toBeUndefined();
    expect(stored!.updatedAt.getTime()).toBeGreaterThanOrEqual(stored!.createdAt.getTime());
  });

  it('[TC-BRN-003] branch codes are unique per institute regardless of case and spacing, also under concurrent creates; other institutes may reuse the code', async () => {
    await createBranch(world, { name: 'Delhi', code: 'DEL' });
    const dup = await as(world.owner.token).post(`${world.base}/branches`, { name: 'Delhi 2', code: ' del ' });
    expect(dup.status).toBe(409);

    const racing = await Promise.all([1, 2, 3].map((n) => as(world.owner.token).post(`${world.base}/branches`, { name: `Race ${n}`, code: 'RACE' })));
    expect(racing.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await InstituteBranch.countDocuments({ organizationId: world.organization._id, code: 'RACE' })).toBe(1);

    // Renaming another branch onto a taken code is also a conflict.
    const other = await createBranch(world, { name: 'Other', code: 'OTH' });
    expect((await as(world.owner.token).put(`${world.base}/branches/${other.id}`, { code: 'del' })).status).toBe(409);

    const second = await createInstituteWorld();
    expect((await as(second.owner.token).post(`${second.base}/branches`, { name: 'Delhi', code: 'DEL' })).status).toBe(201);
  });

  it('[TC-BRN-004] DELETE soft-deactivates a branch, is idempotent, and the branch stays readable and filterable as inactive', async () => {
    const branch = await createBranch(world, { name: 'Closing' });
    const first = await as(world.owner.token).del(`${world.base}/branches/${branch.id}`);
    expect(first.status).toBe(200);
    expect((await as(world.owner.token).del(`${world.base}/branches/${branch.id}`)).status).toBe(200);
    const read = await as(world.owner.token).get(`${world.base}/branches/${branch.id}`);
    expect(read.body.data.branch.status).toBe('inactive');
    const inactive = await as(world.owner.token).get(`${world.base}/branches?status=inactive&limit=100`);
    expect(ids(inactive.body.data.branches)).toContain(branch.id);
    expect(inactive.body.data.branches.every((b: Json) => b.status === 'inactive')).toBe(true);
    expect(await InstituteBranch.countDocuments({ _id: branch.id })).toBe(1);
  });

  it('[TC-BRN-005] the branch list paginates newest first with correct totals and rejects out-of-range paging', async () => {
    const fresh = await createInstituteWorld();
    const createdIds: string[] = [];
    for (let i = 1; i <= 5; i++) createdIds.push((await createBranch(fresh, { name: `Branch ${i}` })).id);
    const owner = as(fresh.owner.token);
    const p1 = await owner.get(`${fresh.base}/branches?page=1&limit=2`);
    expect(p1.body.data.pagination).toEqual({ page: 1, limit: 2, total: 5, pages: 3 });
    expect(p1.body.data.branches.map((b: Json) => b.name)).toEqual(['Branch 5', 'Branch 4']);
    const p3 = await owner.get(`${fresh.base}/branches?page=3&limit=2`);
    expect(p3.body.data.branches.map((b: Json) => b.id)).toEqual([createdIds[0]]);
    const beyond = await owner.get(`${fresh.base}/branches?page=9&limit=2`);
    expect(beyond.status).toBe(200);
    expect(beyond.body.data.branches).toEqual([]);
    expect(beyond.body.data.pagination.total).toBe(5);
    for (const q of ['page=0', 'limit=0', 'limit=101', 'page=abc', 'status=archived']) {
      expect({ q, status: (await owner.get(`${fresh.base}/branches?${q}`)).status }).toEqual({ q, status: 400 });
    }
  });

  it('[TC-BRN-006] malformed and invalid branch input is a 400 with the offending field, unknown ids are 404, and nothing is written', async () => {
    const before = await InstituteBranch.countDocuments({ organizationId: world.organization._id });
    const owner = as(world.owner.token);
    const createCases: Array<[Json, string]> = [
      [{}, 'name'],
      [{ name: '   ' }, 'name'],
      [{ name: 'x'.repeat(151) }, 'name'],
      [{ name: 'Ok', status: 'inactive' }, 'status'],
      [{ name: 'Ok', organizationId: unknownId() }, 'organizationId'],
      [{ name: 'Ok', contactEmail: 'nope' }, 'contactEmail'],
      [{ name: 'Ok', code: 'C'.repeat(51) }, 'code'],
    ];
    for (const [body, field] of createCases) {
      const res = await owner.post(`${world.base}/branches`, body);
      expect(res.status).toBe(400);
      expect(res.body.errors.map((e: Json) => e.field)).toContain(field);
    }
    expect(await InstituteBranch.countDocuments({ organizationId: world.organization._id })).toBe(before);

    const branch = await createBranch(world, { name: 'Validation target' });
    expect((await owner.put(`${world.base}/branches/${branch.id}`, {})).status).toBe(400);
    expect((await owner.put(`${world.base}/branches/${branch.id}`, { colour: 'blue' })).status).toBe(400);
    expect((await owner.put(`${world.base}/branches/${branch.id}`, { status: 'inactive' })).status).toBe(400);
    expect((await owner.get(`${world.base}/branches/not-an-id`)).status).toBe(400);
    expect((await owner.get(`${world.base}/branches/${unknownId()}`)).status).toBe(404);
    expect((await owner.put(`${world.base}/branches/${unknownId()}`, { name: 'x' })).status).toBe(404);
    expect((await owner.del(`${world.base}/branches/${unknownId()}`)).status).toBe(404);
    expect((await api().get(`/api/v1/organizations/${unknownId()}/branches`).set('Authorization', `Bearer ${world.owner.token}`)).status).toBe(404);
  });

  it('[TC-BRN-007] trainers, recruiters and members can read branches but cannot create, edit or deactivate them', async () => {
    const branch = await createBranch(world, { name: 'Read only' });
    for (const actor of [world.trainer, world.recruiter, world.member]) {
      const client = as(actor.token);
      expect((await client.get(`${world.base}/branches`)).status).toBe(200);
      expect((await client.get(`${world.base}/branches/${branch.id}`)).status).toBe(200);
      expect((await client.post(`${world.base}/branches`, { name: 'Intruder' })).status).toBe(403);
      expect((await client.put(`${world.base}/branches/${branch.id}`, { name: 'Intruder' })).status).toBe(403);
      expect((await client.del(`${world.base}/branches/${branch.id}`)).status).toBe(403);
    }
    expect((await as(world.outsider.token).get(`${world.base}/branches`)).status).toBe(403);
    expect((await as(world.superAdmin.token).post(`${world.base}/branches`, { name: 'Admin' })).status).toBe(403);
    expect(await InstituteBranch.findById(branch.id).lean()).toMatchObject({ name: 'Read only', status: 'active' });
    expect(await InstituteBranch.countDocuments({ name: { $in: ['Intruder', 'Admin'] } })).toBe(0);
  });

  it('[TC-BRN-008] another institute cannot read or change a branch, either through its own URL (404) or through the owning institute URL (403)', async () => {
    const branch = await createBranch(world, { name: 'Tenant A branch' });
    const other = await createInstituteWorld();
    const intruder = as(other.owner.token);
    expect((await intruder.get(`${other.base}/branches/${branch.id}`)).status).toBe(404);
    expect((await intruder.put(`${other.base}/branches/${branch.id}`, { name: 'Hijacked' })).status).toBe(404);
    expect((await intruder.del(`${other.base}/branches/${branch.id}`)).status).toBe(404);
    expect((await intruder.get(`${world.base}/branches/${branch.id}`)).status).toBe(403);
    expect((await intruder.put(`${world.base}/branches/${branch.id}`, { name: 'Hijacked' })).status).toBe(403);
    const list = await intruder.get(`${other.base}/branches?limit=100`);
    expect(ids(list.body.data.branches)).not.toContain(branch.id);
    expect(await InstituteBranch.findById(branch.id).lean()).toMatchObject({ name: 'Tenant A branch', status: 'active' });
  });

  it('[TC-BRN-009] deactivating a branch that has courses, batches and students keeps all of them intact and readable (soft delete, no cascade, no data loss)', async () => {
    const branch = await createBranch(world, { name: 'Branch with children' });
    const course = await createCourse(world, { name: 'Child course', branchId: branch.id });
    const batch = await createBatch(world, course.id, { name: 'Child batch', branchId: branch.id });
    const student = await createStudent(world, { firstName: 'Child', batchId: batch.id });
    expect((await as(world.owner.token).del(`${world.base}/branches/${branch.id}`)).status).toBe(200);

    const owner = as(world.owner.token);
    expect((await owner.get(`${world.base}/courses/${course.id}`)).body.data.course).toMatchObject({ branchId: branch.id, status: 'active' });
    expect((await owner.get(`${world.base}/batches/${batch.id}`)).body.data.batch).toMatchObject({ branchId: branch.id, status: 'active' });
    expect((await owner.get(`${world.base}/students/${student.id}`)).body.data.student).toMatchObject({ branchId: branch.id, batchId: batch.id, status: 'active' });
    const byBranch = await owner.get(`${world.base}/batches?branchId=${branch.id}`);
    expect(ids(byBranch.body.data.batches)).toEqual([batch.id]);
  });
});

describe('Courses', () => {
  let world: InstituteWorld;
  let branch: Json;
  beforeAll(async () => {
    world = await createInstituteWorld();
    branch = await createBranch(world, { name: 'Course branch' });
  });

  it('[TC-CRS-001] the owner creates a branch-scoped course; it reads back and is found by the branch and status filters', async () => {
    const res = await as(world.owner.token).post(`${world.base}/courses`, {
      name: 'B.Tech Computer Science',
      branchId: branch.id,
      code: ' btech-cs ',
      description: 'Four year programme',
      durationMonths: 48,
    });
    expect(res.status).toBe(201);
    const course = res.body.data.course;
    expect(course).toMatchObject({ name: 'B.Tech Computer Science', branchId: branch.id, code: 'BTECH-CS', durationMonths: 48, status: 'active' });
    expect((await as(world.trainer.token).get(`${world.base}/courses/${course.id}`)).body.data.course).toEqual(course);

    const unscoped = await createCourse(world, { name: 'Soft skills' });
    const filtered = await as(world.owner.token).get(`${world.base}/courses?branchId=${branch.id}&status=active`);
    expect(ids(filtered.body.data.courses)).toEqual([course.id]);
    const all = await as(world.owner.token).get(`${world.base}/courses?limit=100`);
    expect(ids(all.body.data.courses)).toEqual([course.id, unscoped.id].sort());
    expect(await InstituteCourse.findById(course.id).lean()).toMatchObject({ code: 'BTECH-CS', durationMonths: 48 });
  });

  it('[TC-CRS-002] a course cannot reference a branch of another institute or an unknown branch (404, indistinguishable), and nothing is created', async () => {
    const other = await createInstituteWorld();
    const foreignBranch = await createBranch(other, { name: 'Foreign' });
    const before = await InstituteCourse.countDocuments({ organizationId: world.organization._id });
    const foreign = await as(world.owner.token).post(`${world.base}/courses`, { name: 'Bad', branchId: foreignBranch.id });
    const missing = await as(world.owner.token).post(`${world.base}/courses`, { name: 'Bad', branchId: unknownId() });
    expect([foreign.status, missing.status]).toEqual([404, 404]);
    expect(foreign.body.message).toBe(missing.body.message);
    expect((await as(world.owner.token).post(`${world.base}/courses`, { name: 'Bad', branchId: 'xyz' })).status).toBe(400);
    expect(await InstituteCourse.countDocuments({ organizationId: world.organization._id })).toBe(before);
  });

  it('[TC-CRS-003] a course update can move it between branches or clear the branch with null, and rejects invalid values', async () => {
    const second = await createBranch(world, { name: 'Second branch' });
    const course = await createCourse(world, { name: 'Movable', branchId: branch.id });
    const owner = as(world.owner.token);
    expect((await owner.put(`${world.base}/courses/${course.id}`, { branchId: second.id })).body.data.course.branchId).toBe(second.id);
    const cleared = await owner.put(`${world.base}/courses/${course.id}`, { branchId: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.course.branchId).toBeUndefined();
    expect((await InstituteCourse.findById(course.id).lean())!.branchId).toBeUndefined();
    for (const body of [{ durationMonths: 0 }, { name: '' }, { status: 'inactive' }, { organizationId: unknownId() }, {}, { level: 'x' }]) {
      expect((await owner.put(`${world.base}/courses/${course.id}`, body)).status).toBe(400);
    }
    expect((await owner.put(`${world.base}/courses/${course.id}`, { branchId: unknownId() })).status).toBe(404);
    expect((await InstituteCourse.findById(course.id).lean())!).toMatchObject({ name: 'Movable', status: 'active' });
  });

  it('[TC-CRS-004] course codes are unique per institute (409), and DELETE is a soft, idempotent deactivation', async () => {
    const course = await createCourse(world, { name: 'MBA', code: 'MBA' });
    expect((await as(world.owner.token).post(`${world.base}/courses`, { name: 'MBA 2', code: 'mba' })).status).toBe(409);
    const racing = await Promise.all([1, 2].map(() => as(world.owner.token).post(`${world.base}/courses`, { name: 'Race', code: 'RACE-C' })));
    expect(racing.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await as(world.owner.token).del(`${world.base}/courses/${course.id}`)).status).toBe(200);
    expect((await as(world.owner.token).del(`${world.base}/courses/${course.id}`)).status).toBe(200);
    expect((await InstituteCourse.findById(course.id).lean())!.status).toBe('inactive');
    const inactive = await as(world.owner.token).get(`${world.base}/courses?status=inactive`);
    expect(ids(inactive.body.data.courses)).toEqual([course.id]);
  });

  it('[TC-CRS-005] course permissions and tenant isolation: only owner/admin write; another institute gets 404 on its own URL and 403 on ours', async () => {
    const course = await createCourse(world, { name: 'Guarded course' });
    expect((await as(world.admin.token).put(`${world.base}/courses/${course.id}`, { description: 'Admin edit' })).status).toBe(200);
    for (const actor of [world.trainer, world.recruiter, world.member]) {
      expect((await as(actor.token).get(`${world.base}/courses/${course.id}`)).status).toBe(200);
      expect((await as(actor.token).post(`${world.base}/courses`, { name: 'Nope' })).status).toBe(403);
      expect((await as(actor.token).put(`${world.base}/courses/${course.id}`, { name: 'Nope' })).status).toBe(403);
      expect((await as(actor.token).del(`${world.base}/courses/${course.id}`)).status).toBe(403);
    }
    const other = await createInstituteWorld();
    expect((await as(other.owner.token).get(`${other.base}/courses/${course.id}`)).status).toBe(404);
    expect((await as(other.owner.token).del(`${other.base}/courses/${course.id}`)).status).toBe(404);
    expect((await as(other.owner.token).get(`${world.base}/courses/${course.id}`)).status).toBe(403);
    expect(await InstituteCourse.findById(course.id).lean()).toMatchObject({ name: 'Guarded course', description: 'Admin edit', status: 'active' });
  });

  it('[TC-CRS-006] the course list paginates with correct totals and validates its filters', async () => {
    const fresh = await createInstituteWorld();
    for (let i = 1; i <= 3; i++) await createCourse(fresh, { name: `Course ${i}` });
    const owner = as(fresh.owner.token);
    const page = await owner.get(`${fresh.base}/courses?page=2&limit=2`);
    expect(page.body.data.pagination).toEqual({ page: 2, limit: 2, total: 3, pages: 2 });
    expect(page.body.data.courses.map((c: Json) => c.name)).toEqual(['Course 1']);
    expect((await owner.get(`${fresh.base}/courses?branchId=bad`)).status).toBe(400);
    expect((await owner.get(`${fresh.base}/courses?status=deleted`)).status).toBe(400);
    expect((await owner.get(`${fresh.base}/courses?branchId=${unknownId()}`)).body.data.courses).toEqual([]);
  });
});

describe('Batches', () => {
  let world: InstituteWorld;
  let branchA: Json;
  let branchB: Json;
  let courseA: Json;
  let courseB: Json;
  let openCourse: Json;
  beforeAll(async () => {
    world = await createInstituteWorld();
    branchA = await createBranch(world, { name: 'A' });
    branchB = await createBranch(world, { name: 'B' });
    courseA = await createCourse(world, { name: 'Course in A', branchId: branchA.id });
    courseB = await createCourse(world, { name: 'Course in B', branchId: branchB.id });
    openCourse = await createCourse(world, { name: 'Course in no branch' });
  });

  it('[TC-BAT-001] the owner creates a batch for a branch-scoped course with dates and capacity, and it reads back from the API and the database', async () => {
    const res = await as(world.owner.token).post(`${world.base}/batches`, {
      name: '2026 Morning',
      courseId: courseA.id,
      branchId: branchA.id,
      code: ' b-2026-am ',
      academicYear: '2026-27',
      startDate: '2026-07-01',
      endDate: '2027-06-30',
      capacity: 60,
    });
    expect(res.status).toBe(201);
    const batch = res.body.data.batch;
    expect(batch).toMatchObject({ courseId: courseA.id, branchId: branchA.id, code: 'B-2026-AM', academicYear: '2026-27', capacity: 60, status: 'active' });
    expect(new Date(batch.startDate).toISOString()).toBe('2026-07-01T00:00:00.000Z');
    expect((await as(world.member.token).get(`${world.base}/batches/${batch.id}`)).body.data.batch).toEqual(batch);
    const stored = await InstituteBatch.findById(batch.id).lean();
    expect(stored!.courseId.toString()).toBe(courseA.id);
    expect(stored!.endDate!.toISOString()).toBe('2027-06-30T00:00:00.000Z');
  });

  it('[TC-BAT-002] the hierarchy is enforced: the batch branch must match its course branch, and course/branch must belong to this institute', async () => {
    const owner = as(world.owner.token);
    const before = await InstituteBatch.countDocuments({ organizationId: world.organization._id });
    const mismatch = await owner.post(`${world.base}/batches`, { name: 'Wrong branch', courseId: courseA.id, branchId: branchB.id });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.message).toMatch(/branchId does not match/);

    const other = await createInstituteWorld();
    const foreignCourse = await createCourse(other, { name: 'Foreign course' });
    const foreignBranch = await createBranch(other, { name: 'Foreign branch' });
    expect((await owner.post(`${world.base}/batches`, { name: 'X', courseId: foreignCourse.id })).status).toBe(404);
    expect((await owner.post(`${world.base}/batches`, { name: 'X', courseId: openCourse.id, branchId: foreignBranch.id })).status).toBe(404);
    expect((await owner.post(`${world.base}/batches`, { name: 'X' })).status).toBe(400);
    expect((await owner.post(`${world.base}/batches`, { name: 'X', courseId: courseA.id, startDate: '2026-05-01', endDate: '2026-01-01' })).status).toBe(400);
    expect((await owner.post(`${world.base}/batches`, { name: 'X', courseId: courseA.id, capacity: 0 })).status).toBe(400);
    expect((await owner.post(`${world.base}/batches`, { name: 'X', courseId: courseA.id, startDate: 'yesterday' })).status).toBe(400);
    expect(await InstituteBatch.countDocuments({ organizationId: world.organization._id })).toBe(before);

    // A course with no branch accepts any branch of this institute.
    const free = await owner.post(`${world.base}/batches`, { name: 'Free', courseId: openCourse.id, branchId: branchB.id });
    expect(free.status).toBe(201);
  });

  it('[TC-BAT-003] batch updates re-validate the hierarchy and the date range, and a rejected update changes nothing', async () => {
    const batch = await createBatch(world, courseA.id, { name: 'Update me', branchId: branchA.id, startDate: '2026-01-01', endDate: '2026-12-31' });
    const owner = as(world.owner.token);
    expect((await owner.put(`${world.base}/batches/${batch.id}`, { courseId: courseB.id })).status).toBe(400);
    expect((await owner.put(`${world.base}/batches/${batch.id}`, { endDate: '2025-01-01' })).status).toBe(400);
    expect((await InstituteBatch.findById(batch.id).lean())!.courseId.toString()).toBe(courseA.id);

    const moved = await owner.put(`${world.base}/batches/${batch.id}`, { courseId: courseB.id, branchId: branchB.id, capacity: 30 });
    expect(moved.status).toBe(200);
    expect(moved.body.data.batch).toMatchObject({ courseId: courseB.id, branchId: branchB.id, capacity: 30 });
    const unbranched = await owner.put(`${world.base}/batches/${batch.id}`, { branchId: null });
    expect(unbranched.status).toBe(200);
    expect(unbranched.body.data.batch.branchId).toBeUndefined();
    expect(await InstituteBatch.findById(batch.id).lean()).toMatchObject({ courseId: new Types.ObjectId(courseB.id), capacity: 30 });
  });

  it('[TC-BAT-004] the batch list filters by course, branch and status and paginates', async () => {
    const fresh = await createInstituteWorld();
    const br = await createBranch(fresh);
    const c1 = await createCourse(fresh, { name: 'C1', branchId: br.id });
    const c2 = await createCourse(fresh, { name: 'C2' });
    const b1 = await createBatch(fresh, c1.id, { name: 'B1', branchId: br.id });
    const b2 = await createBatch(fresh, c1.id, { name: 'B2' });
    const b3 = await createBatch(fresh, c2.id, { name: 'B3' });
    await as(fresh.owner.token).del(`${fresh.base}/batches/${b2.id}`);
    const owner = as(fresh.owner.token);
    expect(ids((await owner.get(`${fresh.base}/batches?courseId=${c1.id}`)).body.data.batches)).toEqual([b1.id, b2.id].sort());
    expect(ids((await owner.get(`${fresh.base}/batches?branchId=${br.id}`)).body.data.batches)).toEqual([b1.id]);
    expect(ids((await owner.get(`${fresh.base}/batches?status=active`)).body.data.batches)).toEqual([b1.id, b3.id].sort());
    expect(ids((await owner.get(`${fresh.base}/batches?status=inactive`)).body.data.batches)).toEqual([b2.id]);
    const page = await owner.get(`${fresh.base}/batches?limit=1&page=2`);
    expect(page.body.data.pagination).toEqual({ page: 2, limit: 1, total: 3, pages: 3 });
    expect(page.body.data.batches.map((b: Json) => b.name)).toEqual(['B2']);
    expect((await owner.get(`${fresh.base}/batches?courseId=nope`)).status).toBe(400);
  });

  it('[TC-BAT-005] batch codes are unique per institute (409, also under concurrent creates) and DELETE is a soft, idempotent deactivation', async () => {
    await createBatch(world, openCourse.id, { name: 'Coded', code: 'BCODE' });
    expect((await as(world.owner.token).post(`${world.base}/batches`, { name: 'Dup', courseId: openCourse.id, code: 'bcode' })).status).toBe(409);
    const racing = await Promise.all([1, 2].map(() => as(world.owner.token).post(`${world.base}/batches`, { name: 'Race', courseId: openCourse.id, code: 'RACE-B' })));
    expect(racing.map((r) => r.status).sort()).toEqual([201, 409]);
    const batch = await createBatch(world, openCourse.id, { name: 'To deactivate' });
    expect((await as(world.owner.token).del(`${world.base}/batches/${batch.id}`)).status).toBe(200);
    expect((await as(world.owner.token).del(`${world.base}/batches/${batch.id}`)).status).toBe(200);
    expect((await InstituteBatch.findById(batch.id).lean())!.status).toBe('inactive');
  });

  it('[TC-BAT-006] batch permissions and tenant isolation', async () => {
    const batch = await createBatch(world, openCourse.id, { name: 'Guarded batch' });
    expect((await as(world.admin.token).put(`${world.base}/batches/${batch.id}`, { capacity: 10 })).status).toBe(200);
    for (const actor of [world.trainer, world.recruiter, world.member]) {
      expect((await as(actor.token).get(`${world.base}/batches/${batch.id}`)).status).toBe(200);
      expect((await as(actor.token).post(`${world.base}/batches`, { name: 'Nope', courseId: openCourse.id })).status).toBe(403);
      expect((await as(actor.token).put(`${world.base}/batches/${batch.id}`, { name: 'Nope' })).status).toBe(403);
      expect((await as(actor.token).del(`${world.base}/batches/${batch.id}`)).status).toBe(403);
    }
    const other = await createInstituteWorld();
    expect((await as(other.owner.token).get(`${other.base}/batches/${batch.id}`)).status).toBe(404);
    expect((await as(other.owner.token).put(`${other.base}/batches/${batch.id}`, { name: 'Hijack' })).status).toBe(404);
    expect((await as(other.owner.token).get(`${world.base}/batches/${batch.id}`)).status).toBe(403);
    expect(await InstituteBatch.findById(batch.id).lean()).toMatchObject({ name: 'Guarded batch', capacity: 10, status: 'active' });
  });

  it('[TC-BAT-007] institute batch readiness counts only active students of the batch; unlinked students are "insufficient data"; members without analytics:view and other institutes are refused', async () => {
    const batch = await createBatch(world, openCourse.id, { name: 'Readiness batch' });
    const empty = await as(world.owner.token).get(`${world.base}/batches/${batch.id}/readiness`);
    expect(empty.status).toBe(200);
    expect(empty.body.data.summary).toEqual({
      totalStudents: 0, studentsAssessed: 0, insufficientData: 0, averageReadinessScore: null,
      needsFoundation: 0, developing: 0, interviewReady: 0, strong: 0, excellent: 0,
    });
    const s1 = await createStudent(world, { firstName: 'Asha', batchId: batch.id });
    await createStudent(world, { firstName: 'Bhavin', batchId: batch.id });
    const gone = await createStudent(world, { firstName: 'Chetan', batchId: batch.id });
    await as(world.owner.token).del(`${world.base}/students/${gone.id}`);
    await createStudent(world, { firstName: 'Elsewhere' });

    const res = await as(world.admin.token).get(`${world.base}/batches/${batch.id}/readiness`);
    expect(res.status).toBe(200);
    expect(res.body.data.summary).toMatchObject({ totalStudents: 2, studentsAssessed: 0, insufficientData: 2, averageReadinessScore: null });
    expect(res.body.data.students.map((r: Json) => r.student.firstName)).toEqual(['Asha', 'Bhavin']);
    expect(res.body.data.students[0]).toMatchObject({ student: { id: s1.id }, readinessScore: null, insufficientData: true, interviewsCompleted: 0 });

    expect((await as(world.member.token).get(`${world.base}/batches/${batch.id}/readiness`)).status).toBe(403);
    const other = await createInstituteWorld();
    expect((await as(other.owner.token).get(`${other.base}/batches/${batch.id}/readiness`)).status).toBe(404);
    expect((await as(world.owner.token).get(`${world.base}/batches/${unknownId()}/readiness`)).status).toBe(404);
  });
});
