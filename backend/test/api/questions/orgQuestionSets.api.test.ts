/**
 * QA Phase 2, group D — organization-scoped question sets: /api/v1/organizations/:organizationId/question-sets/*.
 *
 * Proves CRUD with persisted state for every role that holds question-sets:manage (owner, admin, trainer), read-only
 * access for recruiters, no access for plain members, inactive members or outsiders, strict tenant scoping (another
 * organization's set id and the same user's personal sets are both invisible), the in-use delete guard against
 * interview templates, archived/suspended read-only behaviour and concurrent deletes.
 */
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createUserWithToken } from '../helpers/factories';
import QuestionSet from '../../../src/models/QuestionSet.model';
import Organization from '../../../src/models/Organization.model';
import InstituteInterviewTemplate from '../../../src/models/InstituteInterviewTemplate.model';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { inactiveStaff, orgWithStaff, OrgWithStaff, sampleQuestions, seedQuestionSet } from './fixtures';
import { InstituteInterviewTemplateStatus } from '../../../src/constants/instituteInterviewTemplate';

const base = (orgId: string) => `/api/v1/organizations/${orgId}/question-sets`;

let company: OrgWithStaff;
let institute: OrgWithStaff;
let otherCompany: OrgWithStaff;

beforeAll(async () => {
  company = await orgWithStaff(OrganizationType.COMPANY);
  institute = await orgWithStaff(OrganizationType.INSTITUTE);
  otherCompany = await orgWithStaff(OrganizationType.COMPANY);
});

describe('Organization question sets — create per role', () => {
  it('[TC-QSET-033] the company owner creates a set: 201 with detail; stored with the organization id from the route and the creator as userId', async () => {
    const res = await api()
      .post(base(company.orgId))
      .set(authHeader(company.owner.token))
      .send({ name: ' Hiring screen ', description: 'Round 1', questions: sampleQuestions, organizationId: otherCompany.orgId, userId: otherCompany.owner.user._id });
    expect(res.status).toBe(201);
    expect(res.body.data.questionSet).toMatchObject({ name: 'Hiring screen', description: 'Round 1', source: 'manual', totalQuestions: 3, questionsWithAnswers: 2 });
    const stored = await QuestionSet.findById(res.body.data.questionSet.id).lean();
    expect(stored!.organizationId!.toString()).toBe(company.orgId);
    expect(stored!.userId.toString()).toBe(company.owner.user._id.toString());
  });

  it.each([
    ['admin', 'admin'],
    ['trainer', 'trainer'],
  ] as const)('[TC-QSET-034] an institute %s (question-sets:manage) creates a set and it is attributed to them', async (_label, role) => {
    const actor = institute[role];
    const res = await api().post(base(institute.orgId)).set(authHeader(actor.token)).send({ name: `By ${role}`, questions: sampleQuestions.slice(0, 1) });
    expect(res.status).toBe(201);
    const stored = await QuestionSet.findById(res.body.data.questionSet.id).lean();
    expect(stored!.organizationId!.toString()).toBe(institute.orgId);
    expect(stored!.userId.toString()).toBe(actor.user._id.toString());
  });

  it('[TC-QSET-035] recruiter and member cannot create (403) and nothing is stored', async () => {
    const before = await QuestionSet.countDocuments({ organizationId: company.organization._id });
    for (const actor of [company.recruiter, company.member]) {
      const res = await api().post(base(company.orgId)).set(authHeader(actor.token)).send({ name: 'Denied', questions: sampleQuestions });
      expect(res.status).toBe(403);
    }
    expect(await QuestionSet.countDocuments({ organizationId: company.organization._id })).toBe(before);
  });

  it.each([
    ['missing name', { questions: sampleQuestions }, 'name'],
    ['empty questions', { name: 'x', questions: [] }, 'questions'],
    ['non-string questionText', { name: 'x', questions: [{ questionText: 7 }] }, 'questions[0].questionText'],
    ['description too long', { name: 'x', description: 'd'.repeat(501), questions: sampleQuestions }, 'description'],
  ])('[TC-QSET-036] rejects %s with 400 naming the field', async (_label, payload, field) => {
    const before = await QuestionSet.countDocuments({});
    const res = await api().post(base(company.orgId)).set(authHeader(company.admin.token)).send(payload);
    expect(res.status).toBe(400);
    expect((res.body.errors ?? []).map((e: { field: string }) => e.field)).toContain(field);
    expect(await QuestionSet.countDocuments({})).toBe(before);
  });
});

describe('Organization question sets — read, list and pagination', () => {
  it('[TC-QSET-037] recruiter (question-sets:view) lists and reads sets; member, inactive member and outsider are refused (403)', async () => {
    const set = await seedQuestionSet(company.owner.user._id, { organizationId: company.organization._id, name: 'Readable by recruiter' });
    const list = await api().get(base(company.orgId)).set(authHeader(company.recruiter.token));
    expect(list.status).toBe(200);
    expect(list.body.data.questionSets.map((s: { id: string }) => s.id)).toContain(set._id.toString());
    const one = await api().get(`${base(company.orgId)}/${set._id}`).set(authHeader(company.recruiter.token));
    expect(one.status).toBe(200);
    expect(one.body.data.questionSet.questions).toHaveLength(3);

    const inactive = await inactiveStaff(company.organization, OrganizationMemberRole.ADMIN);
    const outsider = await createUserWithToken({ label: 'qs-outsider' });
    for (const token of [company.member.token, inactive.token, outsider.token]) {
      expect((await api().get(base(company.orgId)).set(authHeader(token))).status).toBe(403);
    }
  });

  it('[TC-QSET-038] the list is scoped to the organization (no personal sets of the same user, no other organization\'s sets), newest update first, with exact pagination', async () => {
    const { organization, owner, orgId } = await orgWithStaff(OrganizationType.INSTITUTE);
    for (let i = 1; i <= 5; i++) {
      const s = await seedQuestionSet(owner.user._id, { organizationId: organization._id, name: `Org set ${i}` });
      await QuestionSet.updateOne({ _id: s._id }, { $set: { updatedAt: new Date(Date.UTC(2026, 1, i)) } }, { timestamps: false });
    }
    await seedQuestionSet(owner.user._id, { name: 'Personal of owner' });
    await seedQuestionSet(otherCompany.owner.user._id, { organizationId: otherCompany.organization._id, name: 'Other org' });

    const page = await api().get(`${base(orgId)}?page=2&limit=2`).set(authHeader(owner.token));
    expect(page.status).toBe(200);
    expect(page.body.data.pagination).toEqual({ page: 2, limit: 2, total: 5, pages: 3 });
    expect(page.body.data.questionSets.map((s: { name: string }) => s.name)).toEqual(['Org set 3', 'Org set 2']);
    expect(page.body.data.questionSets[0].questions).toBeUndefined();

    const all = await api().get(base(orgId)).set(authHeader(owner.token));
    expect(all.body.data.questionSets.map((s: { name: string }) => s.name)).toEqual(['Org set 5', 'Org set 4', 'Org set 3', 'Org set 2', 'Org set 1']);
    expect((await api().get(`${base(orgId)}?limit=101`).set(authHeader(owner.token))).status).toBe(400);
  });

  it('[TC-QSET-039] a personal set id is 404 through the organization route, even for its own creator', async () => {
    const personal = await seedQuestionSet(company.owner.user._id, { name: 'Owner personal' });
    expect((await api().get(`${base(company.orgId)}/${personal._id}`).set(authHeader(company.owner.token))).status).toBe(404);
    expect((await api().delete(`${base(company.orgId)}/${personal._id}`).set(authHeader(company.owner.token))).status).toBe(404);
    expect(await QuestionSet.findById(personal._id)).not.toBeNull();
  });
});

describe('Organization question sets — cross-tenant isolation', () => {
  it('[TC-QSET-040] organization B\'s owner cannot reach organization A\'s set through B\'s route (404 on read, update and delete) and A\'s set is unchanged', async () => {
    const set = await seedQuestionSet(company.owner.user._id, { organizationId: company.organization._id, name: 'A confidential' });
    const b = otherCompany.owner.token;
    expect((await api().get(`${base(otherCompany.orgId)}/${set._id}`).set(authHeader(b))).status).toBe(404);
    expect((await api().put(`${base(otherCompany.orgId)}/${set._id}`).set(authHeader(b)).send({ name: 'Stolen' })).status).toBe(404);
    expect((await api().delete(`${base(otherCompany.orgId)}/${set._id}`).set(authHeader(b))).status).toBe(404);
    const stored = await QuestionSet.findById(set._id).lean();
    expect(stored!.name).toBe('A confidential');
    expect(stored!.organizationId!.toString()).toBe(company.orgId);
  });

  it('[TC-QSET-041] organization B\'s owner using organization A\'s route is refused (403) for every operation', async () => {
    const set = await seedQuestionSet(company.owner.user._id, { organizationId: company.organization._id });
    const b = otherCompany.owner.token;
    const statuses = [
      (await api().get(base(company.orgId)).set(authHeader(b))).status,
      (await api().post(base(company.orgId)).set(authHeader(b)).send({ name: 'x', questions: sampleQuestions })).status,
      (await api().get(`${base(company.orgId)}/${set._id}`).set(authHeader(b))).status,
      (await api().put(`${base(company.orgId)}/${set._id}`).set(authHeader(b)).send({ name: 'x' })).status,
      (await api().delete(`${base(company.orgId)}/${set._id}`).set(authHeader(b))).status,
    ];
    expect(statuses).toEqual([403, 403, 403, 403, 403]);
    expect(await QuestionSet.findById(set._id)).not.toBeNull();
  });

  it('[TC-QSET-042] a super admin who is not a member has no access to an organization\'s sets (403)', async () => {
    const superAdmin = await createUserWithToken({ label: 'qs-superadmin', role: 'admin' });
    expect((await api().get(base(company.orgId)).set(authHeader(superAdmin.token))).status).toBe(403);
  });
});

describe('Organization question sets — update and delete', () => {
  it('[TC-QSET-043] a trainer updates name and replaces questions; recruiter update is 403 and leaves the set unchanged', async () => {
    const set = await seedQuestionSet(institute.owner.user._id, { organizationId: institute.organization._id, name: 'Draft' });
    const denied = await api().put(`${base(institute.orgId)}/${set._id}`).set(authHeader(institute.recruiter.token)).send({ name: 'Recruiter edit' });
    expect(denied.status).toBe(403);
    const res = await api()
      .put(`${base(institute.orgId)}/${set._id}`)
      .set(authHeader(institute.trainer.token))
      .send({ name: 'Final', questions: [{ questionText: 'Replacement question?' }] });
    expect(res.status).toBe(200);
    expect(res.body.data.questionSet).toMatchObject({ name: 'Final', totalQuestions: 1 });
    const stored = await QuestionSet.findById(set._id).lean();
    expect(stored!.name).toBe('Final');
    expect(stored!.questions).toEqual([{ questionText: 'Replacement question?' }]);
    expect(stored!.userId.toString()).toBe(institute.owner.user._id.toString());
  });

  it('[TC-QSET-044] deleting an unused set removes it (200, then 404); deleting a set referenced by an active or inactive template is 409 and nothing changes', async () => {
    const unused = await seedQuestionSet(institute.owner.user._id, { organizationId: institute.organization._id });
    const del = await api().delete(`${base(institute.orgId)}/${unused._id}`).set(authHeader(institute.admin.token));
    expect(del.status).toBe(200);
    expect(await QuestionSet.findById(unused._id)).toBeNull();
    expect((await api().get(`${base(institute.orgId)}/${unused._id}`).set(authHeader(institute.admin.token))).status).toBe(404);

    for (const status of [InstituteInterviewTemplateStatus.ACTIVE, InstituteInterviewTemplateStatus.INACTIVE]) {
      const used = await seedQuestionSet(institute.owner.user._id, { organizationId: institute.organization._id, name: `Used by ${status}` });
      await InstituteInterviewTemplate.create({ organizationId: institute.organization._id, name: `Tpl ${status}`, questionSetId: used._id, status });
      const blocked = await api().delete(`${base(institute.orgId)}/${used._id}`).set(authHeader(institute.admin.token));
      expect(blocked.status).toBe(409);
      expect(blocked.body.message).toBe('Question set is used by an interview template and cannot be deleted');
      expect(await QuestionSet.findById(used._id)).not.toBeNull();
    }
  });

  it('[TC-QSET-045] two parallel deletes of the same set: one 200, one 404, and the set is gone', async () => {
    const set = await seedQuestionSet(company.owner.user._id, { organizationId: company.organization._id });
    const url = `${base(company.orgId)}/${set._id}`;
    const responses = await Promise.all([api().delete(url).set(authHeader(company.owner.token)), api().delete(url).set(authHeader(company.admin.token))]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(await QuestionSet.findById(set._id)).toBeNull();
  });

  it('[TC-QSET-046] malformed ids are 400 and an unknown organization id is 404', async () => {
    expect((await api().get(`${base(company.orgId)}/not-an-id`).set(authHeader(company.owner.token))).status).toBe(400);
    expect((await api().get(base(new Types.ObjectId().toString())).set(authHeader(company.owner.token))).status).toBe(404);
  });
});

describe('Organization question sets — archived and suspended organizations are read-only', () => {
  it.each([
    [OrganizationStatus.ARCHIVED, 'Organization is archived'],
    [OrganizationStatus.SUSPENDED, 'Organization is suspended'],
  ])('[TC-QSET-047] %s organization: reads work, create/update/delete are 409 and the data is unchanged', async (status, message) => {
    const org = await orgWithStaff(OrganizationType.INSTITUTE);
    const set = await seedQuestionSet(org.owner.user._id, { organizationId: org.organization._id, name: 'Frozen' });
    await Organization.updateOne({ _id: org.organization._id }, { $set: { status } });

    expect((await api().get(base(org.orgId)).set(authHeader(org.owner.token))).status).toBe(200);
    const writes = [
      await api().post(base(org.orgId)).set(authHeader(org.owner.token)).send({ name: 'New', questions: sampleQuestions }),
      await api().put(`${base(org.orgId)}/${set._id}`).set(authHeader(org.owner.token)).send({ name: 'Changed' }),
      await api().delete(`${base(org.orgId)}/${set._id}`).set(authHeader(org.owner.token)),
    ];
    expect(writes.map((r) => r.status)).toEqual([409, 409, 409]);
    expect(writes.map((r) => r.body.message)).toEqual([message, message, message]);
    const stored = await QuestionSet.find({ organizationId: org.organization._id }).lean();
    expect(stored.map((s) => s.name)).toEqual(['Frozen']);
  });
});
