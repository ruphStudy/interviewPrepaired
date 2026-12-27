/**
 * QA Phase 2, group D — employer coding questions and their test cases:
 * /api/v1/organizations/:organizationId/coding-questions/* (company organizations only).
 *
 * Proves the draft -> ready -> archived lifecycle (ready requires at least one active hidden test case; a ready or
 * archived question and its test cases are immutable), normalization and validation, filters, per-role permissions
 * (interviews:manage to write, organization:view to read), cross-tenant isolation and archived read-only behaviour.
 * No code is executed here; execution is covered in codingExecution.api.test.ts.
 */
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader } from '../helpers/factories';
import EmployerJob from '../../../src/models/EmployerJob.model';
import EmployerCodingQuestion from '../../../src/models/EmployerCodingQuestion.model';
import EmployerCodingTestCase from '../../../src/models/EmployerCodingTestCase.model';
import Organization from '../../../src/models/Organization.model';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { orgWithStaff, OrgWithStaff, seedCodingQuestion } from './fixtures';

const base = (orgId: string) => `/api/v1/organizations/${orgId}/coding-questions`;

let acme: OrgWithStaff;
let rival: OrgWithStaff;
let jobId: string;
let rivalJobId: string;

const validQuestion = () => ({
  jobId,
  title: '  Two sum  ',
  description: 'Return indices of two numbers adding up to target.',
  difficulty: 'medium',
  supportedLanguages: ['javascript', 'python', 'JavaScript', 'javascript'],
  timeLimitMs: 2000,
  memoryLimitMb: 256,
});

beforeAll(async () => {
  acme = await orgWithStaff(OrganizationType.COMPANY);
  rival = await orgWithStaff(OrganizationType.COMPANY);
  jobId = (await EmployerJob.create({ organizationId: acme.organization._id, title: 'Backend Engineer', createdByMembershipId: acme.owner.member._id }))._id.toString();
  rivalJobId = (await EmployerJob.create({ organizationId: rival.organization._id, title: 'Rival role', createdByMembershipId: rival.owner.member._id }))._id.toString();
});

const draft = () => seedCodingQuestion(acme.organization, acme.owner.member, new Types.ObjectId(jobId), { status: 'draft', testCases: [] });

describe('Coding questions — create', () => {
  it('[TC-CODE-001] the owner creates a draft: 201 with normalized fields; stored with the organization, job and creating membership', async () => {
    const res = await api()
      .post(base(acme.orgId))
      .set(authHeader(acme.owner.token))
      .send({ ...validQuestion(), constraints: ['n <= 10^5', 'N <= 10^5', ' '], skills: ['arrays', 'Arrays'] });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      title: 'Two sum',
      status: 'draft',
      difficulty: 'medium',
      supportedLanguages: ['javascript', 'python'],
      constraints: ['n <= 10^5'],
      skills: ['arrays'],
      timeLimitMs: 2000,
      memoryLimitMb: 256,
      jobId,
      questionVersion: 'coding-question-v1',
    });
    const stored = await EmployerCodingQuestion.findById(res.body.data.id).lean();
    expect(stored!.organizationId.toString()).toBe(acme.orgId);
    expect(stored!.createdByMembershipId.toString()).toBe(acme.owner.member._id.toString());
  });

  it('[TC-CODE-002] admin and recruiter (interviews:manage) can create; member is refused (403)', async () => {
    for (const actor of [acme.admin, acme.recruiter]) {
      expect((await api().post(base(acme.orgId)).set(authHeader(actor.token)).send(validQuestion())).status).toBe(201);
    }
    const before = await EmployerCodingQuestion.countDocuments({ organizationId: acme.organization._id });
    expect((await api().post(base(acme.orgId)).set(authHeader(acme.member.token)).send(validQuestion())).status).toBe(403);
    expect(await EmployerCodingQuestion.countDocuments({ organizationId: acme.organization._id })).toBe(before);
  });

  it('[TC-CODE-003] starter code is kept only for supported languages, examples are capped at 10 and the function signature is trimmed', async () => {
    const res = await api()
      .post(base(acme.orgId))
      .set(authHeader(acme.owner.token))
      .send({
        ...validQuestion(),
        supportedLanguages: ['python'],
        starterCode: { python: 'def solve():\n    pass', cobol: 'IDENTIFICATION DIVISION.', javascript: '   ' },
        examples: Array.from({ length: 12 }, (_, i) => ({ input: `${i}`, output: `${i * 2}` })),
        functionSignature: { name: '  solve  ', returnType: ' int ', parameters: [{ name: ' nums ', type: ' int[] ' }] },
      });
    expect(res.status).toBe(201);
    expect(res.body.data.starterCode).toEqual({ python: 'def solve():\n    pass' });
    expect(res.body.data.examples).toHaveLength(10);
    expect(res.body.data.functionSignature).toEqual({ name: 'solve', returnType: 'int', parameters: [{ name: 'nums', type: 'int[]' }] });
  });

  it.each([
    ['missing jobId', { jobId: undefined }, 'jobId'],
    ['an unknown difficulty', { difficulty: 'legendary' }, 'difficulty'],
    ['an empty language list', { supportedLanguages: [] }, 'supportedLanguages'],
    ['timeLimitMs below 500', { timeLimitMs: 499 }, 'timeLimitMs'],
    ['timeLimitMs above 10000', { timeLimitMs: 10001 }, 'timeLimitMs'],
    ['memoryLimitMb below 16', { memoryLimitMb: 15 }, 'memoryLimitMb'],
    ['memoryLimitMb above 1024', { memoryLimitMb: 1025 }, 'memoryLimitMb'],
    ['a 201-character title', { title: 't'.repeat(201) }, 'title'],
    ['an empty description', { description: '   ' }, 'description'],
  ])('[TC-CODE-004] rejects %s with 400 naming the field', async (_label, override, field) => {
    const before = await EmployerCodingQuestion.countDocuments({});
    const res = await api().post(base(acme.orgId)).set(authHeader(acme.owner.token)).send({ ...validQuestion(), ...override });
    expect(res.status).toBe(400);
    expect((res.body.errors ?? []).map((e: { field: string }) => e.field)).toContain(field);
    expect(await EmployerCodingQuestion.countDocuments({})).toBe(before);
  });

  it('[TC-CODE-005] an unsupported language is 400 from the service; another organization\'s job is 404; a non-hiring interview id is 404', async () => {
    const lang = await api().post(base(acme.orgId)).set(authHeader(acme.owner.token)).send({ ...validQuestion(), supportedLanguages: ['cobol'] });
    expect(lang.status).toBe(400);
    expect(lang.body.message).toBe('Unsupported language: cobol');
    const foreignJob = await api().post(base(acme.orgId)).set(authHeader(acme.owner.token)).send({ ...validQuestion(), jobId: rivalJobId });
    expect(foreignJob.status).toBe(404);
    expect(foreignJob.body.message).toBe('Job not found');
    const badInterview = await api().post(base(acme.orgId)).set(authHeader(acme.owner.token)).send({ ...validQuestion(), interviewId: new Types.ObjectId().toString() });
    expect(badInterview.status).toBe(404);
    expect(badInterview.body.message).toBe('Interview session not found');
  });

  it('[TC-CODE-006] coding questions are company-only: an institute gets 400 on create and list', async () => {
    const institute = await orgWithStaff(OrganizationType.INSTITUTE);
    const create = await api().post(base(institute.orgId)).set(authHeader(institute.owner.token)).send(validQuestion());
    const list = await api().get(base(institute.orgId)).set(authHeader(institute.owner.token));
    expect([create.status, list.status]).toEqual([400, 400]);
    expect(create.body.message).toBe('This organization is not a company');
  });
});

describe('Coding questions — read, filters and isolation', () => {
  it('[TC-CODE-007] list filters by job and status, newest first, counts only active test cases; a member (organization:view) can list', async () => {
    const org = await orgWithStaff(OrganizationType.COMPANY);
    const jobA = await EmployerJob.create({ organizationId: org.organization._id, title: 'A', createdByMembershipId: org.owner.member._id });
    const jobB = await EmployerJob.create({ organizationId: org.organization._id, title: 'B', createdByMembershipId: org.owner.member._id });
    const q1 = await seedCodingQuestion(org.organization, org.owner.member, jobA._id, { status: 'draft', title: 'Q1' });
    const q2 = await seedCodingQuestion(org.organization, org.owner.member, jobA._id, { status: 'ready', title: 'Q2' });
    await seedCodingQuestion(org.organization, org.owner.member, jobB._id, { status: 'ready', title: 'Q3' });
    await EmployerCodingQuestion.updateOne({ _id: q1.question._id }, { $set: { createdAt: new Date('2026-01-01') } }, { timestamps: false });
    await EmployerCodingQuestion.updateOne({ _id: q2.question._id }, { $set: { createdAt: new Date('2026-01-02') } }, { timestamps: false });
    await EmployerCodingTestCase.updateOne({ _id: q1.testCases[0]._id }, { $set: { status: 'archived' } });

    const titles = (res: { body: { data: { questions: Array<{ title: string }> } } }) => res.body.data.questions.map((q) => q.title);
    const byJob = await api().get(`${base(org.orgId)}?jobId=${jobA._id}`).set(authHeader(org.member.token));
    expect(byJob.status).toBe(200);
    expect(titles(byJob)).toEqual(['Q2', 'Q1']);
    expect(byJob.body.data.questions.map((q: { testCaseCount: number }) => q.testCaseCount)).toEqual([2, 1]);
    expect(titles(await api().get(`${base(org.orgId)}?status=ready`).set(authHeader(org.member.token)))).toEqual(['Q3', 'Q2']);
    expect(byJob.body.data.questions[0].description).toBeUndefined();
  });

  it('[TC-CODE-008] GET by id returns the full definition; malformed id is 400; unknown id is 404', async () => {
    const { question } = await draft();
    const ok = await api().get(`${base(acme.orgId)}/${question._id}`).set(authHeader(acme.recruiter.token));
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ id: question._id.toString(), title: 'Sum two numbers', status: 'draft', description: question.description });
    expect((await api().get(`${base(acme.orgId)}/nope`).set(authHeader(acme.owner.token))).status).toBe(400);
    expect((await api().get(`${base(acme.orgId)}/${new Types.ObjectId()}`).set(authHeader(acme.owner.token))).status).toBe(404);
  });

  it('[TC-CODE-009] cross-tenant: through its own routes another company gets 404 for every operation on our question, and nothing changes', async () => {
    const { question } = await seedCodingQuestion(acme.organization, acme.owner.member, new Types.ObjectId(jobId), { status: 'draft' });
    const b = rival.owner.token;
    const url = `${base(rival.orgId)}/${question._id}`;
    const statuses = [
      (await api().get(url).set(authHeader(b))).status,
      (await api().patch(url).set(authHeader(b)).send({ title: 'Stolen' })).status,
      (await api().post(`${url}/ready`).set(authHeader(b))).status,
      (await api().post(`${url}/archive`).set(authHeader(b))).status,
      (await api().get(`${url}/test-cases`).set(authHeader(b))).status,
      (await api().post(`${url}/test-cases`).set(authHeader(b)).send({ type: 'hidden', input: '1', expectedOutput: '1' })).status,
    ];
    expect(statuses).toEqual([404, 404, 404, 404, 404, 404]);
    const stored = await EmployerCodingQuestion.findById(question._id).lean();
    expect(stored!.title).toBe('Sum two numbers');
    expect(stored!.status).toBe('draft');
    expect(await EmployerCodingTestCase.countDocuments({ codingQuestionId: question._id })).toBe(2);
    expect((await api().get(base(acme.orgId)).set(authHeader(b))).status).toBe(403);
  });
});

describe('Coding questions — update and test cases', () => {
  it('[TC-CODE-010] a draft can be edited; the merged result is re-validated (invalid language is 400 and leaves it unchanged)', async () => {
    const { question } = await draft();
    const url = `${base(acme.orgId)}/${question._id}`;
    const ok = await api().patch(url).set(authHeader(acme.recruiter.token)).send({ title: 'Renamed', timeLimitMs: 3000 });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ title: 'Renamed', timeLimitMs: 3000, memoryLimitMb: 128 });
    const bad = await api().patch(url).set(authHeader(acme.recruiter.token)).send({ supportedLanguages: ['rust'] });
    expect(bad.status).toBe(400);
    const stored = await EmployerCodingQuestion.findById(question._id).lean();
    expect(stored!.title).toBe('Renamed');
    expect(stored!.supportedLanguages).toEqual(['javascript', 'python']);
  });

  it('[TC-CODE-011] adding sample and hidden test cases assigns increasing order; the employer list shows both in full, in order', async () => {
    const { question } = await draft();
    const url = `${base(acme.orgId)}/${question._id}/test-cases`;
    const sample = await api().post(url).set(authHeader(acme.owner.token)).send({ type: 'sample', input: '1 2', expectedOutput: '3', explanation: '  simple  ' });
    const hidden = await api().post(url).set(authHeader(acme.owner.token)).send({ type: 'hidden', input: '5 7', expectedOutput: '12', weight: 3 });
    expect([sample.status, hidden.status]).toEqual([201, 201]);
    expect(sample.body.data).toMatchObject({ type: 'sample', order: 0, weight: 1, explanation: 'simple', status: 'active' });
    expect(hidden.body.data).toMatchObject({ type: 'hidden', order: 1, weight: 3 });

    const list = await api().get(url).set(authHeader(acme.admin.token));
    expect(list.status).toBe(200);
    expect(list.body.data.testCases.map((t: { type: string; input: string; expectedOutput: string }) => [t.type, t.input, t.expectedOutput])).toEqual([
      ['sample', '1 2', '3'],
      ['hidden', '5 7', '12'],
    ]);
  });

  it.each([
    ['an unknown type', { type: 'secret', input: '1', expectedOutput: '1' }, 'type'],
    ['an empty input', { type: 'hidden', input: '', expectedOutput: '1' }, 'input'],
    ['an input over 4000 characters', { type: 'hidden', input: 'x'.repeat(4001), expectedOutput: '1' }, 'input'],
    ['a missing expected output', { type: 'hidden', input: '1' }, 'expectedOutput'],
    ['a weight over 100', { type: 'hidden', input: '1', expectedOutput: '1', weight: 101 }, 'weight'],
  ])('[TC-CODE-012] rejects a test case with %s (400) and stores nothing', async (_label, payload, field) => {
    const { question } = await draft();
    const res = await api().post(`${base(acme.orgId)}/${question._id}/test-cases`).set(authHeader(acme.owner.token)).send(payload);
    expect(res.status).toBe(400);
    expect((res.body.errors ?? []).map((e: { field: string }) => e.field)).toContain(field);
    expect(await EmployerCodingTestCase.countDocuments({ codingQuestionId: question._id })).toBe(0);
  });

  it('[TC-CODE-013] PATCH updates a test case; an invalid type is 400; a test case of another question is 404', async () => {
    const { question, testCases } = await seedCodingQuestion(acme.organization, acme.owner.member, new Types.ObjectId(jobId), { status: 'draft' });
    const other = await seedCodingQuestion(acme.organization, acme.owner.member, new Types.ObjectId(jobId), { status: 'draft' });
    const url = `${base(acme.orgId)}/${question._id}/test-cases`;
    const ok = await api().patch(`${url}/${testCases[1]._id}`).set(authHeader(acme.owner.token)).send({ expectedOutput: '42', weight: 5 });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ type: 'hidden', expectedOutput: '42', weight: 5 });
    expect((await api().patch(`${url}/${testCases[1]._id}`).set(authHeader(acme.owner.token)).send({ type: 'public' })).status).toBe(400);
    expect((await api().patch(`${url}/${other.testCases[0]._id}`).set(authHeader(acme.owner.token)).send({ expectedOutput: 'x' })).status).toBe(404);
    const stored = await EmployerCodingTestCase.findById(testCases[1]._id).lean();
    expect([stored!.type, stored!.expectedOutput, stored!.weight]).toEqual(['hidden', '42', 5]);
    expect((await EmployerCodingTestCase.findById(other.testCases[0]._id).lean())!.expectedOutput).toBe('3');
  });

  it('[TC-CODE-014] DELETE archives a test case: it leaves the active list and stays in the database as archived', async () => {
    const { question, testCases } = await seedCodingQuestion(acme.organization, acme.owner.member, new Types.ObjectId(jobId), { status: 'draft', title: 'Archive tc' });
    const url = `${base(acme.orgId)}/${question._id}/test-cases`;
    const del = await api().delete(`${url}/${testCases[0]._id}`).set(authHeader(acme.owner.token));
    expect(del.status).toBe(200);
    expect(del.body.data.status).toBe('archived');
    const list = await api().get(url).set(authHeader(acme.owner.token));
    expect(list.body.data.testCases.map((t: { id: string }) => t.id)).toEqual([testCases[1]._id.toString()]);
    expect((await EmployerCodingTestCase.findById(testCases[0]._id).lean())!.status).toBe('archived');
  });

  it('[TC-CODE-015] two test cases added in parallel are both stored', async () => {
    const { question } = await draft();
    const url = `${base(acme.orgId)}/${question._id}/test-cases`;
    const [a, b] = await Promise.all([
      api().post(url).set(authHeader(acme.owner.token)).send({ type: 'hidden', input: 'a', expectedOutput: 'A' }),
      api().post(url).set(authHeader(acme.admin.token)).send({ type: 'hidden', input: 'b', expectedOutput: 'B' }),
    ]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect((await EmployerCodingTestCase.find({ codingQuestionId: question._id }).lean()).map((t) => t.input).sort()).toEqual(['a', 'b']);
  });
});

describe('Coding questions — lifecycle', () => {
  it('[TC-CODE-016] ready requires an active hidden test case: none is 409, sample-only is 409, with a hidden case it becomes ready (persisted)', async () => {
    const { question } = await draft();
    const url = `${base(acme.orgId)}/${question._id}`;
    const none = await api().post(`${url}/ready`).set(authHeader(acme.owner.token));
    expect(none.status).toBe(409);
    expect(none.body.message).toBe('At least one test case is required before marking this question ready.');

    await EmployerCodingTestCase.create({ organizationId: acme.organization._id, codingQuestionId: question._id, type: 'sample', input: '1', expectedOutput: '1', order: 0 });
    const sampleOnly = await api().post(`${url}/ready`).set(authHeader(acme.owner.token));
    expect(sampleOnly.status).toBe(409);
    expect(sampleOnly.body.message).toBe('At least one hidden test case is required before marking this question ready.');

    await EmployerCodingTestCase.create({ organizationId: acme.organization._id, codingQuestionId: question._id, type: 'hidden', input: '2', expectedOutput: '2', order: 1, status: 'archived' });
    expect((await api().post(`${url}/ready`).set(authHeader(acme.owner.token))).status).toBe(409);

    await EmployerCodingTestCase.create({ organizationId: acme.organization._id, codingQuestionId: question._id, type: 'hidden', input: '3', expectedOutput: '3', order: 2 });
    const ready = await api().post(`${url}/ready`).set(authHeader(acme.recruiter.token));
    expect(ready.status).toBe(200);
    expect(ready.body.data.status).toBe('ready');
    expect((await EmployerCodingQuestion.findById(question._id).lean())!.status).toBe('ready');
  });

  it('[TC-CODE-017] a ready question is immutable: edit, ready again, and test-case add/update/delete are all 409 and nothing changes', async () => {
    const { question, testCases } = await seedCodingQuestion(acme.organization, acme.owner.member, new Types.ObjectId(jobId), { status: 'ready', title: 'Frozen' });
    const url = `${base(acme.orgId)}/${question._id}`;
    const statuses = [
      (await api().patch(url).set(authHeader(acme.owner.token)).send({ title: 'Edited' })).status,
      (await api().post(`${url}/ready`).set(authHeader(acme.owner.token))).status,
      (await api().post(`${url}/test-cases`).set(authHeader(acme.owner.token)).send({ type: 'hidden', input: '9', expectedOutput: '9' })).status,
      (await api().patch(`${url}/test-cases/${testCases[1]._id}`).set(authHeader(acme.owner.token)).send({ expectedOutput: 'changed' })).status,
      (await api().delete(`${url}/test-cases/${testCases[1]._id}`).set(authHeader(acme.owner.token))).status,
    ];
    expect(statuses).toEqual([409, 409, 409, 409, 409]);
    expect((await EmployerCodingQuestion.findById(question._id).lean())!.title).toBe('Frozen');
    const cases = await EmployerCodingTestCase.find({ codingQuestionId: question._id }).lean();
    expect(cases.map((t) => [t.expectedOutput, t.status])).toEqual([
      ['3', 'active'],
      [testCases[1].expectedOutput, 'active'],
    ]);
  });

  it('[TC-CODE-018] archive is idempotent, an archived question cannot be made ready again, and a member cannot archive (403)', async () => {
    const { question } = await seedCodingQuestion(acme.organization, acme.owner.member, new Types.ObjectId(jobId), { status: 'ready' });
    const url = `${base(acme.orgId)}/${question._id}`;
    expect((await api().post(`${url}/archive`).set(authHeader(acme.member.token))).status).toBe(403);
    const first = await api().post(`${url}/archive`).set(authHeader(acme.admin.token));
    const second = await api().post(`${url}/archive`).set(authHeader(acme.admin.token));
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(second.body.data.status).toBe('archived');
    expect((await api().post(`${url}/ready`).set(authHeader(acme.admin.token))).status).toBe(409);
    expect((await EmployerCodingQuestion.findById(question._id).lean())!.status).toBe('archived');
  });

  it('[TC-CODE-019] an archived company is read-only: list works, create is 409 (organization is archived)', async () => {
    const org = await orgWithStaff(OrganizationType.COMPANY);
    const job = await EmployerJob.create({ organizationId: org.organization._id, title: 'Frozen role', createdByMembershipId: org.owner.member._id });
    await Organization.updateOne({ _id: org.organization._id }, { $set: { status: OrganizationStatus.ARCHIVED } });
    expect((await api().get(base(org.orgId)).set(authHeader(org.owner.token))).status).toBe(200);
    const create = await api().post(base(org.orgId)).set(authHeader(org.owner.token)).send({ ...validQuestion(), jobId: job._id.toString() });
    expect(create.status).toBe(409);
    expect(await EmployerCodingQuestion.countDocuments({ organizationId: org.organization._id })).toBe(0);
  });
});
