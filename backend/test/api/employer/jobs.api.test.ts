/**
 * Employer jobs (M09) over real HTTP + DB — QA Phase 2, group F.
 * Job CRUD, lifecycle and status history, search/filter/pagination, hiring team, workflow rules,
 * the job-level read models (pipeline, ranking, comparison, shortlist, analytics), permissions and isolation.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { createUser, addMember, tokenFor } from '../helpers/factories';
import EmployerJob from '../../../src/models/EmployerJob.model';
import EmployerJobStatusHistory from '../../../src/models/EmployerJobStatusHistory.model';
import EmployerJobHiringTeamMember from '../../../src/models/EmployerJobHiringTeamMember.model';
import EmployerHiringWorkflowRule from '../../../src/models/EmployerHiringWorkflowRule.model';
import OrganizationMember from '../../../src/models/OrganizationMember.model';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { OrganizationMemberRole, OrganizationMemberStatus } from '../../../src/constants/organizationMember';
import { companyWithStaff, setOrgStatus, as, createJobViaApi, setJobStatus, createCandidateViaApi, CompanyContext } from './fixtures';

let ctx: CompanyContext;
let other: CompanyContext;
beforeAll(async () => {
  ctx = await companyWithStaff();
  other = await companyWithStaff();
});

const FULL_JOB = {
  title: '  Senior Backend Engineer  ',
  jobCode: ' be-101 ',
  department: 'Engineering',
  location: 'Pune',
  workplaceType: 'hybrid',
  employmentType: 'full_time',
  experienceMinYears: 3,
  experienceMaxYears: 7,
  openings: 2,
  description: 'Build APIs.',
  responsibilities: [' Design services ', '', 'Review code'],
  requiredSkills: ['Node.js', 'MongoDB'],
  preferredSkills: ['Kubernetes'],
  salaryMin: 1500000,
  salaryMax: 2500000,
  salaryCurrency: 'inr',
  applicationDeadline: '2027-03-31T00:00:00.000Z',
};

describe('Job CRUD', () => {
  it('[TC-JOB-001] owner creates a job: trimmed/normalised fields, always draft, creator membership recorded, persisted and readable by id', async () => {
    const res = await api().post(`${ctx.base}/jobs`).set(as(ctx.staff.owner)).send(FULL_JOB);
    expect(res.status).toBe(201);
    const job = res.body.data.job;
    expect(job).toMatchObject({
      organizationId: ctx.orgId,
      title: 'Senior Backend Engineer',
      jobCode: 'BE-101',
      responsibilities: ['Design services', 'Review code'],
      salaryCurrency: 'INR',
      status: 'draft',
      createdByMembershipId: ctx.staff.owner.member._id.toString(),
    });
    const stored = await EmployerJob.findById(job.id).lean();
    expect(stored).toMatchObject({ title: 'Senior Backend Engineer', jobCode: 'BE-101', status: 'draft', openings: 2 });
    expect(stored?.organizationId.toString()).toBe(ctx.orgId);

    const read = await api().get(`${ctx.base}/jobs/${job.id}`).set(as(ctx.staff.member));
    expect(read.status).toBe(200);
    expect(read.body.data.job).toEqual(job);
  });

  it('[TC-JOB-002] admin and recruiter (interviews:manage) can create jobs; trainer can too; member cannot', async () => {
    for (const who of ['admin', 'recruiter', 'trainer'] as const) {
      const res = await api().post(`${ctx.base}/jobs`).set(as(ctx.staff[who])).send({ title: `Role by ${who}` });
      expect({ who, status: res.status }).toEqual({ who, status: 201 });
      expect(res.body.data.job.createdByMembershipId).toBe(ctx.staff[who].member._id.toString());
    }
    const denied = await api().post(`${ctx.base}/jobs`).set(as(ctx.staff.member)).send({ title: 'Role by member' });
    expect(denied.status).toBe(403);
    expect(await EmployerJob.countDocuments({ organizationId: ctx.organization._id, title: 'Role by member' })).toBe(0);
  });

  it.each([
    ['TC-JOB-003', 'missing title', {}, 'title is required'],
    ['TC-JOB-004', 'status in body', { title: 'x', status: 'open' }, 'status cannot be changed directly'],
    ['TC-JOB-005', 'organizationId in body', { title: 'x', organizationId: new Types.ObjectId().toString() }, 'organizationId cannot be set'],
    ['TC-JOB-006', 'createdByMembershipId in body', { title: 'x', createdByMembershipId: new Types.ObjectId().toString() }, 'createdByMembershipId cannot be set'],
    ['TC-JOB-007', 'invalid workplaceType', { title: 'x', workplaceType: 'moon' }, 'Invalid workplaceType'],
    ['TC-JOB-008', 'negative experience', { title: 'x', experienceMinYears: -1 }, 'experienceMinYears must be a non-negative integer'],
    ['TC-JOB-009', 'zero openings', { title: 'x', openings: 0 }, 'openings must be a positive integer'],
    ['TC-JOB-010', 'bad deadline', { title: 'x', applicationDeadline: 'tomorrow' }, 'applicationDeadline must be a valid date'],
    ['TC-JOB-011', 'title too long', { title: 'x'.repeat(201) }, 'title must be between 1 and 200 characters'],
    ['TC-JOB-012', 'too many skills', { title: 'x', requiredSkills: Array.from({ length: 51 }, (_, i) => `s${i}`) }, 'requiredSkills must be an array of at most 50 items'],
  ])('[%s] create rejects %s with a 400 naming the field and persists nothing', async (_id, _label, body, message) => {
    const before = await EmployerJob.countDocuments({ organizationId: ctx.organization._id });
    const res = await api().post(`${ctx.base}/jobs`).set(as(ctx.staff.owner)).send(body);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body.errors)).toContain(message);
    expect(await EmployerJob.countDocuments({ organizationId: ctx.organization._id })).toBe(before);
  });

  it('[TC-JOB-013] cross-field integrity: max experience/salary below min is a 400 on create and on update (merged with stored values)', async () => {
    const bad = await api().post(`${ctx.base}/jobs`).set(as(ctx.staff.owner)).send({ title: 'x', experienceMinYears: 5, experienceMaxYears: 2 });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toBe('experienceMaxYears must be greater than or equal to experienceMinYears');
    const jobId = await createJobViaApi(ctx, { salaryMin: 100, salaryMax: 200 });
    const upd = await api().put(`${ctx.base}/jobs/${jobId}`).set(as(ctx.staff.owner)).send({ salaryMax: 50 });
    expect(upd.status).toBe(400);
    expect(upd.body.message).toBe('salaryMax must be greater than or equal to salaryMin');
    expect((await EmployerJob.findById(jobId).lean())?.salaryMax).toBe(200);
  });

  it('[TC-JOB-014] jobCode is unique per organization case-insensitively (409), but the same code is allowed in another organization', async () => {
    await createJobViaApi(ctx, { jobCode: 'uniq-77' });
    const dup = await api().post(`${ctx.base}/jobs`).set(as(ctx.staff.owner)).send({ title: 'Dup', jobCode: ' UNIQ-77 ' });
    expect(dup.status).toBe(409);
    expect(dup.body.message).toBe('A job with this jobCode already exists in this organization');
    const elsewhere = await api().post(`${other.base}/jobs`).set(as(other.staff.owner)).send({ title: 'Elsewhere', jobCode: 'uniq-77' });
    expect(elsewhere.status).toBe(201);
    expect(await EmployerJob.countDocuments({ jobCode: 'UNIQ-77' })).toBe(2);
  });

  it('[TC-JOB-015] concurrent creates with the same jobCode: exactly one wins, the other gets 409, one row stored', async () => {
    const results = await Promise.all(
      [1, 2, 3].map((n) => api().post(`${ctx.base}/jobs`).set(as(ctx.staff.owner)).send({ title: `Race ${n}`, jobCode: 'RACE-1' }))
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await EmployerJob.countDocuments({ organizationId: ctx.organization._id, jobCode: 'RACE-1' })).toBe(1);
  });

  it('[TC-JOB-016] update is a merge; it changes only supplied fields, keeps status, and the change is read back', async () => {
    const jobId = await createJobViaApi(ctx, { department: 'Eng', location: 'Pune' });
    const res = await api().put(`${ctx.base}/jobs/${jobId}`).set(as(ctx.staff.recruiter)).send({ location: 'Remote', requiredSkills: ['Go'] });
    expect(res.status).toBe(200);
    expect(res.body.data.job).toMatchObject({ location: 'Remote', department: 'Eng', requiredSkills: ['Go'], status: 'draft' });
    const read = await api().get(`${ctx.base}/jobs/${jobId}`).set(as(ctx.staff.owner));
    expect(read.body.data.job.location).toBe('Remote');
  });

  it('[TC-JOB-017] update rejects an empty body, unknown fields, status and a blank title', async () => {
    const jobId = await createJobViaApi(ctx);
    const cases: Array<[Record<string, unknown>, string]> = [
      [{}, 'At least one job field is required'],
      [{ salary: 5 }, 'Unknown job field(s): salary'],
      [{ status: 'open' }, 'status cannot be changed directly'],
    ];
    for (const [body, message] of cases) {
      const res = await api().put(`${ctx.base}/jobs/${jobId}`).set(as(ctx.staff.owner)).send(body);
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain(message);
    }
    const blank = await api().put(`${ctx.base}/jobs/${jobId}`).set(as(ctx.staff.owner)).send({ title: '   ' });
    expect(blank.status).toBe(400);
    expect((await EmployerJob.findById(jobId).lean())?.status).toBe('draft');
  });

  it('[TC-JOB-018] member cannot update a job (403) and the job is unchanged', async () => {
    const jobId = await createJobViaApi(ctx, { title: 'Untouched' });
    const res = await api().put(`${ctx.base}/jobs/${jobId}`).set(as(ctx.staff.member)).send({ title: 'Changed' });
    expect(res.status).toBe(403);
    expect((await EmployerJob.findById(jobId).lean())?.title).toBe('Untouched');
  });

  it('[TC-JOB-019] malformed job id is 400; unknown job id is 404', async () => {
    expect((await api().get(`${ctx.base}/jobs/not-an-id`).set(as(ctx.staff.owner))).status).toBe(400);
    const missing = await api().get(`${ctx.base}/jobs/${new Types.ObjectId()}`).set(as(ctx.staff.owner));
    expect({ status: missing.status, message: missing.body.message }).toEqual({ status: 404, message: 'Job not found' });
  });
});

describe('Job list: search, filters, sorting, pagination', () => {
  let listCtx: CompanyContext;
  beforeAll(async () => {
    listCtx = await companyWithStaff();
    const specs = [
      { title: 'Alpha Frontend', department: 'Web', workplaceType: 'remote', employmentType: 'full_time', jobCode: 'FE-1' },
      { title: 'Beta Backend', department: 'Platform', workplaceType: 'onsite', employmentType: 'contract', location: 'Pune' },
      { title: 'Gamma Data (C++)', department: 'Data', workplaceType: 'hybrid', employmentType: 'internship' },
      { title: 'Delta Backend', department: 'Platform', workplaceType: 'remote', employmentType: 'full_time' },
      { title: 'Epsilon QA', department: 'Quality', workplaceType: 'onsite', employmentType: 'part_time' },
    ];
    for (const s of specs) {
      // eslint-disable-next-line no-await-in-loop
      await createJobViaApi(listCtx, s);
    }
    const all = await EmployerJob.find({ organizationId: listCtx.organization._id }).lean();
    const delta = all.find((j) => j.title === 'Delta Backend');
    await setJobStatus(listCtx, delta!._id.toString(), 'open');
  });
  const list = (q: string) => api().get(`${listCtx.base}/jobs${q}`).set(as(listCtx.staff.member));
  const titles = (res: { body: { data: { jobs: Array<{ title: string }> } } }) => res.body.data.jobs.map((j) => j.title);

  it('[TC-JOB-020] lists only this organization\'s jobs, newest first, with total/pages', async () => {
    const res = await list('');
    expect(res.status).toBe(200);
    expect(titles(res)).toEqual(['Epsilon QA', 'Delta Backend', 'Gamma Data (C++)', 'Beta Backend', 'Alpha Frontend']);
    expect(res.body.data.pagination).toEqual({ page: 1, limit: 20, total: 5, pages: 1 });
  });

  it('[TC-JOB-021] pagination: page/limit slice the newest-first list; a page past the end is empty with the right total', async () => {
    const p1 = await list('?page=1&limit=2');
    const p3 = await list('?page=3&limit=2');
    const p9 = await list('?page=9&limit=2');
    expect(titles(p1)).toEqual(['Epsilon QA', 'Delta Backend']);
    expect(titles(p3)).toEqual(['Alpha Frontend']);
    expect(p1.body.data.pagination).toEqual({ page: 1, limit: 2, total: 5, pages: 3 });
    expect(titles(p9)).toEqual([]);
    expect(p9.body.data.pagination.total).toBe(5);
  });

  it('[TC-JOB-022] filters by status, department, workplaceType and employmentType (combined with AND)', async () => {
    expect(titles(await list('?status=open'))).toEqual(['Delta Backend']);
    expect(titles(await list('?department=Platform'))).toEqual(['Delta Backend', 'Beta Backend']);
    expect(titles(await list('?workplaceType=remote&employmentType=full_time'))).toEqual(['Delta Backend', 'Alpha Frontend']);
    expect(titles(await list('?department=Platform&status=draft'))).toEqual(['Beta Backend']);
  });

  it('[TC-JOB-023] search is a case-insensitive substring over title, code, department and location; regex metacharacters are literal', async () => {
    expect(titles(await list('?search=backend'))).toEqual(['Delta Backend', 'Beta Backend']);
    expect(titles(await list('?search=fe-1'))).toEqual(['Alpha Frontend']);
    expect(titles(await list('?search=pune'))).toEqual(['Beta Backend']);
    expect(titles(await list(`?search=${encodeURIComponent('(C++)')}`))).toEqual(['Gamma Data (C++)']);
    expect(titles(await list(`?search=${encodeURIComponent('.*')}`))).toEqual([]);
  });

  it('[TC-JOB-024] invalid list parameters are 400s', async () => {
    for (const q of ['?page=0', '?limit=101', '?limit=0', '?status=deleted', '?workplaceType=space', '?employmentType=gig']) {
      const res = await list(q);
      expect({ q, status: res.status }).toEqual({ q, status: 400 });
    }
  });
});

describe('Job lifecycle and status history', () => {
  it('[TC-JOB-025] draft -> open -> paused -> open -> closed -> archived; every step is recorded with from/to and the acting membership', async () => {
    const jobId = await createJobViaApi(ctx);
    const steps: Array<[string, keyof CompanyContext['staff']]> = [
      ['open', 'owner'],
      ['paused', 'recruiter'],
      ['open', 'admin'],
      ['closed', 'recruiter'],
      ['archived', 'owner'],
    ];
    for (const [status, who] of steps) {
      const res = await api().post(`${ctx.base}/jobs/${jobId}/status`).set(as(ctx.staff[who])).send({ status });
      expect({ status, code: res.status, now: res.body.data?.job?.status }).toEqual({ status, code: 200, now: status });
    }
    const rows = await EmployerJobStatusHistory.find({ jobId }).sort({ changedAt: 1, _id: 1 }).lean();
    expect(rows.map((r) => [r.fromStatus, r.toStatus])).toEqual([
      ['draft', 'open'],
      ['open', 'paused'],
      ['paused', 'open'],
      ['open', 'closed'],
      ['closed', 'archived'],
    ]);
    expect(rows.map((r) => r.changedByMembershipId.toString())).toEqual(steps.map(([, who]) => ctx.staff[who].member._id.toString()));

    const history = await api().get(`${ctx.base}/jobs/${jobId}/status-history?limit=2`).set(as(ctx.staff.member));
    expect(history.status).toBe(200);
    expect(history.body.data.history.map((h: { toStatus: string }) => h.toStatus)).toEqual(['archived', 'closed']);
    expect(history.body.data.pagination).toEqual({ page: 1, limit: 2, total: 5, pages: 3 });
  });

  it.each([
    ['TC-JOB-026', [], 'paused'],
    ['TC-JOB-027', [], 'closed'],
    ['TC-JOB-028', [], 'draft'],
    ['TC-JOB-029', ['open'], 'draft'],
    ['TC-JOB-030', ['open'], 'open'],
    // TC-JOB-031 (closed -> open) removed from the illegal list: QA-BL-131 (QA-6B, approved) made it the reopen
    // transition; covered by TC-QA6B-JOB-001 in test/api/employer/qa6bJobReopen.api.test.ts.
    ['TC-JOB-032', ['open', 'closed'], 'paused'],
    ['TC-JOB-033', ['archived'], 'open'],
    ['TC-JOB-034', ['archived'], 'draft'],
  ])('[%s] after %j, moving to "%s" is an illegal transition: 409, status and history unchanged', async (_id, path, target) => {
    const jobId = await createJobViaApi(ctx);
    for (const s of path) {
      // eslint-disable-next-line no-await-in-loop
      await setJobStatus(ctx, jobId, s);
    }
    const before = await EmployerJobStatusHistory.countDocuments({ jobId });
    const current = (await EmployerJob.findById(jobId).lean())!.status;
    const res = await api().post(`${ctx.base}/jobs/${jobId}/status`).set(as(ctx.staff.owner)).send({ status: target });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe(`Cannot transition job from "${current}" to "${target}"`);
    expect((await EmployerJob.findById(jobId).lean())!.status).toBe(current);
    expect(await EmployerJobStatusHistory.countDocuments({ jobId })).toBe(before);
  });

  it('[TC-JOB-035] status endpoint validation and permissions: missing/unknown status 400, member 403', async () => {
    const jobId = await createJobViaApi(ctx);
    expect((await api().post(`${ctx.base}/jobs/${jobId}/status`).set(as(ctx.staff.owner)).send({})).status).toBe(400);
    expect((await api().post(`${ctx.base}/jobs/${jobId}/status`).set(as(ctx.staff.owner)).send({ status: 'published' })).status).toBe(400);
    expect((await api().post(`${ctx.base}/jobs/${jobId}/status`).set(as(ctx.staff.member)).send({ status: 'open' })).status).toBe(403);
    expect((await EmployerJob.findById(jobId).lean())!.status).toBe('draft');
    expect(await EmployerJobStatusHistory.countDocuments({ jobId })).toBe(0);
  });

  it('[TC-JOB-036] a brand-new job has an empty status history; history of an unknown job is 404', async () => {
    const jobId = await createJobViaApi(ctx);
    const res = await api().get(`${ctx.base}/jobs/${jobId}/status-history`).set(as(ctx.staff.owner));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ history: [], pagination: { page: 1, limit: 20, total: 0, pages: 0 } });
    expect((await api().get(`${ctx.base}/jobs/${new Types.ObjectId()}/status-history`).set(as(ctx.staff.owner))).status).toBe(404);
  });

  it('[TC-JOB-037] the same transition submitted twice in sequence: first 200, duplicate 409, exactly one history row', async () => {
    const jobId = await createJobViaApi(ctx);
    const first = await api().post(`${ctx.base}/jobs/${jobId}/status`).set(as(ctx.staff.owner)).send({ status: 'open' });
    const second = await api().post(`${ctx.base}/jobs/${jobId}/status`).set(as(ctx.staff.recruiter)).send({ status: 'open' });
    expect([first.status, second.status]).toEqual([200, 409]);
    expect(await EmployerJobStatusHistory.countDocuments({ jobId })).toBe(1);
  });
});

describe('Job isolation and organization state', () => {
  it('[TC-JOB-038] another company\'s staff cannot read, update or transition this company\'s job, through either organization id', async () => {
    const jobId = await createJobViaApi(ctx, { title: 'Confidential' });
    // Through this org's URL: not a member.
    expect((await api().get(`${ctx.base}/jobs/${jobId}`).set(as(other.staff.owner))).status).toBe(403);
    // Through their own org's URL with our job id: the job is not in their tenant.
    const read = await api().get(`${other.base}/jobs/${jobId}`).set(as(other.staff.owner));
    expect({ status: read.status, message: read.body.message }).toEqual({ status: 404, message: 'Job not found' });
    expect((await api().put(`${other.base}/jobs/${jobId}`).set(as(other.staff.owner)).send({ title: 'Stolen' })).status).toBe(404);
    expect((await api().post(`${other.base}/jobs/${jobId}/status`).set(as(other.staff.owner)).send({ status: 'open' })).status).toBe(404);
    expect((await api().get(`${other.base}/jobs/${jobId}/status-history`).set(as(other.staff.owner))).status).toBe(404);
    const list = await api().get(`${other.base}/jobs?search=Confidential`).set(as(other.staff.owner));
    expect(list.body.data.jobs).toEqual([]);
    const stored = await EmployerJob.findById(jobId).lean();
    expect(stored).toMatchObject({ title: 'Confidential', status: 'draft' });
  });

  it('[TC-JOB-039] a suspended company: jobs stay readable, every mutation is 409 and nothing changes', async () => {
    const c = await companyWithStaff();
    const jobId = await createJobViaApi(c, { title: 'Before suspension' });
    await setOrgStatus(c, OrganizationStatus.SUSPENDED);
    expect((await api().get(`${c.base}/jobs`).set(as(c.staff.owner))).status).toBe(200);
    expect((await api().get(`${c.base}/jobs/${jobId}`).set(as(c.staff.recruiter))).status).toBe(200);
    const muts = [
      api().post(`${c.base}/jobs`).set(as(c.staff.owner)).send({ title: 'New' }),
      api().put(`${c.base}/jobs/${jobId}`).set(as(c.staff.owner)).send({ title: 'Edited' }),
      api().post(`${c.base}/jobs/${jobId}/status`).set(as(c.staff.owner)).send({ status: 'open' }),
    ];
    for (const res of await Promise.all(muts)) {
      expect({ status: res.status, message: res.body.message }).toEqual({ status: 409, message: 'Organization is suspended' });
    }
    expect(await EmployerJob.find({ organizationId: c.organization._id }).lean()).toMatchObject([{ title: 'Before suspension', status: 'draft' }]);
  });

  it('[TC-JOB-040] an archived company: jobs stay readable, mutations are 409', async () => {
    const c = await companyWithStaff();
    const jobId = await createJobViaApi(c);
    await setOrgStatus(c, OrganizationStatus.ARCHIVED);
    expect((await api().get(`${c.base}/jobs/${jobId}`).set(as(c.staff.owner))).status).toBe(200);
    const res = await api().post(`${c.base}/jobs/${jobId}/status`).set(as(c.staff.owner)).send({ status: 'open' });
    expect({ status: res.status, message: res.body.message }).toEqual({ status: 409, message: 'Organization is archived' });
  });

  it('[TC-JOB-041] an institute organization cannot use the employer job routes (400 "not a company")', async () => {
    const inst = await companyWithStaff({ type: OrganizationType.INSTITUTE });
    const list = await api().get(`${inst.base}/jobs`).set(as(inst.staff.owner));
    expect({ status: list.status, message: list.body.message }).toEqual({ status: 400, message: 'This organization is not a company' });
    const create = await api().post(`${inst.base}/jobs`).set(as(inst.staff.owner)).send({ title: 'Nope' });
    expect(create.status).toBe(400);
    expect(await EmployerJob.countDocuments({ organizationId: inst.organization._id })).toBe(0);
  });

  it('[TC-JOB-042] anonymous callers get 401; a deactivated member loses access (403)', async () => {
    const jobId = await createJobViaApi(ctx);
    expect((await api().get(`${ctx.base}/jobs/${jobId}`)).status).toBe(401);
    const user = await createUser({ label: 'f-ex-recruiter' });
    const token = await tokenFor(user);
    await addMember(ctx.organization, user, OrganizationMemberRole.RECRUITER, OrganizationMemberStatus.INACTIVE);
    expect((await api().get(`${ctx.base}/jobs/${jobId}`).set({ Authorization: `Bearer ${token}` })).status).toBe(403);
    expect((await api().post(`${ctx.base}/jobs`).set({ Authorization: `Bearer ${token}` }).send({ title: 'x' })).status).toBe(403);
  });
});

describe('Hiring team', () => {
  it('[TC-JOB-043] owner lists available members, adds a recruiter as hiring manager, changes the role and removes them; each step persisted', async () => {
    const jobId = await createJobViaApi(ctx);
    const base = `${ctx.base}/jobs/${jobId}/hiring-team`;
    const available = await api().get(`${base}/available-members`).set(as(ctx.staff.owner));
    expect(available.status).toBe(200);
    const ids = available.body.data.members.map((m: { id: string }) => m.id);
    expect(ids).toEqual(expect.arrayContaining(['owner', 'admin', 'recruiter', 'trainer', 'member'].map((r) => ctx.staff[r as 'owner'].member._id.toString())));

    const added = await api().post(base).set(as(ctx.staff.owner)).send({ membershipId: ctx.staff.recruiter.member._id.toString(), role: 'hiring_manager' });
    expect(added.status).toBe(201);
    const teamMemberId = added.body.data.teamMember.id;
    expect(added.body.data.teamMember.role).toBe('hiring_manager');
    expect(await EmployerJobHiringTeamMember.countDocuments({ jobId })).toBe(1);
    // The org-wide role is untouched.
    expect((await OrganizationMember.findById(ctx.staff.recruiter.member._id).lean())?.role).toBe('recruiter');

    const afterAdd = await api().get(`${base}/available-members`).set(as(ctx.staff.owner));
    expect(afterAdd.body.data.members.map((m: { id: string }) => m.id)).not.toContain(ctx.staff.recruiter.member._id.toString());

    const listed = await api().get(base).set(as(ctx.staff.member));
    expect(listed.status).toBe(200);
    expect(listed.body.data.hiringTeam).toHaveLength(1);

    const updated = await api().put(`${base}/${teamMemberId}`).set(as(ctx.staff.recruiter)).send({ role: 'interviewer' });
    expect(updated.status).toBe(200);
    expect((await EmployerJobHiringTeamMember.findById(teamMemberId).lean())?.role).toBe('interviewer');

    const removed = await api().delete(`${base}/${teamMemberId}`).set(as(ctx.staff.admin));
    expect(removed.status).toBe(200);
    expect(await EmployerJobHiringTeamMember.countDocuments({ jobId })).toBe(0);
    expect((await api().delete(`${base}/${teamMemberId}`).set(as(ctx.staff.admin))).status).toBe(404);
  });

  it('[TC-JOB-044] adding the same member twice (also concurrently) yields one row and 409s for the rest', async () => {
    const jobId = await createJobViaApi(ctx);
    const base = `${ctx.base}/jobs/${jobId}/hiring-team`;
    const body = { membershipId: ctx.staff.trainer.member._id.toString(), role: 'viewer' };
    const results = await Promise.all([1, 2, 3].map(() => api().post(base).set(as(ctx.staff.owner)).send(body)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await EmployerJobHiringTeamMember.countDocuments({ jobId })).toBe(1);
  });

  it('[TC-JOB-045] only active members of the same organization can be added (another org\'s or an inactive membership is 404)', async () => {
    const jobId = await createJobViaApi(ctx);
    const base = `${ctx.base}/jobs/${jobId}/hiring-team`;
    const foreign = await api().post(base).set(as(ctx.staff.owner)).send({ membershipId: other.staff.recruiter.member._id.toString(), role: 'viewer' });
    expect({ status: foreign.status, message: foreign.body.message }).toEqual({ status: 404, message: 'Organization member not found' });
    const inactiveUser = await createUser({ label: 'f-inactive' });
    const inactive = await addMember(ctx.organization, inactiveUser, OrganizationMemberRole.RECRUITER, OrganizationMemberStatus.INACTIVE);
    expect((await api().post(base).set(as(ctx.staff.owner)).send({ membershipId: inactive._id.toString(), role: 'viewer' })).status).toBe(404);
    expect((await api().post(base).set(as(ctx.staff.owner)).send({ membershipId: ctx.staff.admin.member._id.toString(), role: 'boss' })).status).toBe(400);
    expect((await api().post(base).set(as(ctx.staff.owner)).send({ membershipId: ctx.staff.admin.member._id.toString(), role: 'viewer', extra: 1 })).status).toBe(400);
    expect(await EmployerJobHiringTeamMember.countDocuments({ jobId })).toBe(0);
  });

  it('[TC-JOB-046] member cannot manage the hiring team or see available members; an archived job\'s team is frozen (409); another org cannot touch it (404)', async () => {
    const jobId = await createJobViaApi(ctx);
    const base = `${ctx.base}/jobs/${jobId}/hiring-team`;
    expect((await api().get(`${base}/available-members`).set(as(ctx.staff.member))).status).toBe(403);
    expect((await api().post(base).set(as(ctx.staff.member)).send({ membershipId: ctx.staff.member.member._id.toString(), role: 'viewer' })).status).toBe(403);
    const added = await api().post(base).set(as(ctx.staff.owner)).send({ membershipId: ctx.staff.admin.member._id.toString(), role: 'viewer' });
    const teamMemberId = added.body.data.teamMember.id;
    expect((await api().put(`${other.base}/jobs/${jobId}/hiring-team/${teamMemberId}`).set(as(other.staff.owner)).send({ role: 'recruiter' })).status).toBe(404);
    expect((await api().delete(`${other.base}/jobs/${jobId}/hiring-team/${teamMemberId}`).set(as(other.staff.owner))).status).toBe(404);
    await setJobStatus(ctx, jobId, 'archived');
    const frozen = await api().put(`${base}/${teamMemberId}`).set(as(ctx.staff.owner)).send({ role: 'recruiter' });
    expect({ status: frozen.status, message: frozen.body.message }).toEqual({ status: 409, message: 'Job is archived and its hiring team cannot be modified' });
    expect((await api().get(base).set(as(ctx.staff.owner))).body.data.hiringTeam).toHaveLength(1);
    expect((await EmployerJobHiringTeamMember.findById(teamMemberId).lean())?.role).toBe('viewer');
  });
});

describe('Hiring workflow rules', () => {
  const RULE = {
    name: 'Notify team when report is ready',
    trigger: 'report_ready',
    conditions: [{ field: 'report_available', operator: 'equals', value: 'true' }],
    actions: [{ type: 'notify_hiring_team' }, { type: 'add_internal_note', config: { noteText: '  Report ready  ' } }],
  };

  it('[TC-JOB-047] recruiter creates a rule; it is stored active+enabled with normalised actions, listed, updated and archived (archive is idempotent)', async () => {
    const jobId = await createJobViaApi(ctx);
    const base = `${ctx.base}/jobs/${jobId}/workflow-rules`;
    const created = await api().post(base).set(as(ctx.staff.recruiter)).send(RULE);
    expect(created.status).toBe(201);
    const ruleId = created.body.data.id;
    const stored = await EmployerHiringWorkflowRule.findById(ruleId).lean();
    expect(stored).toMatchObject({ status: 'active', enabled: true, trigger: 'report_ready', name: RULE.name });
    expect(stored?.actions.map((a) => a.type)).toEqual(['notify_hiring_team', 'add_internal_note']);
    expect(stored?.actions[1].config?.noteText).toBe('Report ready');

    const listed = await api().get(base).set(as(ctx.staff.member));
    expect(listed.status).toBe(200);
    expect(listed.body.data.rules).toHaveLength(1);

    const patched = await api().patch(`${base}/${ruleId}`).set(as(ctx.staff.owner)).send({ enabled: false, name: 'Renamed' });
    expect(patched.status).toBe(200);
    expect(await EmployerHiringWorkflowRule.findById(ruleId).lean()).toMatchObject({ enabled: false, name: 'Renamed', trigger: 'report_ready' });

    const archived = await api().post(`${base}/${ruleId}/archive`).set(as(ctx.staff.owner));
    expect(archived.status).toBe(200);
    expect((await api().post(`${base}/${ruleId}/archive`).set(as(ctx.staff.owner))).status).toBe(200);
    expect(await EmployerHiringWorkflowRule.findById(ruleId).lean()).toMatchObject({ status: 'archived', enabled: false });

    const readOnly = await api().patch(`${base}/${ruleId}`).set(as(ctx.staff.owner)).send({ name: 'After archive' });
    expect({ status: readOnly.status, message: readOnly.body.message }).toEqual({ status: 409, message: 'This workflow rule is archived and read-only.' });
  });

  it.each([
    ['TC-JOB-048', 'unknown trigger', { ...RULE, trigger: 'candidate_applied' }, 'Invalid trigger'],
    ['TC-JOB-049', 'no actions', { ...RULE, actions: [] }, 'At least one action is required'],
    ['TC-JOB-050', 'unknown action type', { ...RULE, actions: [{ type: 'auto_reject' }] }, 'Invalid action type: auto_reject'],
    ['TC-JOB-051', 'terminal pipeline move', { ...RULE, actions: [{ type: 'move_pipeline_stage', config: { pipelineStatus: 'hired' } }] }, 'terminal decision states are never allowed'],
    ['TC-JOB-052', 'unknown condition field', { ...RULE, conditions: [{ field: 'salary', operator: 'equals', value: '1' }] }, 'Invalid condition field: salary'],
    ['TC-JOB-053', 'note without text', { ...RULE, actions: [{ type: 'add_internal_note', config: { noteText: ' ' } }] }, 'noteText is required'],
  ])('[%s] rule with %s is rejected with 400 and not stored', async (_id, _label, body, message) => {
    const jobId = await createJobViaApi(ctx);
    const res = await api().post(`${ctx.base}/jobs/${jobId}/workflow-rules`).set(as(ctx.staff.owner)).send(body);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain(message);
    expect(await EmployerHiringWorkflowRule.countDocuments({ jobId })).toBe(0);
  });

  it('[TC-JOB-054] rules are tenant- and job-scoped: member cannot create; another org or another job cannot patch/archive the rule (404)', async () => {
    const jobId = await createJobViaApi(ctx);
    const otherJobId = await createJobViaApi(ctx);
    const base = `${ctx.base}/jobs/${jobId}/workflow-rules`;
    expect((await api().post(base).set(as(ctx.staff.member)).send(RULE)).status).toBe(403);
    const created = await api().post(base).set(as(ctx.staff.owner)).send(RULE);
    const ruleId = created.body.data.id;
    expect((await api().patch(`${ctx.base}/jobs/${otherJobId}/workflow-rules/${ruleId}`).set(as(ctx.staff.owner)).send({ name: 'x' })).status).toBe(404);
    expect((await api().post(`${other.base}/jobs/${jobId}/workflow-rules/${ruleId}/archive`).set(as(other.staff.owner))).status).toBe(404);
    expect((await api().get(`${other.base}/jobs/${jobId}/workflow-rules`).set(as(other.staff.owner))).status).toBe(404);
    expect(await EmployerHiringWorkflowRule.findById(ruleId).lean()).toMatchObject({ status: 'active', name: RULE.name });
  });
});

describe('Job-level hiring read models', () => {
  it('[TC-JOB-055] pipeline, pipeline analytics, ranking, comparison and shortlist reflect applications created through the API', async () => {
    const c = await companyWithStaff();
    const jobId = await createJobViaApi(c, { title: 'Pipeline Role' });
    await setJobStatus(c, jobId, 'open');
    const candidates = [await createCandidateViaApi(c), await createCandidateViaApi(c), await createCandidateViaApi(c)];
    for (const candidateId of candidates) {
      // eslint-disable-next-line no-await-in-loop
      const app = await api().post(`${c.base}/applications`).set(as(c.staff.recruiter)).send({ jobId, candidateId });
      expect(app.status).toBe(201);
    }
    // Phase 2D / QA-BL-006: the pipeline lists candidates, so a plain member is now denied; the recruiter reads it.
    expect((await api().get(`${c.base}/jobs/${jobId}/pipeline`).set(as(c.staff.member))).status).toBe(403);
    const pipeline = await api().get(`${c.base}/jobs/${jobId}/pipeline`).set(as(c.staff.recruiter));
    expect(pipeline.status).toBe(200);
    const applied = pipeline.body.data.columns.find((col: { status: string }) => col.status === 'applied');
    expect(applied.count).toBe(3);

    const analytics = await api().get(`${c.base}/jobs/${jobId}/pipeline-analytics`).set(as(c.staff.owner));
    expect(analytics.status).toBe(200);
    expect(analytics.body.data.currentPipeline.totalActiveApplications).toBe(3);

    const ranking = await api().get(`${c.base}/jobs/${jobId}/ranking`).set(as(c.staff.owner));
    expect(ranking.status).toBe(200);
    expect(ranking.body.data.summary).toMatchObject({ totalApplications: 3, rankedCount: 0, unrankedCount: 3 });

    const comparison = await api().get(`${c.base}/jobs/${jobId}/candidate-comparison`).set(as(c.staff.owner));
    expect(comparison.status).toBe(200);
    expect(comparison.body.data.summary).toMatchObject({ totalApplications: 3, finalizedCount: 0, notReadyCount: 3 });

    const shortlist = await api().get(`${c.base}/jobs/${jobId}/shortlist`).set(as(c.staff.owner));
    expect(shortlist.status).toBe(200);
    expect(shortlist.body.data.shortlisted).toEqual([]);

    const collab = await api().get(`${c.base}/jobs/${jobId}/collaboration-analytics`).set(as(c.staff.recruiter));
    expect(collab.status).toBe(200);
    expect(collab.body.data.coverage.totalApplications).toBe(3);
  });

  it('[TC-JOB-056] the job read models are tenant-scoped (another org gets 404) and collaboration analytics needs analytics:view (member 403)', async () => {
    const jobId = await createJobViaApi(ctx);
    for (const path of ['pipeline', 'pipeline-analytics', 'ranking', 'candidate-comparison', 'shortlist', 'collaboration-analytics']) {
      const res = await api().get(`${other.base}/jobs/${jobId}/${path}`).set(as(other.staff.owner));
      expect({ path, status: res.status }).toEqual({ path, status: 404 });
    }
    expect((await api().get(`${ctx.base}/jobs/${jobId}/collaboration-analytics`).set(as(ctx.staff.member))).status).toBe(403);
    expect((await api().get(`${ctx.base}/jobs/${jobId}/ranking?minScore=101`).set(as(ctx.staff.owner))).status).toBe(400);
    expect((await api().get(`${ctx.base}/jobs/${jobId}/candidate-comparison?finalizedOnly=maybe`).set(as(ctx.staff.owner))).status).toBe(400);
  });
});
