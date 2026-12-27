/**
 * QA-6B — QA-BL-131 (approved): a closed job can be reopened.
 *
 *  - Transition closed -> open through the existing status endpoint (POST .../jobs/:jobId/status), with the same
 *    permission that closes a job (interviews:manage: owner, admin, recruiter); recorded in EmployerJobStatusHistory
 *    with the acting membership, like every transition.
 *  - Allowed from closed: open, archived. Still illegal: closed -> paused, closed -> draft. Archived stays terminal.
 *  - Suspended and archived organizations stay read-only (409 from the central organization-access guard).
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { api } from '../helpers/app';
import { as, companyWithStaff, createJobViaApi, setJobStatus, setOrgStatus, CompanyContext, StaffRole } from './fixtures';
import EmployerJob from '../../../src/models/EmployerJob.model';
import EmployerJobStatusHistory from '../../../src/models/EmployerJobStatusHistory.model';
import { OrganizationStatus } from '../../../src/constants/organization';

async function closedJob(ctx: CompanyContext, title = 'Closed By Mistake'): Promise<string> {
  const jobId = await createJobViaApi(ctx, { title });
  await setJobStatus(ctx, jobId, 'open');
  await setJobStatus(ctx, jobId, 'closed');
  return jobId;
}

const reopen = (ctx: CompanyContext, jobId: string, who: StaffRole) =>
  api().post(`${ctx.base}/jobs/${jobId}/status`).set(as(ctx.staff[who])).send({ status: 'open' });

describe('QA-BL-131 reopen a closed job', () => {
  let ctx: CompanyContext;
  beforeAll(async () => {
    ctx = await companyWithStaff();
  });

  it('[TC-QA6B-JOB-001] owner, admin and recruiter (interviews:manage, the permission that closes a job) reopen a closed job; each reopen is recorded closed -> open with the acting membership', async () => {
    for (const who of ['owner', 'admin', 'recruiter'] as StaffRole[]) {
      // eslint-disable-next-line no-await-in-loop
      const jobId = await closedJob(ctx, `Reopened by ${who}`);
      // eslint-disable-next-line no-await-in-loop
      const res = await reopen(ctx, jobId, who);
      expect({ who, status: res.status, job: res.body.data?.job?.status }).toEqual({ who, status: 200, job: 'open' });
      // eslint-disable-next-line no-await-in-loop
      const rows = await EmployerJobStatusHistory.find({ jobId }).sort({ changedAt: 1, _id: 1 }).lean();
      expect(rows.map((r) => `${r.fromStatus}->${r.toStatus}`)).toEqual(['draft->open', 'open->closed', 'closed->open']);
      expect(rows[2].changedByMembershipId.toString()).toBe(ctx.staff[who].member._id.toString());
    }
  });

  it('[TC-QA6B-JOB-002] a role without interviews:manage (plain member) is refused 403; status and history unchanged', async () => {
    const jobId = await closedJob(ctx);
    const before = await EmployerJobStatusHistory.countDocuments({ jobId });
    expect((await reopen(ctx, jobId, 'member')).status).toBe(403);
    expect((await EmployerJob.findById(jobId).lean())!.status).toBe('closed');
    expect(await EmployerJobStatusHistory.countDocuments({ jobId })).toBe(before);
  });

  it('[TC-QA6B-JOB-003] a reopened job is editable again and can be closed again; closed -> paused/draft stay illegal and an archived job stays terminal', async () => {
    const jobId = await closedJob(ctx);
    for (const status of ['paused', 'draft']) {
      // eslint-disable-next-line no-await-in-loop
      const res = await api().post(`${ctx.base}/jobs/${jobId}/status`).set(as(ctx.staff.owner)).send({ status });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe(`Cannot transition job from "closed" to "${status}"`);
    }
    expect((await reopen(ctx, jobId, 'owner')).status).toBe(200);
    const edit = await api().put(`${ctx.base}/jobs/${jobId}`).set(as(ctx.staff.recruiter)).send({ title: 'Reopened And Edited' });
    expect(edit.status).toBe(200);
    expect(edit.body.data.job.title).toBe('Reopened And Edited');
    await setJobStatus(ctx, jobId, 'closed');

    const archived = await closedJob(ctx, 'Archived Role');
    await setJobStatus(ctx, archived, 'archived');
    const res = await reopen(ctx, archived, 'owner');
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Cannot transition job from "archived" to "open"');
    expect((await EmployerJob.findById(archived).lean())!.status).toBe('archived');
  });

  it('[TC-QA6B-JOB-004] suspended and archived organizations stay read-only: reopening is refused 409 and nothing is recorded', async () => {
    for (const status of [OrganizationStatus.SUSPENDED, OrganizationStatus.ARCHIVED]) {
      // eslint-disable-next-line no-await-in-loop
      const org = await companyWithStaff();
      // eslint-disable-next-line no-await-in-loop
      const jobId = await closedJob(org);
      // eslint-disable-next-line no-await-in-loop
      await setOrgStatus(org, status);
      // eslint-disable-next-line no-await-in-loop
      const before = await EmployerJobStatusHistory.countDocuments({ jobId });
      // eslint-disable-next-line no-await-in-loop
      const res = await reopen(org, jobId, 'owner');
      expect({ status, code: res.status, message: res.body.message }).toEqual({
        status,
        code: 409,
        message: status === OrganizationStatus.SUSPENDED ? 'Organization is suspended' : 'Organization is archived',
      });
      // eslint-disable-next-line no-await-in-loop
      expect((await EmployerJob.findById(jobId).lean())!.status).toBe('closed');
      // eslint-disable-next-line no-await-in-loop
      expect(await EmployerJobStatusHistory.countDocuments({ jobId })).toBe(before);
    }
  });

  it('[TC-QA6B-JOB-005] a reopen racing an archive of the same closed job: exactly one succeeds and the history stays a single chain', async () => {
    const jobId = await closedJob(ctx);
    const results = await Promise.all(
      ['open', 'archived'].map((status) => api().post(`${ctx.base}/jobs/${jobId}/status`).set(as(ctx.staff.owner)).send({ status }))
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const final = (await EmployerJob.findById(jobId).lean())!.status;
    const rows = await EmployerJobStatusHistory.find({ jobId }).sort({ changedAt: 1, _id: 1 }).lean();
    expect(rows.map((r) => `${r.fromStatus}->${r.toStatus}`)).toEqual(['draft->open', 'open->closed', `closed->${final}`]);
  });
});
