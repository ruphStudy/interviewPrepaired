/**
 * QA-6B pagination regression (QA-BL-391 follow-up, module QA): every skip/limit list that sorted on one timestamp
 * alone now adds a unique `_id` tie-breaker in the same direction, and the legacy GET /api/v1/users list (no sort at
 * all) sorts { createdAt: -1, _id: -1 }. Without a tie-breaker MongoDB gives no stable order for equal sort keys
 * across skip/limit queries, so rows created together could repeat on one page and be missing from the next.
 *
 * Each case creates rows through the API or models, then forces ONE identical value for the list's sort key directly
 * in the collection (bypassing Mongoose timestamps) so the tie is guaranteed, then reads every page several times.
 * Every row must appear exactly once, in `_id`-descending order, identically on every read.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Model, Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createOrganization, createUser, tokenFor, addMember } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import { as, createBranch, createCourse, createInstituteWorld, createStudent, createTemplate, InstituteWorld, Json } from '../institute/fixtures';
import InstituteBranch from '../../../src/models/InstituteBranch.model';
import InstituteCourse from '../../../src/models/InstituteCourse.model';
import InstituteStudent from '../../../src/models/InstituteStudent.model';
import InstituteInterviewTemplate from '../../../src/models/InstituteInterviewTemplate.model';
import QuestionSet from '../../../src/models/QuestionSet.model';
import OrganizationInvitation from '../../../src/models/OrganizationInvitation.model';
import OrganizationMember from '../../../src/models/OrganizationMember.model';
import Organization from '../../../src/models/Organization.model';
import { User } from '../../../src/models/user.model';
import Interview from '../../../src/models/interview.model';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';

const SAME_INSTANT = new Date('2026-12-01T10:00:00.000Z');
const READS = 4;

const rowId = (row: Json): string => String(row.id ?? row._id ?? row.membershipId);

/** Forces one identical value for the given sort fields on every matching row (direct driver write, no timestamps). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function tie(model: Model<any>, filter: Json, fields: string[]): Promise<string[]> {
  const set: Json = {};
  for (const f of fields) set[f] = SAME_INSTANT;
  await model.collection.updateMany(filter, { $set: set });
  const docs = await model.collection.find(filter, { projection: { _id: 1 } }).toArray();
  return docs.map((d) => (d._id as Types.ObjectId).toString()).sort().reverse();
}

/**
 * Reads every page `READS` times and asserts each read returns exactly `expectedDesc` (all rows, once, `_id` desc).
 * `pick` extracts the row array from the response body.
 */
async function expectStablePages(token: string, url: (page: number, limit: number) => string, pick: (body: Json) => Json[], expectedDesc: string[], limit = 3): Promise<void> {
  const pages = Math.ceil(expectedDesc.length / limit);
  for (let r = 0; r < READS; r += 1) {
    const seen: string[] = [];
    for (let page = 1; page <= pages; page += 1) {
      const res = await api().get(url(page, limit)).set(authHeader(token));
      expect(res.status).toBe(200);
      seen.push(...pick(res.body).map(rowId));
    }
    expect(new Set(seen).size).toBe(expectedDesc.length);
    expect(seen).toEqual(expectedDesc);
  }
}

describe('QA-6B deterministic pagination — institute lists', () => {
  let world: InstituteWorld;
  let mail: EmailSink;

  beforeAll(async () => {
    mail = captureEmails();
    world = await createInstituteWorld();
  });
  afterAll(() => mail.restore());

  it('[TC-QA6B-PAGI-001] institute branches sharing one createdAt appear exactly once across pages in _id-descending order', async () => {
    for (let i = 0; i < 7; i += 1) await createBranch(world, { name: `Branch ${i}` });
    const expected = await tie(InstituteBranch, { organizationId: world.organization._id }, ['createdAt', 'updatedAt']);
    await expectStablePages(world.owner.token, (p, l) => `${world.base}/branches?page=${p}&limit=${l}`, (b) => b.data.branches, expected);
  });

  it('[TC-QA6B-PAGI-002] institute courses sharing one createdAt appear exactly once across pages in _id-descending order', async () => {
    for (let i = 0; i < 7; i += 1) await createCourse(world, { name: `Course ${i}` });
    const expected = await tie(InstituteCourse, { organizationId: world.organization._id }, ['createdAt', 'updatedAt']);
    await expectStablePages(world.owner.token, (p, l) => `${world.base}/courses?page=${p}&limit=${l}`, (b) => b.data.courses, expected);
  });

  it('[TC-QA6B-PAGI-003] institute students sharing one createdAt appear exactly once across pages in _id-descending order', async () => {
    for (let i = 0; i < 8; i += 1) await createStudent(world, { firstName: `Stu${i}` });
    const expected = await tie(InstituteStudent, { organizationId: world.organization._id }, ['createdAt', 'updatedAt']);
    await expectStablePages(world.owner.token, (p, l) => `${world.base}/students?page=${p}&limit=${l}`, (b) => b.data.students, expected);
  });

  it('[TC-QA6B-PAGI-004] institute interview templates and organization question sets sharing one timestamp page deterministically', async () => {
    const course = await createCourse(world, { name: 'Template course' });
    for (let i = 0; i < 5; i += 1) await createTemplate(world, { courseId: course.id as string }, { name: `Template ${i}` });
    const templates = await tie(InstituteInterviewTemplate, { organizationId: world.organization._id }, ['createdAt', 'updatedAt']);
    await expectStablePages(world.owner.token, (p, l) => `${world.base}/interview-templates?page=${p}&limit=${l}`, (b) => b.data.templates, templates, 2);

    const sets = await tie(QuestionSet, { organizationId: world.organization._id }, ['createdAt', 'updatedAt']);
    expect(sets.length).toBeGreaterThanOrEqual(5);
    await expectStablePages(world.owner.token, (p, l) => `${world.base}/question-sets?page=${p}&limit=${l}`, (b) => b.data.questionSets, sets, 2);
  });
});

describe('QA-6B deterministic pagination — organization lists', () => {
  let mail: EmailSink;
  beforeEach(() => {
    mail = captureEmails();
  });
  afterEach(() => mail.restore());

  it('[TC-QA6B-PAGI-010] organization invitations sharing one createdAt appear exactly once across pages in _id-descending order', async () => {
    const { organization, owner } = await createOrganization();
    const token = await tokenFor(owner);
    const base = `/api/v1/organizations/${organization._id}`;
    for (let i = 0; i < 7; i += 1) {
      const res = await as(token).post(`${base}/invitations`, { email: `pagi-inv-${i}@qa.example.com`, role: 'member' });
      expect(res.status).toBe(201);
    }
    const expected = await tie(OrganizationInvitation, { organizationId: organization._id }, ['createdAt', 'updatedAt']);
    await expectStablePages(token, (p, l) => `${base}/invitations?page=${p}&limit=${l}`, (b) => b.data.invitations, expected);
  });

  it('[TC-QA6B-PAGI-011] organization members sharing one joinedAt appear exactly once across pages in _id-descending order', async () => {
    const { organization, owner } = await createOrganization();
    const token = await tokenFor(owner);
    for (let i = 0; i < 7; i += 1) await addMember(organization, await createUser({ label: `pagi-mem-${i}` }), OrganizationMemberRole.MEMBER);
    const expected = await tie(OrganizationMember, { organizationId: organization._id }, ['joinedAt', 'createdAt', 'updatedAt']);
    await expectStablePages(token, (p, l) => `/api/v1/organizations/${organization._id}/members?page=${p}&limit=${l}`, (b) => b.data.members, expected);
  });

  it('[TC-QA6B-PAGI-012] a user\'s organizations sharing one updatedAt appear exactly once across pages in _id-descending order', async () => {
    const owner = await createUser({ label: 'pagi-multi-owner' });
    for (let i = 0; i < 7; i += 1) await createOrganization({ owner });
    const expected = await tie(Organization, { ownerUserId: owner._id }, ['createdAt', 'updatedAt']);
    await expectStablePages(await tokenFor(owner), (p, l) => `/api/v1/organizations?page=${p}&limit=${l}`, (b) => b.data.organizations, expected);
  });
});

describe('QA-6B deterministic pagination — personal and platform-admin lists', () => {
  it('[TC-QA6B-PAGI-020] personal question sets sharing one updatedAt appear exactly once across pages in _id-descending order', async () => {
    const user = await createUser({ label: 'pagi-qs' });
    const token = await tokenFor(user);
    for (let i = 0; i < 7; i += 1) {
      const res = await as(token).post('/api/v1/question-sets', { name: `Personal set ${i}`, questions: [{ questionText: 'Explain closures in JavaScript.' }] });
      expect(res.status).toBe(201);
    }
    const expected = await tie(QuestionSet, { userId: user._id }, ['createdAt', 'updatedAt']);
    expect(expected).toHaveLength(7);
    await expectStablePages(token, (p, l) => `/api/v1/question-sets?page=${p}&limit=${l}`, (b) => b.data.questionSets, expected);
  });

  it('[TC-QA6B-PAGI-021] the legacy GET /api/v1/users list (previously unsorted) and the admin user list page deterministically on equal createdAt', async () => {
    const admin = await createUser({ label: 'pagi-admin', role: 'admin' });
    for (let i = 0; i < 6; i += 1) await createUser({ label: `pagi-user-${i}` });
    const expected = await tie(User, {}, ['createdAt', 'updatedAt']);
    const token = await tokenFor(admin);
    await expectStablePages(token, (p, l) => `/api/v1/users?page=${p}&limit=${l}`, (b) => b.data, expected);
    await expectStablePages(token, (p, l) => `/api/v1/admin/users?page=${p}&limit=${l}`, (b) => b.data.users, expected);
  });

  it('[TC-QA6B-PAGI-022] the admin interview list (getAllInterviews) pages deterministically on equal createdAt', async () => {
    const admin = await createUser({ label: 'pagi-admin-int', role: 'admin' });
    const owner = await createUser({ label: 'pagi-int-owner' });
    const rows = Array.from({ length: 7 }, (_, i) => ({
      _id: new Types.ObjectId(),
      userId: owner._id,
      topic: `Pagination topic ${i}`,
      difficulty: 'medium',
      status: 'completed',
      totalQuestions: 1,
      currentQuestion: 1,
      questions: [],
      createdAt: SAME_INSTANT,
      updatedAt: SAME_INSTANT,
    }));
    await Interview.collection.insertMany(rows);
    const expected = rows.map((r) => r._id.toString()).sort().reverse();
    await expectStablePages(await tokenFor(admin), (p, l) => `/api/v1/admin/interviews?page=${p}&limit=${l}`, (b) => b.data.interviews, expected);
  });
});
