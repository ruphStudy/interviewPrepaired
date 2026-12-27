/**
 * QA-5 (workstream A-3): clearing OPTIONAL number and selection fields on the institute edit forms.
 * One explicit clear representation per type, consistent with the existing institute code (QA-BL-069):
 *   - optional text fields: '' (QA-BL-159 / QA-BL-171, unchanged)
 *   - optional numbers, enum selections and reference selections: null
 * The validators accept null only for OPTIONAL fields; the services unset the stored value; invalid values
 * and mandatory fields are still refused. Over real HTTP against the in-memory database.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import Organization from '../../../src/models/Organization.model';
import InstituteCourse from '../../../src/models/InstituteCourse.model';
import InstituteBatch from '../../../src/models/InstituteBatch.model';
import InstituteStudent from '../../../src/models/InstituteStudent.model';
import InstituteInterviewTemplate from '../../../src/models/InstituteInterviewTemplate.model';
import { OrganizationStatus } from '../../../src/constants/organization';
import {
  as,
  createBatch,
  createBranch,
  createCourse,
  createInstituteWorld,
  createStudent,
  createTemplate,
  InstituteWorld,
} from './fixtures';

const fieldsOf = (res: { body: { errors?: Array<{ field: string }> } }) => (res.body.errors ?? []).map((e) => e.field);

describe('QA-5 A-3 — institute profile: optional number and enum fields can be cleared', () => {
  let world: InstituteWorld;
  beforeAll(async () => {
    world = await createInstituteWorld();
  });

  const put = (body: Record<string, unknown>) => as(world.owner.token).put(`${world.base}/institute-profile`, body);
  const stored = async () => (await Organization.findById(world.orgId).lean())!.instituteProfile;

  it('[TC-QA5A-INST-001] null clears establishedYear, studentCount and instituteKind; other fields are untouched and the read shows the cleared values', async () => {
    const setRes = await put({ instituteKind: 'college', establishedYear: 1998, studentCount: 1200, officialName: 'QA Institute of Technology' });
    expect(setRes.status).toBe(200);
    expect(await stored()).toMatchObject({ instituteKind: 'college', establishedYear: 1998, studentCount: 1200 });

    const cleared = await put({ instituteKind: null, establishedYear: null, studentCount: null, officialName: 'QA Institute of Technology' });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.profile.instituteKind).toBeUndefined();
    expect(cleared.body.data.profile.establishedYear).toBeUndefined();
    expect(cleared.body.data.profile.studentCount).toBeUndefined();
    const after = await stored();
    expect(after!.instituteKind).toBeUndefined();
    expect(after!.establishedYear).toBeUndefined();
    expect(after!.studentCount).toBeUndefined();
    expect(after).toMatchObject({ officialName: 'QA Institute of Technology' });

    const read = await as(world.owner.token).get(`${world.base}/institute-profile`);
    expect(read.status).toBe(200);
    expect(read.body.data.profile).not.toHaveProperty('establishedYear');
    expect(read.body.data.profile).not.toHaveProperty('studentCount');
    expect(read.body.data.profile).not.toHaveProperty('instituteKind');
  });

  it('[TC-QA5A-INST-002] clearing one field leaves the others; studentCount 0 is a real value, not a clear', async () => {
    expect((await put({ instituteKind: 'university', establishedYear: 2001, studentCount: 0 })).status).toBe(200);
    expect((await put({ establishedYear: null })).status).toBe(200);
    const after = await stored();
    expect(after!.establishedYear).toBeUndefined();
    expect(after).toMatchObject({ instituteKind: 'university', studentCount: 0 });
  });

  it('[TC-QA5A-INST-003] invalid values are still refused with a field error and change nothing ("" is not the clear value for numbers/enums)', async () => {
    expect((await put({ instituteKind: 'bootcamp', establishedYear: 2010, studentCount: 50 })).status).toBe(200);
    const bad: Array<[string, unknown]> = [
      ['establishedYear', 1700],
      ['establishedYear', new Date().getFullYear() + 1],
      ['establishedYear', 'abc'],
      ['establishedYear', ''],
      ['studentCount', -1],
      ['studentCount', 'many'],
      ['studentCount', ''],
      ['instituteKind', 'bogus'],
      ['instituteKind', ''],
    ];
    for (const [field, value] of bad) {
      const res = await put({ [field]: value });
      expect({ field, value, status: res.status }).toEqual({ field, value, status: 400 });
      expect(fieldsOf(res)).toContain(field);
    }
    expect(await stored()).toMatchObject({ instituteKind: 'bootcamp', establishedYear: 2010, studentCount: 50 });
  });

  it('[TC-QA5A-INST-004] clearing is still limited to owner/admin, and an archived institute stays read-only', async () => {
    expect((await as(world.trainer.token).put(`${world.base}/institute-profile`, { establishedYear: null })).status).toBe(403);
    expect((await as(world.member.token).put(`${world.base}/institute-profile`, { studentCount: null })).status).toBe(403);
    expect((await as(world.outsider.token).put(`${world.base}/institute-profile`, { studentCount: null })).status).toBe(403);
    expect(await stored()).toMatchObject({ establishedYear: 2010, studentCount: 50 });
    expect((await as(world.admin.token).put(`${world.base}/institute-profile`, { studentCount: null })).status).toBe(200);
    expect((await stored())!.studentCount).toBeUndefined();

    const archived = await createInstituteWorld({ status: OrganizationStatus.ARCHIVED });
    const res = await as(archived.owner.token).put(`${archived.base}/institute-profile`, { establishedYear: null });
    expect([403, 409]).toContain(res.status);
  });
});

describe('QA-5 A-3 — course, batch and student: optional number and selection fields clear with null', () => {
  it('[TC-QA5A-INST-005] reference selections (branch, batch, course) clear with null on update and the read shows them unset', async () => {
    const world = await createInstituteWorld();
    const branch = await createBranch(world, { name: 'North Campus' });
    const course = await createCourse(world, { name: 'B.Tech CSE', branchId: branch.id, durationMonths: 48 });
    const openCourse = await createCourse(world, { name: 'Open elective' });
    const batch = await createBatch(world, course.id, { name: 'CSE 2027', branchId: branch.id, capacity: 60 });
    const student = await createStudent(world, { batchId: batch.id, graduationYear: 2027 });
    const loose = await createStudent(world, { firstName: 'Loose', courseId: openCourse.id, graduationYear: 2028 });

    const c = await as(world.owner.token).put(`${world.base}/courses/${course.id}`, { branchId: null, durationMonths: null });
    expect(c.status).toBe(200);
    expect(c.body.data.course.branchId).toBeUndefined();
    expect(c.body.data.course.durationMonths).toBeUndefined();

    const b = await as(world.owner.token).put(`${world.base}/batches/${batch.id}`, { branchId: null, capacity: null });
    expect(b.status).toBe(200);
    expect(b.body.data.batch.branchId).toBeUndefined();
    expect(b.body.data.batch.capacity).toBeUndefined();

    const s = await as(world.owner.token).put(`${world.base}/students/${student.id}`, { batchId: null, courseId: null, branchId: null, graduationYear: null });
    expect(s.status).toBe(200);
    const l = await as(world.owner.token).put(`${world.base}/students/${loose.id}`, { courseId: null });
    expect(l.status).toBe(200);

    const storedCourse = await InstituteCourse.findById(course.id).lean();
    expect(storedCourse!.branchId).toBeUndefined();
    expect(storedCourse!.durationMonths).toBeUndefined();
    const storedBatch = await InstituteBatch.findById(batch.id).lean();
    expect(storedBatch!.branchId).toBeUndefined();
    expect(storedBatch!.capacity).toBeUndefined();
    expect(storedBatch!.courseId.toString()).toBe(course.id);
    const storedStudent = await InstituteStudent.findById(student.id).lean();
    expect(storedStudent!.batchId).toBeUndefined();
    expect(storedStudent!.courseId).toBeUndefined();
    expect(storedStudent!.branchId).toBeUndefined();
    expect(storedStudent!.graduationYear).toBeUndefined();
    expect((await InstituteStudent.findById(loose.id).lean())!.courseId).toBeUndefined();

    const read = await as(world.owner.token).get(`${world.base}/students/${student.id}`);
    expect(read.status).toBe(200);
    expect(read.body.data.student.batchId).toBeUndefined();
    expect(read.body.data.student.graduationYear).toBeUndefined();
  });

  it('[TC-QA5A-INST-006] mandatory fields stay mandatory on update (null name, firstName, batch courseId) and "" / out-of-range numbers are refused', async () => {
    const world = await createInstituteWorld();
    const course = await createCourse(world, { durationMonths: 12 });
    const batch = await createBatch(world, course.id, { capacity: 30 });
    const student = await createStudent(world, { graduationYear: 2027 });

    const refused: Array<[string, Record<string, unknown>, string]> = [
      [`courses/${course.id}`, { name: null }, 'name'],
      [`courses/${course.id}`, { durationMonths: '' }, 'durationMonths'],
      [`courses/${course.id}`, { durationMonths: 0 }, 'durationMonths'],
      [`batches/${batch.id}`, { courseId: null }, 'courseId'],
      [`batches/${batch.id}`, { capacity: '' }, 'capacity'],
      [`batches/${batch.id}`, { capacity: 0 }, 'capacity'],
      [`students/${student.id}`, { firstName: null }, 'firstName'],
      [`students/${student.id}`, { graduationYear: '' }, 'graduationYear'],
      [`students/${student.id}`, { graduationYear: 1800 }, 'graduationYear'],
      [`students/${student.id}`, { batchId: 'not-an-id' }, 'batchId'],
    ];
    for (const [path, body, field] of refused) {
      const res = await as(world.owner.token).put(`${world.base}/${path}`, body);
      expect({ path, body, status: res.status }).toEqual({ path, body, status: 400 });
      expect(fieldsOf(res)).toContain(field);
    }
    expect((await InstituteCourse.findById(course.id).lean())!.durationMonths).toBe(12);
    expect((await InstituteBatch.findById(batch.id).lean())!.capacity).toBe(30);
    expect((await InstituteStudent.findById(student.id).lean())!.graduationYear).toBe(2027);
  });

  it('[TC-QA5A-INST-007] a trainer cannot clear a student field (403) and nothing changes', async () => {
    const world = await createInstituteWorld();
    const student = await createStudent(world, { graduationYear: 2029 });
    const res = await as(world.trainer.token).put(`${world.base}/students/${student.id}`, { graduationYear: null });
    expect(res.status).toBe(403);
    expect((await InstituteStudent.findById(student.id).lean())!.graduationYear).toBe(2029);
  });
});

describe('QA-5 A-3 — interview templates: optional description, scope selections and interview settings can be cleared', () => {
  it('[TC-QA5A-INST-008] the template form payload (description null, course/batch null, interviewConfig null) is accepted on update and unsets the values', async () => {
    const world = await createInstituteWorld();
    const course = await createCourse(world);
    const batch = await createBatch(world, course.id);
    const { templateId, questionSetId } = await createTemplate(world, { batchId: batch.id });
    const configured = await as(world.owner.token).put(`${world.base}/interview-templates/${templateId}`, {
      description: 'Final placement drill',
      interviewConfig: { difficulty: 'advanced', language: 'en-IN', questionLimit: 8, style: 'technical' },
    });
    expect(configured.status).toBe(200);

    const cleared = await as(world.owner.token).put(`${world.base}/interview-templates/${templateId}`, {
      name: 'QA Placement Template',
      description: null,
      questionSetId,
      courseId: null,
      batchId: null,
      interviewConfig: null,
    });
    expect(cleared.status).toBe(200);
    const tpl = await InstituteInterviewTemplate.findById(templateId).lean();
    expect(tpl!.description).toBeUndefined();
    expect(tpl!.courseId).toBeUndefined();
    expect(tpl!.batchId).toBeUndefined();
    expect(tpl!.interviewConfig).toBeUndefined();
  });

  it('[TC-QA5A-INST-009] clearing one interview setting (questionLimit, difficulty) keeps the others, since interviewConfig is replaced as a whole', async () => {
    const world = await createInstituteWorld();
    const course = await createCourse(world);
    const { templateId } = await createTemplate(world, { courseId: course.id });
    expect((await as(world.owner.token).put(`${world.base}/interview-templates/${templateId}`, {
      interviewConfig: { difficulty: 'intermediate', language: 'en-IN', questionLimit: 5 },
    })).status).toBe(200);
    const res = await as(world.owner.token).put(`${world.base}/interview-templates/${templateId}`, {
      interviewConfig: { language: 'en-IN' },
    });
    expect(res.status).toBe(200);
    const tpl = await InstituteInterviewTemplate.findById(templateId).lean();
    expect(tpl!.interviewConfig).toMatchObject({ language: 'en-IN' });
    expect(tpl!.interviewConfig!.questionLimit).toBeUndefined();
    expect(tpl!.interviewConfig!.difficulty).toBeUndefined();
  });

  it('[TC-QA5A-INST-010] a new template with a blank description (sent as null by the form) is created; mandatory name/questionSetId and invalid settings are still refused', async () => {
    const world = await createInstituteWorld();
    const { questionSetId } = await createTemplate(world, {});
    const createRes = await as(world.owner.token).post(`${world.base}/interview-templates`, {
      name: 'No description',
      description: null,
      questionSetId,
      courseId: null,
      batchId: null,
      interviewConfig: null,
    });
    expect(createRes.status).toBe(201);
    expect((await InstituteInterviewTemplate.findById(createRes.body.data.template.id).lean())!.description).toBeUndefined();

    const templateId = createRes.body.data.template.id;
    const refused: Array<[Record<string, unknown>, string]> = [
      [{ name: null }, 'name'],
      [{ questionSetId: null }, 'questionSetId'],
      [{ interviewConfig: { questionLimit: 0 } }, 'interviewConfig.questionLimit'],
      [{ interviewConfig: { difficulty: 'impossible' } }, 'interviewConfig.difficulty'],
      [{ description: 42 }, 'description'],
    ];
    for (const [body, field] of refused) {
      const res = await as(world.owner.token).put(`${world.base}/interview-templates/${templateId}`, body);
      expect({ body, status: res.status }).toEqual({ body, status: 400 });
      expect(fieldsOf(res)).toContain(field);
    }
    expect((await as(world.owner.token).post(`${world.base}/interview-templates`, { name: 'x', questionSetId: null })).status).toBe(400);
  });
});

describe('QA-5 A-3 — students list search reaches every student of a roster larger than one page (QA-BL-292)', () => {
  it('[TC-QA5A-INST-011] with 130 active students, student #130 is not in the first page of 100 but is found by name, email or enrollment search, and filters assignments by studentId; search stays tenant-scoped', async () => {
    const world = await createInstituteWorld();
    const pad = (n: number) => String(n).padStart(3, '0');
    const base = Date.now();
    await InstituteStudent.insertMany(
      Array.from({ length: 130 }, (_, i) => ({
        organizationId: world.orgId,
        firstName: i + 1 === 130 ? 'Zara' : `Learner${pad(i + 1)}`,
        lastName: i + 1 === 130 ? 'Qureshi' : 'Sharma',
        email: `student${pad(i + 1)}@roster.qa.example.com`,
        enrollmentNumber: `ENR-${pad(i + 1)}`,
        // #130 is the oldest, so the newest-first first page never holds it.
        createdAt: new Date(base - (i + 1 === 130 ? 10_000_000 : i * 1000)),
      }))
    );
    const owner = as(world.owner.token);
    const firstPage = await owner.get(`${world.base}/students?status=active&limit=100`);
    expect(firstPage.status).toBe(200);
    expect(firstPage.body.data.pagination.total).toBe(130);
    expect(firstPage.body.data.students).toHaveLength(100);
    expect(firstPage.body.data.students.map((s: { firstName: string }) => s.firstName)).not.toContain('Zara');

    for (const term of ['qureshi', 'ZARA', 'student130@roster', 'ENR-130']) {
      const res = await owner.get(`${world.base}/students?search=${encodeURIComponent(term)}&status=active&limit=20`);
      expect({ term, status: res.status }).toEqual({ term, status: 200 });
      expect({ term, names: res.body.data.students.map((s: { firstName: string; lastName: string }) => `${s.firstName} ${s.lastName}`) }).toEqual({
        term,
        names: ['Zara Qureshi'],
      });
    }
    // A broad term pages: total says how many match, the page holds at most `limit`.
    const broad = await owner.get(`${world.base}/students?search=learner&status=active&limit=20`);
    expect(broad.body.data.pagination.total).toBe(129);
    expect(broad.body.data.students).toHaveLength(20);

    const zara = (await InstituteStudent.findOne({ organizationId: world.orgId, firstName: 'Zara' }).lean())!;
    const filtered = await owner.get(`${world.base}/interview-assignments?studentId=${zara._id.toString()}&page=1&limit=20`);
    expect(filtered.status).toBe(200);
    expect(filtered.body.data.assignments).toEqual([]);

    // Another institute's owner cannot find this roster's students through search.
    const other = await createInstituteWorld();
    const foreign = await as(other.owner.token).get(`${other.base}/students?search=qureshi`);
    expect(foreign.status).toBe(200);
    expect(foreign.body.data.students).toEqual([]);
    expect((await as(other.owner.token).get(`${world.base}/students?search=qureshi`)).status).toBe(403);
  });
});
