/**
 * QA-6B — QA-BL-139 item 8 (confirmed functional defect): workflow rules accepted create and edit on an ARCHIVED job,
 * although an archived job is terminal and read-only (QA-BL-110) and a CLOSED job already refuses both (QA-BL-136).
 * Create and edit now answer 409 JOB_ARCHIVED and write nothing; archiving a rule stays allowed (it only switches
 * automation off), exactly as on a closed job. Reads stay allowed.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { api } from '../helpers/app';
import { as, companyWithStaff, createJobViaApi, setJobStatus, CompanyContext } from './fixtures';
import EmployerHiringWorkflowRule from '../../../src/models/EmployerHiringWorkflowRule.model';

const RULE = {
  name: 'Notify team when report is ready',
  trigger: 'report_ready',
  conditions: [{ field: 'report_available', operator: 'equals', value: 'true' }],
  actions: [{ type: 'notify_hiring_team' }],
};
const ARCHIVED = { status: 409, code: 'JOB_ARCHIVED', message: 'Job is archived and its workflow rules cannot be modified' };

describe('QA-BL-139 item 8 — workflow rules on an archived job', () => {
  let ctx: CompanyContext;
  beforeAll(async () => {
    ctx = await companyWithStaff();
  });

  it('[TC-QA6B-E139-001] creating a rule on an archived job is refused 409 JOB_ARCHIVED for every editor role and nothing is stored', async () => {
    const jobId = await createJobViaApi(ctx, { title: 'Archived Automation' });
    await setJobStatus(ctx, jobId, 'archived');
    for (const who of ['owner', 'admin', 'recruiter'] as const) {
      // eslint-disable-next-line no-await-in-loop
      const res = await api().post(`${ctx.base}/jobs/${jobId}/workflow-rules`).set(as(ctx.staff[who])).send(RULE);
      expect({ who, status: res.status, code: res.body.code, message: res.body.message }).toEqual({ who, ...ARCHIVED });
    }
    expect(await EmployerHiringWorkflowRule.countDocuments({ jobId })).toBe(0);
    const list = await api().get(`${ctx.base}/jobs/${jobId}/workflow-rules`).set(as(ctx.staff.member));
    expect(list.status).toBe(200);
    expect(list.body.data.rules).toEqual([]);
  });

  it('[TC-QA6B-E139-002] editing (including re-enabling) a rule of an archived job is refused and the rule is unchanged; archiving the rule stays allowed', async () => {
    const jobId = await createJobViaApi(ctx, { title: 'Archived Later' });
    const created = await api().post(`${ctx.base}/jobs/${jobId}/workflow-rules`).set(as(ctx.staff.recruiter)).send(RULE);
    expect(created.status).toBe(201);
    const ruleId = created.body.data.id;
    await setJobStatus(ctx, jobId, 'archived');

    for (const body of [{ name: 'Renamed' }, { enabled: false }, { enabled: true }]) {
      // eslint-disable-next-line no-await-in-loop
      const res = await api().patch(`${ctx.base}/jobs/${jobId}/workflow-rules/${ruleId}`).set(as(ctx.staff.owner)).send(body);
      expect({ body, status: res.status, code: res.body.code }).toEqual({ body, status: 409, code: 'JOB_ARCHIVED' });
    }
    expect(await EmployerHiringWorkflowRule.findById(ruleId).lean()).toMatchObject({ name: RULE.name, enabled: true, status: 'active' });

    const archived = await api().post(`${ctx.base}/jobs/${jobId}/workflow-rules/${ruleId}/archive`).set(as(ctx.staff.recruiter));
    expect(archived.status).toBe(200);
    expect(await EmployerHiringWorkflowRule.findById(ruleId).lean()).toMatchObject({ status: 'archived', enabled: false });
  });

  it('[TC-QA6B-E139-003] control: create and edit on a live (open) job are unchanged', async () => {
    const jobId = await createJobViaApi(ctx, { title: 'Live Automation' });
    await setJobStatus(ctx, jobId, 'open');
    const created = await api().post(`${ctx.base}/jobs/${jobId}/workflow-rules`).set(as(ctx.staff.recruiter)).send(RULE);
    expect(created.status).toBe(201);
    const patched = await api().patch(`${ctx.base}/jobs/${jobId}/workflow-rules/${created.body.data.id}`).set(as(ctx.staff.owner)).send({ name: 'Renamed' });
    expect(patched.status).toBe(200);
  });
});
