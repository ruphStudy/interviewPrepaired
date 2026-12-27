/**
 * QA Phase 2D — closed jobs (QA-BL-110 follow-up) and explicit integration re-enablement (QA-BL-099 follow-up).
 *
 * Approved policies:
 *  - "Closed jobs should prevent normal mutations, with authorized reopening where supported." A closed job's posting
 *    fields and job description are frozen (409 JOB_CLOSED); closed -> archived stays available; reopening a CLOSED
 *    job is not a supported transition (PAUSED is the reversible state). Existing applications keep moving.
 *  - "Integration re-enablement must be authorized, validated and audited." POST .../integrations/:id/enable is the
 *    only way back from `disabled`; it runs the validate check, switches conditionally and writes an audit row.
 *
 * Real records over HTTP; the webhook target is a local 127.0.0.1 receiver (never a real host), the failing target
 * is a private-range IP literal refused by the SSRF guard without any network call.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import http from 'http';
import { AddressInfo } from 'net';
import { api } from '../helpers/app';
import { as, companyWithStaff, createCandidateViaApi, createJobViaApi, JD_TEXT, setJobStatus, setOrgStatus } from './fixtures';
import { OrganizationStatus } from '../../../src/constants/organization';
import EmployerJob from '../../../src/models/EmployerJob.model';
import EmployerJobStatusHistory from '../../../src/models/EmployerJobStatusHistory.model';
import EmployerJobDescriptionSource from '../../../src/models/EmployerJobDescriptionSource.model';
import EmployerIntegrationConnection from '../../../src/models/EmployerIntegrationConnection.model';
import { OrganizationProvisioningAudit } from '../../../src/models/OrganizationProvisioningAudit.model';
import { intercept, raceBarrier, restoreRaceBarriers, sameId } from '../../defects/helpers/raceBarrier';

afterEach(() => {
  restoreRaceBarriers();
  jest.restoreAllMocks();
});

describe('QA-BL-110 follow-up — closed jobs refuse normal mutations', () => {
  it('[TC-JOB-P2D-001] QA-BL-110: PUT on a closed job is 409 JOB_CLOSED for every editor role; the job stays readable and unchanged', async () => {
    const ctx = await companyWithStaff();
    const jobId = await createJobViaApi(ctx, { title: 'Closed Role' });
    await setJobStatus(ctx, jobId, 'open');
    await setJobStatus(ctx, jobId, 'closed');

    for (const who of [ctx.staff.owner, ctx.staff.admin, ctx.staff.recruiter]) {
      const res = await api().put(`${ctx.base}/jobs/${jobId}`).set(as(who)).send({ title: 'Edited After Close', openings: 3 });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('JOB_CLOSED');
      expect(res.body.message).toBe('Job is closed and cannot be modified');
    }
    // A view-only member is still refused by permission first, not by the job state.
    expect((await api().put(`${ctx.base}/jobs/${jobId}`).set(as(ctx.staff.member)).send({ title: 'x' })).status).toBe(403);

    const stored = (await EmployerJob.findById(jobId).lean())!;
    expect(stored.title).toBe('Closed Role');
    expect(stored.openings).toBeUndefined();
    const read = await api().get(`${ctx.base}/jobs/${jobId}`).set(as(ctx.staff.member)).expect(200);
    expect(read.body.data.job).toMatchObject({ status: 'closed', title: 'Closed Role' });
    await api().get(`${ctx.base}/jobs/${jobId}/status-history`).set(as(ctx.staff.member)).expect(200);

    // Draft, open and paused jobs stay editable (the rule is not over-broad).
    const live = await createJobViaApi(ctx, { title: 'Live Role' });
    for (const status of [null, 'open', 'paused']) {
      if (status) await setJobStatus(ctx, live, status);
      const res = await api().put(`${ctx.base}/jobs/${live}`).set(as(ctx.staff.recruiter)).send({ title: `Live Role ${status ?? 'draft'}` });
      expect(res.status).toBe(200);
    }
  });

  // QA-6B (QA-BL-131, approved): closed -> open is now the supported reopen (covered by TC-QA6B-JOB-*); this test keeps
  // asserting the transitions that stay illegal from closed (paused, draft) and the rest of the original contract.
  it('[TC-JOB-P2D-002] QA-BL-110: closed -> archived stays available; closed -> paused/draft stay illegal; paused -> open is the authorized, recorded reopen', async () => {
    const ctx = await companyWithStaff();
    const closed = await createJobViaApi(ctx, { title: 'Closed For Good' });
    await setJobStatus(ctx, closed, 'open');
    await setJobStatus(ctx, closed, 'closed');
    for (const status of ['paused', 'draft']) {
      const res = await api().post(`${ctx.base}/jobs/${closed}/status`).set(as(ctx.staff.owner)).send({ status });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe(`Cannot transition job from "closed" to "${status}"`);
    }
    expect((await EmployerJob.findById(closed).lean())!.status).toBe('closed');

    const paused = await createJobViaApi(ctx, { title: 'Paused Role' });
    await setJobStatus(ctx, paused, 'open');
    await setJobStatus(ctx, paused, 'paused');
    // The status endpoint (the reopen path) requires interviews:manage — a view-only member is refused.
    expect((await api().post(`${ctx.base}/jobs/${paused}/status`).set(as(ctx.staff.member)).send({ status: 'open' })).status).toBe(403);
    expect((await EmployerJob.findById(paused).lean())!.status).toBe('paused');
    const reopened = await api().post(`${ctx.base}/jobs/${paused}/status`).set(as(ctx.staff.recruiter)).send({ status: 'open' });
    expect(reopened.status).toBe(200);
    const latest = await EmployerJobStatusHistory.findOne({ jobId: paused }).sort({ changedAt: -1, _id: -1 }).lean();
    expect(latest).toMatchObject({ fromStatus: 'paused', toStatus: 'open' });
    expect(latest!.changedByMembershipId.toString()).toBe(ctx.staff.recruiter.member._id.toString());

    // The closed job can still be archived, and is then terminal.
    await setJobStatus(ctx, closed, 'archived');
    const history = await EmployerJobStatusHistory.find({ jobId: closed }).sort({ changedAt: 1, _id: 1 }).lean();
    expect(history.map((h) => `${h.fromStatus}->${h.toStatus}`)).toEqual(['draft->open', 'open->closed', 'closed->archived']);
  });

  it('[TC-JOB-P2D-003] QA-BL-110: an edit racing a close never modifies the job after it was closed (409 JOB_CLOSED)', async () => {
    const ctx = await companyWithStaff();
    const jobId = await createJobViaApi(ctx, { title: 'Racing Role' });
    await setJobStatus(ctx, jobId, 'open');
    // Both requests load the job while it is open; the close's write lands first, then the edit tries to write.
    let closeSaved!: () => void;
    const closed = new Promise<void>((resolve) => (closeSaved = resolve));
    intercept({ model: 'EmployerJob', op: 'save', where: (d) => sameId(d._id, jobId) && d.get('status') !== 'closed' }, async (proceed) => {
      await closed;
      return proceed();
    });
    intercept({ model: 'EmployerJob', op: 'save', where: (d) => sameId(d._id, jobId) && d.get('status') === 'closed' }, async (proceed) => {
      try {
        return await proceed();
      } finally {
        closeSaved();
      }
    });
    const [edit, close] = await Promise.all([
      api().put(`${ctx.base}/jobs/${jobId}`).set(as(ctx.staff.owner)).send({ title: 'Edited While Closing' }),
      api().post(`${ctx.base}/jobs/${jobId}/status`).set(as(ctx.staff.admin)).send({ status: 'closed' }),
    ]);
    expect(close.status).toBe(200);
    expect(edit.status).toBe(409);
    expect(edit.body.code).toBe('JOB_CLOSED');
    const stored = (await EmployerJob.findById(jobId).lean())!;
    expect(stored).toMatchObject({ status: 'closed', title: 'Racing Role' });
  });

  it('[TC-JOB-P2D-004] QA-BL-110: a closed job refuses a new job-description version (409 JOB_CLOSED) but its job description stays readable', async () => {
    const ctx = await companyWithStaff();
    const jobId = await createJobViaApi(ctx, { title: 'JD Role' });
    await api().post(`${ctx.base}/jobs/${jobId}/jd`).set(as(ctx.staff.owner)).send({ rawText: JD_TEXT, sourceType: 'pasted' }).expect(201);
    await setJobStatus(ctx, jobId, 'open');
    await setJobStatus(ctx, jobId, 'closed');

    const res = await api().post(`${ctx.base}/jobs/${jobId}/jd`).set(as(ctx.staff.recruiter)).send({ rawText: `${JD_TEXT} Updated.`, sourceType: 'pasted' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('JOB_CLOSED');
    expect(await EmployerJobDescriptionSource.countDocuments({ jobId })).toBe(1);
    await api().get(`${ctx.base}/jobs/${jobId}/jd`).set(as(ctx.staff.member)).expect(200);
  });

  it('[TC-JOB-P2D-005] QA-BL-110: a closed job takes no new application, but an existing application still moves through the pipeline', async () => {
    const ctx = await companyWithStaff();
    const jobId = await createJobViaApi(ctx, { title: 'Pipeline Role' });
    await setJobStatus(ctx, jobId, 'open');
    const first = await createCandidateViaApi(ctx);
    const second = await createCandidateViaApi(ctx);
    const created = await api().post(`${ctx.base}/applications`).set(as(ctx.staff.owner)).send({ jobId, candidateId: first, source: 'referral' }).expect(201);
    const applicationId = created.body.data.application.id as string;
    await setJobStatus(ctx, jobId, 'closed');

    const late = await api().post(`${ctx.base}/applications`).set(as(ctx.staff.owner)).send({ jobId, candidateId: second, source: 'referral' });
    expect(late.status).toBe(409);
    const moved = await api().post(`${ctx.base}/applications/${applicationId}/status`).set(as(ctx.staff.recruiter)).send({ status: 'screening' });
    expect(moved.status).toBe(200);
    expect(moved.body.data.application.status).toBe('screening');
  });

  it('[TC-JOB-P2D-006] QA-BL-110: another organization cannot edit or close the job (404) and the job is unchanged', async () => {
    const a = await companyWithStaff();
    const b = await companyWithStaff();
    const jobId = await createJobViaApi(a, { title: 'Tenant Role' });
    await setJobStatus(a, jobId, 'open');
    expect((await api().put(`${b.base}/jobs/${jobId}`).set(as(b.staff.owner)).send({ title: 'Hijack' })).status).toBe(404);
    expect((await api().post(`${b.base}/jobs/${jobId}/status`).set(as(b.staff.owner)).send({ status: 'closed' })).status).toBe(404);
    expect(await EmployerJob.findById(jobId).lean()).toMatchObject({ title: 'Tenant Role', status: 'open' });
  });
});

describe('QA-BL-099 follow-up — explicit, validated, audited integration re-enablement', () => {
  let receiver: http.Server;
  let receiverUrl: string;
  beforeAll(async () => {
    receiver = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200);
        res.end('{}');
      });
    });
    await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
    receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => receiver.close(() => resolve()));
  });

  async function disabledConnection(ctx: Awaited<ReturnType<typeof companyWithStaff>>, config: Record<string, unknown> = { baseUrl: receiverUrl }) {
    const created = await api().post(`${ctx.base}/integrations`).set(as(ctx.staff.owner)).send({ type: 'webhook', provider: 'generic', name: 'Hook', config }).expect(201);
    const id = created.body.data.id as string;
    await api().post(`${ctx.base}/integrations/${id}/disable`).set(as(ctx.staff.owner)).expect(200);
    return id;
  }
  const audits = (orgId: string) =>
    OrganizationProvisioningAudit.find({ organizationId: orgId, action: 'integration_connection_reenabled' }).sort({ createdAt: 1, _id: 1 }).lean();

  it('[TC-INTG-P2D-001] QA-BL-099: an authorized enable validates the target, re-activates the connection and records a success audit with actor, previous status and validation result', async () => {
    const ctx = await companyWithStaff();
    const id = await disabledConnection(ctx);
    const res = await api().post(`${ctx.base}/integrations/${id}/enable`).set(as(ctx.staff.admin));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id, status: 'active', available: true, reason: 'ok', previousStatus: 'disabled' });
    expect(JSON.stringify(res.body)).not.toMatch(/secretConfigEncrypted|signingSecret/);

    const stored = (await EmployerIntegrationConnection.findById(id).lean())!;
    expect(stored.status).toBe('active');
    expect(stored.lastValidatedAt).toBeInstanceOf(Date);
    expect(stored.updatedByMembershipId!.toString()).toBe(ctx.staff.admin.member._id.toString());

    const rows = await audits(ctx.orgId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'success' });
    expect(rows[0].actorUserId!.toString()).toBe(ctx.staff.admin.user._id.toString());
    expect(rows[0].createdAt).toBeInstanceOf(Date);
    expect(rows[0].metadata).toMatchObject({
      connectionId: id,
      connectionType: 'webhook',
      provider: 'generic',
      actorMembershipId: ctx.staff.admin.member._id.toString(),
      previousStatus: 'disabled',
      validation: { available: true, reason: 'ok' },
      outcome: 'enabled',
    });
    expect(JSON.stringify(rows[0].metadata)).not.toMatch(/secret/i);
  });

  it('[TC-INTG-P2D-002] QA-BL-099: enabling a connection that is not disabled (active or error) is 409 INTEGRATION_NOT_DISABLED, nothing changes and no audit row is written', async () => {
    const ctx = await companyWithStaff();
    const created = await api().post(`${ctx.base}/integrations`).set(as(ctx.staff.owner)).send({ type: 'webhook', provider: 'generic', name: 'Hook', config: { baseUrl: receiverUrl } }).expect(201);
    const id = created.body.data.id as string;
    const active = await api().post(`${ctx.base}/integrations/${id}/enable`).set(as(ctx.staff.owner));
    expect(active.status).toBe(409);
    expect(active.body.code).toBe('INTEGRATION_NOT_DISABLED');

    await EmployerIntegrationConnection.updateOne({ _id: id }, { $set: { status: 'error', lastError: 'earlier failure' } });
    const errored = await api().post(`${ctx.base}/integrations/${id}/enable`).set(as(ctx.staff.owner));
    expect(errored.status).toBe(409);
    expect(errored.body.code).toBe('INTEGRATION_NOT_DISABLED');
    expect(await EmployerIntegrationConnection.findById(id).lean()).toMatchObject({ status: 'error', lastError: 'earlier failure' });
    expect(await audits(ctx.orgId)).toHaveLength(0);
  });

  it('[TC-INTG-P2D-003] QA-BL-099: a failing validation (SSRF-refused private target, or no endpoint configured) is 422 INTEGRATION_VALIDATION_FAILED; the connection stays disabled and the failed attempt is audited', async () => {
    const ctx = await companyWithStaff();
    // QA-BL-420 (QA-6C): a provider with a disabled connection refuses new connections, so the second (unconfigured)
    // connection is created while the first is still active, then it is disabled too.
    const second = await api().post(`${ctx.base}/integrations`).set(as(ctx.staff.owner)).send({ type: 'webhook', provider: 'generic', name: 'Hook 2', config: {} }).expect(201);
    const unconfigured = second.body.data.id as string;
    const unsafe = await disabledConnection(ctx);
    await api().post(`${ctx.base}/integrations/${unconfigured}/disable`).set(as(ctx.staff.owner)).expect(200);
    // A target that would have been refused at configuration time (private network) — checked again on enable.
    await EmployerIntegrationConnection.updateOne({ _id: unsafe }, { $set: { 'config.baseUrl': 'http://10.0.0.5/hook' } });
    const res = await api().post(`${ctx.base}/integrations/${unsafe}/enable`).set(as(ctx.staff.owner));
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('INTEGRATION_VALIDATION_FAILED');
    expect(res.body.message).toBe('Integration validation failed: This URL resolves to a disallowed network address');
    const stored = (await EmployerIntegrationConnection.findById(unsafe).lean())!;
    expect(stored.status).toBe('disabled');
    expect(stored.lastError).toBe('This URL resolves to a disallowed network address');

    const res2 = await api().post(`${ctx.base}/integrations/${unconfigured}/enable`).set(as(ctx.staff.owner));
    expect(res2.status).toBe(422);
    expect(res2.body.message).toBe('Integration validation failed: not_configured');
    expect((await EmployerIntegrationConnection.findById(unconfigured).lean())!.status).toBe('disabled');

    const rows = await audits(ctx.orgId);
    expect(rows.map((r) => [r.status, (r.metadata as Record<string, unknown>).outcome])).toEqual([
      ['failed', 'validation_failed'],
      ['failed', 'validation_failed'],
    ]);
    expect(rows[0].metadata).toMatchObject({ previousStatus: 'disabled', validation: { available: false, reason: 'This URL resolves to a disallowed network address' } });
  });

  it('[TC-INTG-P2D-004] QA-BL-099: enable requires organization:update (recruiter/trainer/member 403), another organization gets 404, a suspended organization gets 409 — the connection stays disabled', async () => {
    const ctx = await companyWithStaff();
    const other = await companyWithStaff();
    const id = await disabledConnection(ctx);
    for (const who of [ctx.staff.recruiter, ctx.staff.trainer, ctx.staff.member, ctx.outsider]) {
      expect((await api().post(`${ctx.base}/integrations/${id}/enable`).set(as(who))).status).toBe(403);
    }
    expect((await api().post(`${other.base}/integrations/${id}/enable`).set(as(other.staff.owner))).status).toBe(404);
    expect((await api().post(`${ctx.base}/integrations/${id}/enable`)).status).toBe(401);
    await setOrgStatus(ctx, OrganizationStatus.SUSPENDED);
    const suspended = await api().post(`${ctx.base}/integrations/${id}/enable`).set(as(ctx.staff.owner));
    expect(suspended.status).toBe(409);
    expect((await EmployerIntegrationConnection.findById(id).lean())!.status).toBe('disabled');
    expect(await audits(ctx.orgId)).toHaveLength(0);
    expect(await audits(other.orgId)).toHaveLength(0);
  });

  it('[TC-INTG-P2D-005] QA-BL-099: two simultaneous enables — exactly one switches the connection (200), the other is 409 INTEGRATION_STATUS_CHANGED; both attempts are audited', async () => {
    const ctx = await companyWithStaff();
    const id = await disabledConnection(ctx);
    // Both requests have passed the "is disabled" check and the validation before either writes the switch.
    raceBarrier({ model: 'EmployerIntegrationConnection', op: 'findOneAndUpdate', where: (f) => sameId(f._id, id) && f.status === 'disabled' });
    const results = await Promise.all([ctx.staff.owner, ctx.staff.admin].map((who) => api().post(`${ctx.base}/integrations/${id}/enable`).set(as(who))));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)!.body.code).toBe('INTEGRATION_STATUS_CHANGED');
    expect((await EmployerIntegrationConnection.findById(id).lean())!.status).toBe('active');
    const rows = await audits(ctx.orgId);
    expect(rows.map((r) => `${r.status}:${(r.metadata as Record<string, unknown>).outcome}`).sort()).toEqual(['failed:status_changed', 'success:enabled']);
  });

  it('[TC-INTG-P2D-006] QA-BL-099: validate still never re-enables; after an explicit enable the connection can be disabled and enabled again', async () => {
    const ctx = await companyWithStaff();
    const id = await disabledConnection(ctx);
    const validated = await api().post(`${ctx.base}/integrations/${id}/validate`).set(as(ctx.staff.owner)).expect(200);
    expect(validated.body.data).toMatchObject({ available: true, status: 'disabled' });
    await api().post(`${ctx.base}/integrations/${id}/enable`).set(as(ctx.staff.owner)).expect(200);
    await api().post(`${ctx.base}/integrations/${id}/disable`).set(as(ctx.staff.owner)).expect(200);
    await api().post(`${ctx.base}/integrations/${id}/enable`).set(as(ctx.staff.owner)).expect(200);
    expect((await EmployerIntegrationConnection.findById(id).lean())!.status).toBe('active');
    expect((await audits(ctx.orgId)).map((r) => r.status)).toEqual(['success', 'success']);
  });
});

describe('QA-BL-420 (QA-6C approved policy) — a disabled integration is an organization-level block for its provider', () => {
  let receiver: http.Server;
  let receiverUrl: string;
  beforeAll(async () => {
    receiver = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200);
        res.end('{}');
      });
    });
    await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
    receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => receiver.close(() => resolve()));
  });
  const reenableAudits = (orgId: string) =>
    OrganizationProvisioningAudit.find({ organizationId: orgId, action: 'integration_connection_reenabled' }).sort({ createdAt: 1, _id: 1 }).lean();

  it('[TC-QA6C-POL-001] QA-BL-420: a new connection for a provider with a disabled connection is 409 INTEGRATION_PROVIDER_DISABLED; other providers and other organizations are unaffected; after the audited re-enable a new connection is allowed', async () => {
    const ctx = await companyWithStaff();
    const other = await companyWithStaff();
    const created = await api().post(`${ctx.base}/integrations`).set(as(ctx.staff.owner)).send({ type: 'webhook', provider: 'generic', name: 'Hook', config: { baseUrl: receiverUrl } }).expect(201);
    const id = created.body.data.id as string;
    await api().post(`${ctx.base}/integrations/${id}/disable`).set(as(ctx.staff.owner)).expect(200);

    for (const who of [ctx.staff.owner, ctx.staff.admin]) {
      const bypass = await api().post(`${ctx.base}/integrations`).set(as(who)).send({ type: 'webhook', provider: 'generic', name: 'Hook again', config: { baseUrl: receiverUrl } });
      expect(bypass.status).toBe(409);
      expect(bypass.body.code).toBe('INTEGRATION_PROVIDER_DISABLED');
      expect(bypass.body.message).toMatch(/disabled generic integration connection .*Re-enable that connection/);
    }
    expect(await EmployerIntegrationConnection.countDocuments({ organizationId: ctx.orgId })).toBe(1);

    await api().post(`${ctx.base}/integrations`).set(as(ctx.staff.owner)).send({ type: 'ats', provider: 'custom', name: 'ATS', config: { baseUrl: receiverUrl } }).expect(201);
    await api().post(`${other.base}/integrations`).set(as(other.staff.owner)).send({ type: 'webhook', provider: 'generic', name: 'Hook', config: { baseUrl: receiverUrl } }).expect(201);

    await api().post(`${ctx.base}/integrations/${id}/enable`).set(as(ctx.staff.admin)).expect(200);
    expect((await reenableAudits(ctx.orgId)).map((r) => r.status)).toEqual(['success']);
    await api().post(`${ctx.base}/integrations`).set(as(ctx.staff.owner)).send({ type: 'webhook', provider: 'generic', name: 'Hook 2', config: { baseUrl: receiverUrl } }).expect(201);
  });

  it('[TC-QA6C-POL-002] QA-BL-420: a disabled connection whose provider reported not_configured becomes re-enable-able once configured (custom ATS endpoint added; calendar adapter reporting configured) — validated and audited', async () => {
    const ctx = await companyWithStaff();
    const ats = await api().post(`${ctx.base}/integrations`).set(as(ctx.staff.owner)).send({ type: 'ats', provider: 'custom', name: 'ATS', config: {} }).expect(201);
    const atsId = ats.body.data.id as string;
    await api().post(`${ctx.base}/integrations/${atsId}/disable`).set(as(ctx.staff.owner)).expect(200);
    const notConfigured = await api().post(`${ctx.base}/integrations/${atsId}/enable`).set(as(ctx.staff.owner));
    expect(notConfigured.status).toBe(422);
    expect(notConfigured.body.message).toBe('Integration validation failed: not_configured');
    await api().patch(`${ctx.base}/integrations/${atsId}`).set(as(ctx.staff.owner)).send({ config: { baseUrl: receiverUrl } }).expect(200);
    const enabled = await api().post(`${ctx.base}/integrations/${atsId}/enable`).set(as(ctx.staff.owner));
    expect(enabled.status).toBe(200);
    expect(enabled.body.data).toMatchObject({ status: 'active', available: true });

    const cal = await api().post(`${ctx.base}/integrations`).set(as(ctx.staff.owner)).send({ type: 'calendar', provider: 'google_calendar', name: 'Cal', config: { calendarId: 'primary' } }).expect(201);
    const calId = cal.body.data.id as string;
    await api().post(`${ctx.base}/integrations/${calId}/disable`).set(as(ctx.staff.owner)).expect(200);
    expect((await api().post(`${ctx.base}/integrations/${calId}/enable`).set(as(ctx.staff.owner))).status).toBe(422);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { UnconfiguredCalendarProvider } = require('../../../src/integrations/CalendarProvider');
    jest.spyOn(UnconfiguredCalendarProvider.prototype, 'validateConnection').mockResolvedValue({ synced: true, reason: 'ok' });
    const calEnabled = await api().post(`${ctx.base}/integrations/${calId}/enable`).set(as(ctx.staff.owner));
    expect(calEnabled.status).toBe(200);
    expect(calEnabled.body.data.status).toBe('active');

    const rows = await reenableAudits(ctx.orgId);
    expect(rows.map((r) => `${r.status}:${(r.metadata as Record<string, unknown>).outcome}`)).toEqual([
      'failed:validation_failed',
      'success:enabled',
      'failed:validation_failed',
      'success:enabled',
    ]);
    expect(rows[3].metadata).toMatchObject({ provider: 'google_calendar', previousStatus: 'disabled', validation: { available: true } });
  });
});
