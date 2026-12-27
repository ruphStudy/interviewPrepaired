/**
 * QA Phase 2, group F (employer jobs, candidates, resumes, people import, recruiters) — confirmed product defects.
 * Each test asserts the CORRECT behaviour and is expected to FAIL until the defect is fixed. Do not weaken them.
 * Placeholder bug ids (QA-BL-P2-F<n>) are renumbered centrally.
 */
jest.mock('express-rate-limit', () => require('../api/helpers/rateLimitPassthrough'));

import { api } from '../api/helpers/app';
import { captureEmails } from '../api/helpers/emailSink';
import EmployerJob from '../../src/models/EmployerJob.model';
import EmployerJobStatusHistory from '../../src/models/EmployerJobStatusHistory.model';
import EmployerCandidateResumeSource from '../../src/models/EmployerCandidateResumeSource.model';
import EmployerCandidateResumeAnalysis from '../../src/models/EmployerCandidateResumeAnalysis.model';
import EmployerHiringWorkflowRule from '../../src/models/EmployerHiringWorkflowRule.model';
import OrganizationInvitation from '../../src/models/OrganizationInvitation.model';
import { OrganizationType } from '../../src/constants/organization';
import { companyWithStaff, as, createJobViaApi, setJobStatus, createCandidateViaApi, CompanyContext, csv, testEmail } from '../api/employer/fixtures';
import { Gate, intercept, raceBarrier, restoreRaceBarriers, sameId } from './helpers/raceBarrier';
import { OrganizationInvitationStatus } from '../../src/constants/organizationInvitation';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { startOpenAIMock } = require('../../../qa/mocks/openai-server');

interface OpenAIMock {
  baseURL: string;
  addFixture(f: { match?: RegExp | string; content?: unknown }): void;
  close(): Promise<void>;
}
let mock: OpenAIMock;
let previousBase: string | undefined;
let ctx: CompanyContext;
beforeAll(async () => {
  mock = await startOpenAIMock({ port: 0 });
  previousBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL = mock.baseURL;
  ctx = await companyWithStaff();
});
afterAll(async () => {
  process.env.OPENAI_BASE_URL = previousBase;
  await mock.close();
});
afterEach(() => restoreRaceBarriers());

describe('QA-BL-064: rejected uploads (wrong type, too large) answer 500 instead of a 4xx', () => {
  it('[TC-RES-016] QA-BL-064: a resume with a disallowed extension is a 400 (not a 500) and nothing is stored', async () => {
    const id = await createCandidateViaApi(ctx);
    const res = await api()
      .post(`${ctx.base}/candidates/${id}/resumes`)
      .set(as(ctx.staff.owner))
      .attach('resume', Buffer.from('MZ fake binary'), { filename: 'resume.exe', contentType: 'application/octet-stream' });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Unsupported file type. Supported types: .pdf, .docx, .doc, .txt');
    expect(await EmployerCandidateResumeSource.countDocuments({ candidateId: id })).toBe(0);
  });

  // Phase 2C: one platform rule for oversized uploads, 413 FILE_TOO_LARGE (same as TC-KB-903, TC-IV-FILE-004,
  // TC-QIMP-018); the resume service's own size check was aligned to 413 as well.
  it('[TC-RES-017] QA-BL-064: a resume over the 5 MB limit is a 413 FILE_TOO_LARGE, not a 500, and nothing is stored', async () => {
    const id = await createCandidateViaApi(ctx);
    const res = await api()
      .post(`${ctx.base}/candidates/${id}/resumes`)
      .set(as(ctx.staff.owner))
      .attach('resume', Buffer.alloc(5 * 1024 * 1024 + 1, 65), { filename: 'huge.txt', contentType: 'text/plain' });
    expect(res.status).toBe(413);
    expect(res.body.code).toBe('FILE_TOO_LARGE');
    expect(await EmployerCandidateResumeSource.countDocuments({ candidateId: id })).toBe(0);
  });

  it('[TC-RES-018] QA-BL-064: a resume whose MIME type contradicts its extension (.pdf sent as text/html) is a 400, not a 500', async () => {
    const id = await createCandidateViaApi(ctx);
    const res = await api()
      .post(`${ctx.base}/candidates/${id}/resumes`)
      .set(as(ctx.staff.owner))
      .attach('resume', Buffer.from('<html></html>'), { filename: 'cv.pdf', contentType: 'text/html' });
    expect(res.status).toBe(400);
  });

  it('[TC-PPL-013] QA-BL-064: employer people import with a .txt file is a 400 (not a 500)', async () => {
    const res = await api()
      .post(`${ctx.base}/employer-people/import/preview`)
      .set(as(ctx.staff.owner))
      .attach('file', csv([['name', 'email', 'userType']]), { filename: 'people.txt', contentType: 'text/plain' });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Unsupported file type. Supported types: .csv, .xlsx');
  });

  it('[TC-PPL-014] QA-BL-064: institute people import with a .json file is a 400 (not a 500)', async () => {
    const inst = await companyWithStaff({ type: OrganizationType.INSTITUTE });
    const res = await api()
      .post(`${inst.base}/people/import/commit`)
      .set(as(inst.staff.owner))
      .attach('file', Buffer.from('[]'), { filename: 'people.json', contentType: 'application/json' });
    expect(res.status).toBe(400);
  });
});

describe('QA-BL-094: hiring workflow rules crash (500) on null condition/action entries', () => {
  it('[TC-JOB-057] QA-BL-094: creating a rule with actions: [null] is a 400, not a 500, and stores nothing', async () => {
    const jobId = await createJobViaApi(ctx);
    const res = await api().post(`${ctx.base}/jobs/${jobId}/workflow-rules`).set(as(ctx.staff.owner)).send({ name: 'Broken', trigger: 'report_ready', actions: [null] });
    expect(res.status).toBe(400);
    expect(await EmployerHiringWorkflowRule.countDocuments({ jobId })).toBe(0);
  });

  it('[TC-JOB-058] QA-BL-094: updating a rule with conditions: [null] is a 400, not a 500, and leaves the rule unchanged', async () => {
    const jobId = await createJobViaApi(ctx);
    const created = await api()
      .post(`${ctx.base}/jobs/${jobId}/workflow-rules`)
      .set(as(ctx.staff.owner))
      .send({ name: 'Valid', trigger: 'report_ready', actions: [{ type: 'notify_hiring_team' }] });
    expect(created.status).toBe(201);
    const res = await api().patch(`${ctx.base}/jobs/${jobId}/workflow-rules/${created.body.data.id}`).set(as(ctx.staff.owner)).send({ conditions: [null] });
    expect(res.status).toBe(400);
    expect((await EmployerHiringWorkflowRule.findById(created.body.data.id).lean())?.conditions).toEqual([]);
  });
});

describe('QA-BL-053: candidate privacy anonymisation leaves personal data in derived records', () => {
  it('[TC-CAND-029] QA-BL-053: after anonymisation the stored talent profile no longer returns the candidate\'s real name or email', async () => {
    const email = testEmail('f-pii');
    const id = await createCandidateViaApi(ctx, { firstName: 'Priya', lastName: 'Private', email });
    await api().post(`${ctx.base}/candidates/${id}/talent-profile/build`).set(as(ctx.staff.owner)).expect(200);
    await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.owner)).expect(200);
    const res = await api().get(`${ctx.base}/candidates/${id}/talent-profile`).set(as(ctx.staff.owner));
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain(email);
    expect(JSON.stringify(res.body)).not.toContain('Priya Private');
  });

  it('[TC-RES-019] QA-BL-053: after anonymisation no parsed resume profile (name, email, phone) is retained for the candidate', async () => {
    mock.addFixture({
      match: /expert resume\/CV parser/,
      content: { name: { fullName: 'Pia Parsed', firstName: 'Pia', lastName: 'Parsed' }, contact: { email: 'pia.parsed@qa.example.com', phone: '+1 555 0142' }, skills: ['Go'], confidence: { overall: 0.8, ambiguousSections: [] } },
    });
    const id = await createCandidateViaApi(ctx);
    await api().post(`${ctx.base}/candidates/${id}/resumes`).set(as(ctx.staff.owner)).attach('resume', Buffer.from('Pia Parsed pia.parsed@qa.example.com'), { filename: 'cv.txt', contentType: 'text/plain' }).expect(201);
    await api().post(`${ctx.base}/candidates/${id}/resumes/analyze`).set(as(ctx.staff.owner)).expect(200);
    await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.owner)).expect(200);
    const leftovers = await EmployerCandidateResumeAnalysis.find({ candidateId: id }).lean();
    expect(JSON.stringify(leftovers)).not.toContain('pia.parsed@qa.example.com');
    expect(JSON.stringify(leftovers)).not.toContain('Pia Parsed');
  });
});

describe('QA-BL-110: an archived job can still be edited', () => {
  it('[TC-JOB-059] QA-BL-110: PUT on an archived job is refused with 409 and the job is unchanged', async () => {
    const jobId = await createJobViaApi(ctx, { title: 'Archived Role' });
    await setJobStatus(ctx, jobId, 'archived');
    const res = await api().put(`${ctx.base}/jobs/${jobId}`).set(as(ctx.staff.owner)).send({ title: 'Edited After Archive' });
    expect(res.status).toBe(409);
    expect((await EmployerJob.findById(jobId).lean())?.title).toBe('Archived Role');
  });
});

describe('QA-BL-092: concurrent invitations create duplicate pending invitations', () => {
  it('[TC-REC-003] QA-BL-092: three simultaneous recruiter invitations of one email leave exactly one pending invitation (one live link)', async () => {
    const mail = captureEmails();
    try {
      const email = testEmail('f-rec-race');
      // Deterministic interleaving. The email has no account yet, so the first request creates it; requests that also
      // found no account would lose that insert (409) and never reach the invitation step, which made this test pass
      // or fail by timing. So: later account lookups for this email wait until the first request has created the
      // account (or the timeout passes), and the first two invitation inserts then wait for each other — while the
      // defect is open, two requests pass the "already pending?" check before either writes.
      const accountCreated = new Gate(Number.POSITIVE_INFINITY);
      let accountLookups = 0;
      intercept({ model: 'User', op: 'findOne', where: (f) => f.email === email }, async (proceed) => {
        accountLookups += 1;
        if (accountLookups > 1) await accountCreated.arrive();
        return proceed();
      });
      intercept({ model: 'User', op: 'save', isNew: true, where: (d) => d.get('email') === email }, async (proceed) => {
        try {
          return await proceed();
        } finally {
          accountCreated.open();
        }
      });
      raceBarrier({ model: 'OrganizationInvitation', op: 'save', isNew: true, where: (d) => sameId(d.get('organizationId'), ctx.organization._id) && d.get('email') === email });
      const results = await Promise.all([1, 2, 3].map(() => api().post(`${ctx.base}/recruiters/invite`).set(as(ctx.staff.owner)).send({ email })));
      expect(results.every((r) => r.status < 500)).toBe(true);
      expect(await OrganizationInvitation.countDocuments({ organizationId: ctx.organization._id, email, status: OrganizationInvitationStatus.PENDING })).toBe(1);
    } finally {
      mail.restore();
    }
  });
});

describe('QA-BL-095: concurrent job status transitions are all accepted', () => {
  it('[TC-JOB-060] QA-BL-095: simultaneous open->paused and open->closed: exactly one succeeds, the other is 409, history stays a single chain', async () => {
    const jobId = await createJobViaApi(ctx);
    await setJobStatus(ctx, jobId, 'open');
    // Deterministic interleaving: both transitions must read the job's status before either saves the new one.
    raceBarrier({ model: 'EmployerJob', op: 'save', where: (d) => sameId(d._id, jobId) });
    const results = await Promise.all(['paused', 'closed'].map((status) => api().post(`${ctx.base}/jobs/${jobId}/status`).set(as(ctx.staff.owner)).send({ status })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const rows = await EmployerJobStatusHistory.find({ jobId }).lean();
    expect(rows.filter((r) => r.fromStatus === 'open')).toHaveLength(1);
    const finalStatus = (await EmployerJob.findById(jobId).lean())?.status;
    expect(rows.find((r) => r.fromStatus === 'open')?.toStatus).toBe(finalStatus);
  });
});
