/**
 * QA Phase 2, group D — institute interview templates: /api/v1/organizations/:organizationId/interview-templates/*.
 *
 * A template references an existing organization-scoped question set by id (never copies questions) plus optional
 * course/batch scoping and an interview configuration. Proves CRUD with persisted state per role, institute-only
 * behaviour, reference validation (personal, foreign and missing sets/courses/batches), course/batch consistency,
 * filters and pagination, soft delete (deactivation) and archived read-only behaviour.
 */
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader } from '../helpers/factories';
import InstituteInterviewTemplate from '../../../src/models/InstituteInterviewTemplate.model';
import InstituteCourse from '../../../src/models/InstituteCourse.model';
import InstituteBatch from '../../../src/models/InstituteBatch.model';
import QuestionSet from '../../../src/models/QuestionSet.model';
import Organization from '../../../src/models/Organization.model';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { orgWithStaff, OrgWithStaff, seedQuestionSet } from './fixtures';

const base = (orgId: string) => `/api/v1/organizations/${orgId}/interview-templates`;

let inst: OrgWithStaff;
let otherInst: OrgWithStaff;
let setId: string;
let otherSetId: string;
let courseId: string;
let batchId: string;
let otherCourseId: string;

async function courseAndBatch(org: OrgWithStaff, name: string) {
  const course = await InstituteCourse.create({ organizationId: org.organization._id, name: `${name} course` });
  const batch = await InstituteBatch.create({ organizationId: org.organization._id, courseId: course._id, name: `${name} batch` });
  return { course, batch };
}

beforeAll(async () => {
  inst = await orgWithStaff(OrganizationType.INSTITUTE);
  otherInst = await orgWithStaff(OrganizationType.INSTITUTE);
  setId = (await seedQuestionSet(inst.owner.user._id, { organizationId: inst.organization._id, name: 'Placement set' }))._id.toString();
  otherSetId = (await seedQuestionSet(otherInst.owner.user._id, { organizationId: otherInst.organization._id }))._id.toString();
  const cb = await courseAndBatch(inst, 'Java');
  courseId = cb.course._id.toString();
  batchId = cb.batch._id.toString();
  otherCourseId = (await courseAndBatch(otherInst, 'Other')).course._id.toString();
});

const seedTemplate = (fields: Record<string, unknown> = {}) =>
  InstituteInterviewTemplate.create({ organizationId: inst.organization._id, name: 'Seeded template', questionSetId: setId, ...fields });

describe('Interview templates — create', () => {
  it('[TC-TPL-001] the owner creates a template: 201 with the set reference (id, name, count — never the questions), course derived from the batch, config persisted', async () => {
    const res = await api()
      .post(base(inst.orgId))
      .set(authHeader(inst.owner.token))
      .send({
        name: ' Mock round 1 ',
        description: 'Placement prep',
        questionSetId: setId,
        batchId,
        interviewConfig: { difficulty: 'intermediate', style: ' technical ', language: 'en-IN', questionLimit: 3 },
      });
    expect(res.status).toBe(201);
    expect(res.body.data.template).toMatchObject({
      name: 'Mock round 1',
      description: 'Placement prep',
      questionSetId: setId,
      questionSet: { id: setId, name: 'Placement set', questionCount: 3 },
      courseId,
      batchId,
      interviewConfig: { difficulty: 'intermediate', style: 'technical', language: 'en-IN', questionLimit: 3 },
      status: 'active',
      organizationId: inst.orgId,
    });
    expect(JSON.stringify(res.body)).not.toContain('referenceAnswer');
    const stored = await InstituteInterviewTemplate.findById(res.body.data.template.id).lean();
    expect(stored!.organizationId.toString()).toBe(inst.orgId);
    expect(stored!.courseId!.toString()).toBe(courseId);
    expect(stored!.questionSetId.toString()).toBe(setId);
  });

  it('[TC-TPL-002] admin and trainer can create; recruiter and member are refused (403) and nothing is stored', async () => {
    for (const actor of [inst.admin, inst.trainer]) {
      expect((await api().post(base(inst.orgId)).set(authHeader(actor.token)).send({ name: 'By staff', questionSetId: setId })).status).toBe(201);
    }
    const before = await InstituteInterviewTemplate.countDocuments({ organizationId: inst.organization._id });
    for (const actor of [inst.recruiter, inst.member]) {
      expect((await api().post(base(inst.orgId)).set(authHeader(actor.token)).send({ name: 'Denied', questionSetId: setId })).status).toBe(403);
    }
    expect(await InstituteInterviewTemplate.countDocuments({ organizationId: inst.organization._id })).toBe(before);
  });

  it('[TC-TPL-003] a personal set, another institute\'s set and a missing set are all 404 "Question set not found" (no existence oracle)', async () => {
    const personal = await seedQuestionSet(inst.owner.user._id, { name: 'Owner personal' });
    for (const id of [personal._id.toString(), otherSetId, new Types.ObjectId().toString()]) {
      const res = await api().post(base(inst.orgId)).set(authHeader(inst.owner.token)).send({ name: 'Bad ref', questionSetId: id });
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('Question set not found');
    }
    expect(await InstituteInterviewTemplate.countDocuments({ name: 'Bad ref' })).toBe(0);
  });

  it('[TC-TPL-004] course/batch rules: another institute\'s course is 404; a course that does not match the batch is 400; a course alone is accepted', async () => {
    const foreign = await api().post(base(inst.orgId)).set(authHeader(inst.owner.token)).send({ name: 'Foreign course', questionSetId: setId, courseId: otherCourseId });
    expect(foreign.status).toBe(404);
    expect(foreign.body.message).toBe('Course not found');

    const second = await InstituteCourse.create({ organizationId: inst.organization._id, name: 'Python course' });
    const mismatch = await api()
      .post(base(inst.orgId))
      .set(authHeader(inst.owner.token))
      .send({ name: 'Mismatch', questionSetId: setId, courseId: second._id.toString(), batchId });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.message).toBe("courseId does not match the selected batch's course");

    const courseOnly = await api().post(base(inst.orgId)).set(authHeader(inst.owner.token)).send({ name: 'Course only', questionSetId: setId, courseId: second._id.toString() });
    expect(courseOnly.status).toBe(201);
    expect(courseOnly.body.data.template).toMatchObject({ courseId: second._id.toString() });
    expect(courseOnly.body.data.template.batchId).toBeUndefined();
  });

  it.each([
    ['missing name', { questionSetId: 'SET' }, 'name'],
    ['missing questionSetId', { name: 'x' }, 'questionSetId'],
    ['status supplied', { name: 'x', questionSetId: 'SET', status: 'inactive' }, 'status'],
    ['organizationId supplied', { name: 'x', questionSetId: 'SET', organizationId: 'ORG' }, 'organizationId'],
    ['questionLimit 51', { name: 'x', questionSetId: 'SET', interviewConfig: { questionLimit: 51 } }, 'interviewConfig.questionLimit'],
    ['unknown difficulty', { name: 'x', questionSetId: 'SET', interviewConfig: { difficulty: 'impossible' } }, 'interviewConfig.difficulty'],
    ['unsupported language', { name: 'x', questionSetId: 'SET', interviewConfig: { language: 'xx' } }, 'interviewConfig.language'],
    ['name over 150 characters', { name: 'n'.repeat(151), questionSetId: 'SET' }, 'name'],
  ])('[TC-TPL-005] rejects %s with 400 naming the field', async (_label, raw, field) => {
    const payload = JSON.parse(JSON.stringify(raw).replace('"SET"', `"${setId}"`).replace('"ORG"', `"${otherInst.orgId}"`));
    const before = await InstituteInterviewTemplate.countDocuments({});
    const res = await api().post(base(inst.orgId)).set(authHeader(inst.owner.token)).send(payload);
    expect(res.status).toBe(400);
    expect((res.body.errors ?? []).map((e: { field: string }) => e.field)).toContain(field);
    expect(await InstituteInterviewTemplate.countDocuments({})).toBe(before);
  });

  it('[TC-TPL-006] templates are institute-only: a company organization gets 400 on list and create', async () => {
    const company = await orgWithStaff(OrganizationType.COMPANY);
    const companySet = await seedQuestionSet(company.owner.user._id, { organizationId: company.organization._id });
    const list = await api().get(base(company.orgId)).set(authHeader(company.owner.token));
    const create = await api().post(base(company.orgId)).set(authHeader(company.owner.token)).send({ name: 'x', questionSetId: companySet._id.toString() });
    expect([list.status, create.status]).toEqual([400, 400]);
    expect(create.body.message).toBe('This organization is not an institute');
    expect(await InstituteInterviewTemplate.countDocuments({ organizationId: company.organization._id })).toBe(0);
  });
});

describe('Interview templates — read, filters and pagination', () => {
  it('[TC-TPL-007] list filters by status, course and batch, newest first, with exact pagination totals', async () => {
    const org = await orgWithStaff(OrganizationType.INSTITUTE);
    const set = await seedQuestionSet(org.owner.user._id, { organizationId: org.organization._id });
    const { course, batch } = await courseAndBatch(org, 'Filter');
    const make = (name: string, day: number, extra: Record<string, unknown> = {}) =>
      InstituteInterviewTemplate.create({ organizationId: org.organization._id, name, questionSetId: set._id, createdAt: new Date(Date.UTC(2026, 2, day)), ...extra });
    await make('T1', 1);
    await make('T2', 2, { courseId: course._id });
    await make('T3', 3, { courseId: course._id, batchId: batch._id });
    await make('T4', 4, { status: 'inactive' });

    const names = (res: { body: { data: { templates: Array<{ name: string }> } } }) => res.body.data.templates.map((t) => t.name);
    const all = await api().get(base(org.orgId)).set(authHeader(org.trainer.token));
    expect(all.status).toBe(200);
    expect(names(all)).toEqual(['T4', 'T3', 'T2', 'T1']);
    expect(all.body.data.templates[0].questionSet).toMatchObject({ id: set._id.toString(), questionCount: 3 });

    expect(names(await api().get(`${base(org.orgId)}?status=inactive`).set(authHeader(org.trainer.token)))).toEqual(['T4']);
    expect(names(await api().get(`${base(org.orgId)}?courseId=${course._id}`).set(authHeader(org.trainer.token)))).toEqual(['T3', 'T2']);
    expect(names(await api().get(`${base(org.orgId)}?batchId=${batch._id}`).set(authHeader(org.trainer.token)))).toEqual(['T3']);

    const page = await api().get(`${base(org.orgId)}?page=2&limit=3`).set(authHeader(org.recruiter.token));
    expect(page.body.data.pagination).toEqual({ page: 2, limit: 3, total: 4, pages: 2 });
    expect(names(page)).toEqual(['T1']);
    expect((await api().get(`${base(org.orgId)}?status=deleted`).set(authHeader(org.trainer.token))).status).toBe(400);
  });

  it('[TC-TPL-008] GET by id returns the detail to a recruiter; member is 403; another institute\'s template id is 404; malformed id is 400', async () => {
    const tpl = await seedTemplate({ name: 'Readable' });
    const ok = await api().get(`${base(inst.orgId)}/${tpl._id}`).set(authHeader(inst.recruiter.token));
    expect(ok.status).toBe(200);
    expect(ok.body.data.template).toMatchObject({ id: tpl._id.toString(), name: 'Readable', questionSet: { id: setId } });
    expect((await api().get(`${base(inst.orgId)}/${tpl._id}`).set(authHeader(inst.member.token))).status).toBe(403);
    expect((await api().get(`${base(otherInst.orgId)}/${tpl._id}`).set(authHeader(otherInst.owner.token))).status).toBe(404);
    expect((await api().get(`${base(inst.orgId)}/xyz`).set(authHeader(inst.owner.token))).status).toBe(400);
  });

  it('[TC-TPL-009] a template references the set live: editing the set\'s questions changes the template\'s reported question count', async () => {
    const set = await seedQuestionSet(inst.owner.user._id, { organizationId: inst.organization._id, name: 'Live ref' });
    const tpl = await seedTemplate({ questionSetId: set._id, name: 'Live' });
    const edit = await api()
      .put(`/api/v1/organizations/${inst.orgId}/question-sets/${set._id}`)
      .set(authHeader(inst.trainer.token))
      .send({ questions: [{ questionText: 'Only one now?' }] });
    expect(edit.status).toBe(200);
    const read = await api().get(`${base(inst.orgId)}/${tpl._id}`).set(authHeader(inst.trainer.token));
    expect(read.body.data.template.questionSet).toEqual({ id: set._id.toString(), name: 'Live ref', questionCount: 1 });
  });
});

describe('Interview templates — update and delete', () => {
  it('[TC-TPL-010] update merges supplied fields: rename, switch question set, clear course with null, replace config; unchanged fields survive', async () => {
    const tpl = await seedTemplate({ name: 'Before', description: 'Keep me', courseId, interviewConfig: { difficulty: 'beginner', questionLimit: 2 } });
    const newSet = await seedQuestionSet(inst.owner.user._id, { organizationId: inst.organization._id, name: 'Second set', questions: [{ questionText: 'Q?' }] });
    const res = await api()
      .put(`${base(inst.orgId)}/${tpl._id}`)
      .set(authHeader(inst.trainer.token))
      .send({ name: 'After', questionSetId: newSet._id.toString(), courseId: null, interviewConfig: { difficulty: 'advanced' } });
    expect(res.status).toBe(200);
    expect(res.body.data.template).toMatchObject({ name: 'After', description: 'Keep me', questionSet: { id: newSet._id.toString(), questionCount: 1 }, interviewConfig: { difficulty: 'advanced' } });
    const stored = await InstituteInterviewTemplate.findById(tpl._id).lean();
    expect(stored!.courseId).toBeUndefined();
    expect(stored!.interviewConfig!.questionLimit).toBeUndefined();
    expect(stored!.questionSetId.toString()).toBe(newSet._id.toString());
  });

  it('[TC-TPL-011] update rejects an empty body, unknown fields, a status change and a foreign question set; the template is unchanged', async () => {
    const tpl = await seedTemplate({ name: 'Stable' });
    const url = `${base(inst.orgId)}/${tpl._id}`;
    const responses = [
      await api().put(url).set(authHeader(inst.owner.token)).send({}),
      await api().put(url).set(authHeader(inst.owner.token)).send({ name: 'x', ownerNote: 'nope' }),
      await api().put(url).set(authHeader(inst.owner.token)).send({ status: 'inactive' }),
      await api().put(url).set(authHeader(inst.owner.token)).send({ questionSetId: otherSetId }),
    ];
    expect(responses.map((r) => r.status)).toEqual([400, 400, 400, 404]);
    const stored = await InstituteInterviewTemplate.findById(tpl._id).lean();
    expect(stored!.name).toBe('Stable');
    expect(stored!.status).toBe('active');
    expect(stored!.questionSetId.toString()).toBe(setId);
  });

  it('[TC-TPL-012] cross-tenant: another institute\'s owner cannot update or delete the template through their own route (404), and it is unchanged', async () => {
    const tpl = await seedTemplate({ name: 'Mine' });
    expect((await api().put(`${base(otherInst.orgId)}/${tpl._id}`).set(authHeader(otherInst.owner.token)).send({ name: 'Theirs' })).status).toBe(404);
    expect((await api().delete(`${base(otherInst.orgId)}/${tpl._id}`).set(authHeader(otherInst.owner.token))).status).toBe(404);
    const stored = await InstituteInterviewTemplate.findById(tpl._id).lean();
    expect(stored!.name).toBe('Mine');
    expect(stored!.status).toBe('active');
  });

  it('[TC-TPL-013] DELETE deactivates (soft): 200, record kept as inactive, a repeat DELETE is idempotent, and the set stays protected from deletion', async () => {
    const set = await seedQuestionSet(inst.owner.user._id, { organizationId: inst.organization._id, name: 'Protected' });
    const tpl = await seedTemplate({ questionSetId: set._id, name: 'To deactivate' });
    const first = await api().delete(`${base(inst.orgId)}/${tpl._id}`).set(authHeader(inst.admin.token));
    const second = await api().delete(`${base(inst.orgId)}/${tpl._id}`).set(authHeader(inst.admin.token));
    expect([first.status, second.status]).toEqual([200, 200]);
    const stored = await InstituteInterviewTemplate.findById(tpl._id).lean();
    expect(stored!.status).toBe('inactive');
    const read = await api().get(`${base(inst.orgId)}/${tpl._id}`).set(authHeader(inst.admin.token));
    expect(read.body.data.template.status).toBe('inactive');
    expect((await api().delete(`/api/v1/organizations/${inst.orgId}/question-sets/${set._id}`).set(authHeader(inst.admin.token))).status).toBe(409);
    expect(await QuestionSet.findById(set._id)).not.toBeNull();
  });

  it('[TC-TPL-014] recruiter cannot update or delete (403)', async () => {
    const tpl = await seedTemplate({ name: 'Recruiter target' });
    expect((await api().put(`${base(inst.orgId)}/${tpl._id}`).set(authHeader(inst.recruiter.token)).send({ name: 'x' })).status).toBe(403);
    expect((await api().delete(`${base(inst.orgId)}/${tpl._id}`).set(authHeader(inst.recruiter.token))).status).toBe(403);
    expect((await InstituteInterviewTemplate.findById(tpl._id).lean())!.status).toBe('active');
  });

  it('[TC-TPL-015] two identical creates in parallel produce two independent templates (names are not unique)', async () => {
    const payload = { name: 'Twin', questionSetId: setId };
    const [a, b] = await Promise.all([
      api().post(base(inst.orgId)).set(authHeader(inst.owner.token)).send(payload),
      api().post(base(inst.orgId)).set(authHeader(inst.admin.token)).send(payload),
    ]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(await InstituteInterviewTemplate.countDocuments({ organizationId: inst.organization._id, name: 'Twin' })).toBe(2);
  });
});

describe('Interview templates — archived institute is read-only', () => {
  it('[TC-TPL-016] archived institute: list works, create/update/delete are 409 and nothing changes', async () => {
    const org = await orgWithStaff(OrganizationType.INSTITUTE);
    const set = await seedQuestionSet(org.owner.user._id, { organizationId: org.organization._id });
    const tpl = await InstituteInterviewTemplate.create({ organizationId: org.organization._id, name: 'Frozen', questionSetId: set._id });
    await Organization.updateOne({ _id: org.organization._id }, { $set: { status: OrganizationStatus.ARCHIVED } });
    expect((await api().get(base(org.orgId)).set(authHeader(org.owner.token))).status).toBe(200);
    const writes = [
      await api().post(base(org.orgId)).set(authHeader(org.owner.token)).send({ name: 'x', questionSetId: set._id.toString() }),
      await api().put(`${base(org.orgId)}/${tpl._id}`).set(authHeader(org.owner.token)).send({ name: 'y' }),
      await api().delete(`${base(org.orgId)}/${tpl._id}`).set(authHeader(org.owner.token)),
    ];
    expect(writes.map((r) => r.status)).toEqual([409, 409, 409]);
    const stored = await InstituteInterviewTemplate.find({ organizationId: org.organization._id }).lean();
    expect(stored.map((t) => [t.name, t.status])).toEqual([['Frozen', 'active']]);
  });
});
