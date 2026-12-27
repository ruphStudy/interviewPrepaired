/**
 * Employer job applications and the hiring pipeline (QA Phase 2, group G, module M11).
 *
 * CRUD, list filters/search/pagination, the explicit status-transition map (POST .../status and the pipeline board's
 * PATCH .../pipeline-stage), the append-only timeline, decisions, internal notes with mentions, collaborators,
 * communication log, hiring outcome, workflow evaluation, skill graph/intelligence reads — with persisted state, role
 * boundaries (owner, admin, recruiter, trainer, member) and cross-tenant isolation.
 *
 * Applications are created over HTTP; the job and candidate come from the shared factories (jobs/candidates CRUD is
 * group F). Functional suites use the shared rate-limit passthrough, as every Phase 1 functional suite does; the real
 * limiter is covered by test/api/auth/rateLimits.api.test.ts.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createCandidate, createUserWithToken } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import { createEmployer, createJob, preparedApplication, staff, startHiringAIMock, Employer } from './fixtures';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { EmployerJobStatus } from '../../../src/constants/employerJob';
import { EmployerCandidateStatus } from '../../../src/constants/employerCandidate';
import Organization from '../../../src/models/Organization.model';
import EmployerJob from '../../../src/models/EmployerJob.model';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import EmployerJobApplication from '../../../src/models/EmployerJobApplication.model';
import EmployerJobApplicationActivity from '../../../src/models/EmployerJobApplicationActivity.model';
import EmployerJobApplicationNote from '../../../src/models/EmployerJobApplicationNote.model';
import EmployerJobApplicationDecision from '../../../src/models/EmployerJobApplicationDecision.model';
import EmployerCandidateCommunication from '../../../src/models/EmployerCandidateCommunication.model';
import EmployerHiringOutcome from '../../../src/models/EmployerHiringOutcome.model';
import { EmployerJobApplicationStatus } from '../../../src/constants/employerJobApplication';

let ai: Awaited<ReturnType<typeof startHiringAIMock>>;
let mail: EmailSink;
beforeAll(async () => {
  ai = await startHiringAIMock();
});
afterAll(async () => ai.restore());
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => {
  mail.restore();
  jest.restoreAllMocks();
});

const apps = (e: Employer) => `${e.base}/applications`;

describe('M11 Applications — create, read, update', () => {
  it('[TC-APP-001] owner creates an application: 201, server-owned fields set, resume analysis snapshot captured, activity + timeline written', async () => {
    const employer = await createEmployer();
    const app = await preparedApplication(employer);
    const stored = await EmployerJobApplication.findById(app.applicationId).lean();
    expect(stored).toMatchObject({ status: 'applied', source: 'referral', notes: 'QA referral' });
    expect(String(stored!.organizationId)).toBe(String(employer.organization._id));
    expect(String(stored!.createdByMembershipId)).toBe(String(employer.ownerMember._id));
    expect(stored!.resumeAnalysisId).toBeDefined();
    expect(await EmployerJobApplicationActivity.countDocuments({ applicationId: app.applicationId, type: 'application_created' })).toBe(1);

    const detail = await api().get(app.appBase).set(authHeader(employer.ownerToken));
    expect(detail.status).toBe(200);
    expect(detail.body.data.application).toMatchObject({ id: app.applicationId, status: 'applied', job: { title: 'QA Backend Engineer' }, candidate: { firstName: 'Quinn' } });
  });

  it('[TC-APP-002] create validation: missing/invalid jobId and candidateId, server-owned fields and bad source are rejected with 400 and nothing is written', async () => {
    const employer = await createEmployer();
    const jobId = (await createJob(employer)).toString();
    const candidateId = (await createCandidate(employer.organization, employer.ownerMember))._id.toString();
    const h = authHeader(employer.ownerToken);
    const bodies: Array<Record<string, unknown>> = [
      {},
      { jobId: 'not-an-id', candidateId },
      { jobId, candidateId: 'x' },
      { jobId, candidateId, status: 'hired' },
      { jobId, candidateId, organizationId: new Types.ObjectId().toString() },
      { jobId, candidateId, createdByMembershipId: new Types.ObjectId().toString() },
      { jobId, candidateId, source: 'telepathy' },
      { jobId, candidateId, notes: 'n'.repeat(2001) },
    ];
    for (const body of bodies) {
      const res = await api().post(apps(employer)).set(h).send(body);
      expect({ body, status: res.status }).toEqual({ body, status: 400 });
    }
    expect(await EmployerJobApplication.countDocuments({ organizationId: employer.organization._id })).toBe(0);
  });

  it('[TC-APP-003] create rejects a job or candidate from another organization (404) and an archived candidate / closed or archived job (409)', async () => {
    const employer = await createEmployer();
    const other = await createEmployer('QA Other Employer');
    const h = authHeader(employer.ownerToken);
    const jobId = (await createJob(employer)).toString();
    const candidate = await createCandidate(employer.organization, employer.ownerMember);
    const foreignJob = (await createJob(other)).toString();
    const foreignCandidate = (await createCandidate(other.organization, other.ownerMember))._id.toString();

    expect((await api().post(apps(employer)).set(h).send({ jobId: foreignJob, candidateId: candidate._id.toString() })).status).toBe(404);
    expect((await api().post(apps(employer)).set(h).send({ jobId, candidateId: foreignCandidate })).status).toBe(404);

    const closedJob = (await createJob(employer, 'QA Closed', EmployerJobStatus.CLOSED)).toString();
    expect((await api().post(apps(employer)).set(h).send({ jobId: closedJob, candidateId: candidate._id.toString() })).status).toBe(409);
    const archivedJob = (await createJob(employer, 'QA Archived', EmployerJobStatus.ARCHIVED)).toString();
    expect((await api().post(apps(employer)).set(h).send({ jobId: archivedJob, candidateId: candidate._id.toString() })).status).toBe(409);

    const archived = await createCandidate(employer.organization, employer.ownerMember, { status: EmployerCandidateStatus.ARCHIVED });
    expect((await api().post(apps(employer)).set(h).send({ jobId, candidateId: archived._id.toString() })).status).toBe(409);
    expect(await EmployerJobApplication.countDocuments({ organizationId: { $in: [employer.organization._id, other.organization._id] } })).toBe(0);
  });

  it('[TC-APP-004] the same candidate cannot apply twice to one job — sequential duplicate is 409 and a parallel double-submit creates exactly one row', async () => {
    const employer = await createEmployer();
    const h = authHeader(employer.ownerToken);
    const jobId = (await createJob(employer)).toString();
    const c1 = (await createCandidate(employer.organization, employer.ownerMember))._id.toString();
    expect((await api().post(apps(employer)).set(h).send({ jobId, candidateId: c1 })).status).toBe(201);
    const dup = await api().post(apps(employer)).set(h).send({ jobId, candidateId: c1 });
    expect(dup.status).toBe(409);
    expect(dup.body.message).toBe('This candidate has already applied to this job');

    const c2 = (await createCandidate(employer.organization, employer.ownerMember))._id.toString();
    const results = await Promise.all([0, 1, 2].map(() => api().post(apps(employer)).set(h).send({ jobId, candidateId: c2 })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await EmployerJobApplication.countDocuments({ jobId, candidateId: c2 })).toBe(1);
  });

  it('[TC-APP-005] update accepts only notes/source; immutable, server-owned and unknown fields are rejected and the row is unchanged', async () => {
    const employer = await createEmployer();
    const app = await preparedApplication(employer);
    const h = authHeader(employer.ownerToken);
    const ok = await api().put(app.appBase).set(h).send({ notes: 'Updated note', source: 'agency' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.application).toMatchObject({ notes: 'Updated note', source: 'agency', status: 'applied' });

    for (const body of [{}, { status: 'hired' }, { jobId: new Types.ObjectId().toString() }, { candidateId: new Types.ObjectId().toString() }, { rating: 5 }, { source: 'nope' }]) {
      const res = await api().put(app.appBase).set(h).send(body);
      expect({ body, status: res.status }).toEqual({ body, status: 400 });
    }
    expect(await EmployerJobApplication.findById(app.applicationId).lean()).toMatchObject({ notes: 'Updated note', source: 'agency', status: 'applied' });
  });

  it('[TC-APP-006] malformed and unknown ids: 400 for a malformed application id, 404 for a well-formed unknown one, never 500', async () => {
    const employer = await createEmployer();
    const h = authHeader(employer.ownerToken);
    expect((await api().get(`${apps(employer)}/not-an-id`).set(h)).status).toBe(400);
    const unknown = `${apps(employer)}/${new Types.ObjectId()}`;
    for (const [method, path] of [
      ['get', unknown],
      ['put', unknown],
      ['post', `${unknown}/status`],
      ['get', `${unknown}/timeline`],
      ['get', `${unknown}/notes`],
      ['get', `${unknown}/decisions`],
      ['get', `${unknown}/collaborators`],
      ['get', `${unknown}/communications`],
      ['get', `${unknown}/screening`],
      ['get', `${unknown}/interview-invitation`],
      ['get', `${unknown}/interview-session`],
    ] as const) {
      const body = method === 'put' ? { notes: 'x' } : method === 'post' ? { status: 'screening' } : undefined;
      const res = await api()[method](path).set(h).send(body);
      expect({ path, status: res.status }).toEqual({ path, status: 404 });
    }
  });
});

describe('M11 Applications — list, filters, search, pagination', () => {
  it('[TC-APP-007] list filters by job, candidate, status and source; search matches candidate name/email and job title; totals are exact', async () => {
    const employer = await createEmployer();
    const a = await preparedApplication(employer, { jobTitle: 'QA Platform Engineer', firstName: 'Avery' });
    const b = await preparedApplication(employer, { jobTitle: 'QA Data Analyst', firstName: 'Blake' });
    const h = authHeader(employer.ownerToken);
    await api().post(`${b.appBase}/status`).set(h).send({ status: 'screening' });

    const get = (q: string) => api().get(`${apps(employer)}?${q}`).set(h);
    const ids = (res: { body: { data: { applications: Array<{ id: string }> } } }) => res.body.data.applications.map((x) => x.id).sort();

    expect(ids(await get(`jobId=${a.jobId}`))).toEqual([a.applicationId]);
    expect(ids(await get(`candidateId=${b.candidate._id}`))).toEqual([b.applicationId]);
    expect(ids(await get('status=screening'))).toEqual([b.applicationId]);
    expect(ids(await get('source=referral'))).toEqual([a.applicationId, b.applicationId].sort());
    expect((await get('source=careers')).body.data.applications).toEqual([]);
    expect(ids(await get('search=avery'))).toEqual([a.applicationId]);
    expect(ids(await get('search=Data%20Analyst'))).toEqual([b.applicationId]);
    expect(ids(await get(`search=${encodeURIComponent(a.candidate.email as string)}`))).toEqual([a.applicationId]);
    const none = await get('search=zzz-no-match');
    expect(none.body.data).toEqual({ applications: [], pagination: { page: 1, limit: 20, total: 0, pages: 0 } });
    // Regex metacharacters are escaped, not interpreted.
    expect((await get('search=.*')).body.data.pagination.total).toBe(0);
  });

  it('[TC-APP-008] pagination: page/limit boundaries, newest first, exact totals; invalid page/limit/status are 400', async () => {
    const employer = await createEmployer();
    const created: string[] = [];
    for (let i = 0; i < 3; i++) created.push((await preparedApplication(employer)).applicationId);
    const h = authHeader(employer.ownerToken);
    const p1 = await api().get(`${apps(employer)}?page=1&limit=2`).set(h);
    const p2 = await api().get(`${apps(employer)}?page=2&limit=2`).set(h);
    const p3 = await api().get(`${apps(employer)}?page=3&limit=2`).set(h);
    expect(p1.body.data.pagination).toEqual({ page: 1, limit: 2, total: 3, pages: 2 });
    expect(p1.body.data.applications.map((x: { id: string }) => x.id)).toEqual([created[2], created[1]]);
    expect(p2.body.data.applications.map((x: { id: string }) => x.id)).toEqual([created[0]]);
    expect(p3.body.data.applications).toEqual([]);
    for (const q of ['page=0', 'limit=0', 'limit=101', 'status=pending', 'source=x', 'jobId=bad', 'candidateId=bad', `search=${'s'.repeat(201)}`]) {
      expect({ q, status: (await api().get(`${apps(employer)}?${q}`).set(h)).status }).toEqual({ q, status: 400 });
    }
  });

  it('[TC-APP-009] institute organizations cannot use the employer applications API (400 not a company)', async () => {
    const institute = await createEmployer();
    await Organization.updateOne({ _id: institute.organization._id }, { $set: { type: OrganizationType.INSTITUTE } });
    const res = await api().get(apps(institute)).set(authHeader(institute.ownerToken));
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('This organization is not a company');
  });
});

describe('M11 Applications — status transitions and pipeline board', () => {
  it('[TC-APP-010] the full happy path applied → screening → shortlisted → interview → offer → hired → archived persists each step and writes one status_changed activity per move', async () => {
    const employer = await createEmployer();
    const app = await preparedApplication(employer);
    const h = authHeader(employer.ownerToken);
    const path = ['screening', 'shortlisted', 'interview', 'offer', 'hired', 'archived'];
    let from = 'applied';
    for (const status of path) {
      const res = await api().post(`${app.appBase}/status`).set(h).send({ status });
      expect({ status, code: res.status, now: res.body.data?.application?.status }).toEqual({ status, code: 200, now: status });
      expect(await EmployerJobApplicationActivity.countDocuments({ applicationId: app.applicationId, type: 'status_changed', fromStatus: from as EmployerJobApplicationStatus, toStatus: status as EmployerJobApplicationStatus })).toBe(1);
      from = status;
    }
    const timeline = await api().get(`${app.appBase}/timeline`).set(h);
    expect(timeline.status).toBe(200);
    expect(timeline.body.data.currentStatus).toBe('archived');
    expect(timeline.body.data.timeline.map((t: { type: string; toStatus?: string }) => t.toStatus ?? t.type)).toEqual(['application_created', ...path]);
  });

  it('[TC-APP-011] illegal transitions are 409 with the from/to in the message, same-status is 409, terminal states only go to archived, archived accepts nothing', async () => {
    const employer = await createEmployer();
    const app = await preparedApplication(employer);
    const h = authHeader(employer.ownerToken);
    const move = (status: string) => api().post(`${app.appBase}/status`).set(h).send({ status });

    const skip = await move('offer');
    expect(skip.status).toBe(409);
    expect(skip.body.message).toBe('Cannot transition application from "applied" to "offer"');
    expect((await move('applied')).body.message).toBe('Application is already "applied"');
    expect((await move('rejected')).status).toBe(200);
    for (const status of ['applied', 'screening', 'shortlisted', 'interview', 'offer', 'hired', 'withdrawn']) {
      expect({ status, code: (await move(status)).status }).toEqual({ status, code: 409 });
    }
    expect((await move('archived')).status).toBe(200);
    expect((await move('rejected')).status).toBe(409);
    // Archived applications are read-only for the generic update too.
    expect((await api().put(app.appBase).set(h).send({ notes: 'x' })).status).toBe(409);
    expect((await EmployerJobApplication.findById(app.applicationId).lean())!.status).toBe('archived');
  });

  it('[TC-APP-012] status validation: missing or unknown status is 400 on both the status endpoint and the pipeline-stage endpoint', async () => {
    const employer = await createEmployer();
    const app = await preparedApplication(employer);
    const h = authHeader(employer.ownerToken);
    for (const body of [{}, { status: '' }, { status: 'promoted' }]) {
      expect((await api().post(`${app.appBase}/status`).set(h).send(body)).status).toBe(400);
      expect((await api().patch(`${app.appBase}/pipeline-stage`).set(h).send(body)).status).toBe(400);
    }
    expect((await EmployerJobApplication.findById(app.applicationId).lean())!.status).toBe('applied');
  });

  it('[TC-APP-013] the pipeline board PATCH .../pipeline-stage uses the same lifecycle authority: legal moves persist, illegal moves are 409', async () => {
    const employer = await createEmployer();
    const app = await preparedApplication(employer);
    const recruiter = await staff(employer, OrganizationMemberRole.RECRUITER);
    const h = authHeader(recruiter.token);
    const ok = await api().patch(`${app.appBase}/pipeline-stage`).set(h).send({ status: 'screening' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.application.status).toBe('screening');
    expect((await api().patch(`${app.appBase}/pipeline-stage`).set(h).send({ status: 'hired' })).status).toBe(409);
    const activity = await EmployerJobApplicationActivity.findOne({ applicationId: app.applicationId, toStatus: EmployerJobApplicationStatus.SCREENING }).lean();
    expect(String(activity!.actorMembershipId)).toBe(String(recruiter.member._id));
  });

  it('[TC-APP-014] mutations are blocked once the job or candidate is archived (409) while reads stay available', async () => {
    const employer = await createEmployer();
    const app = await preparedApplication(employer);
    const h = authHeader(employer.ownerToken);
    await EmployerJob.updateOne({ _id: app.jobId }, { $set: { status: EmployerJobStatus.ARCHIVED } });
    const res = await api().post(`${app.appBase}/status`).set(h).send({ status: 'screening' });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe("This application's job is archived — mutation is disabled");
    expect((await api().get(app.appBase).set(h)).status).toBe(200);

    await EmployerJob.updateOne({ _id: app.jobId }, { $set: { status: EmployerJobStatus.OPEN } });
    await EmployerCandidate.updateOne({ _id: app.candidate._id }, { $set: { status: EmployerCandidateStatus.ARCHIVED } });
    const res2 = await api().post(`${app.appBase}/status`).set(h).send({ status: 'screening' });
    expect(res2.status).toBe(409);
    expect(res2.body.message).toBe("This application's candidate is archived — mutation is disabled");
    expect((await EmployerJobApplication.findById(app.applicationId).lean())!.status).toBe('applied');
  });

  it('[TC-APP-015] a suspended or archived organization keeps applications readable but every mutation is 409', async () => {
    for (const status of [OrganizationStatus.SUSPENDED, OrganizationStatus.ARCHIVED]) {
      const employer = await createEmployer();
      const app = await preparedApplication(employer);
      await Organization.updateOne({ _id: employer.organization._id }, { $set: { status } });
      const h = authHeader(employer.ownerToken);
      expect({ status, read: (await api().get(apps(employer)).set(h)).status }).toEqual({ status, read: 200 });
      expect({ status, move: (await api().post(`${app.appBase}/status`).set(h).send({ status: 'screening' })).status }).toEqual({ status, move: 409 });
      expect({ status, note: (await api().post(`${app.appBase}/notes`).set(h).send({ body: 'x' })).status }).toEqual({ status, note: 409 });
    }
  });
});

describe('M11 Applications — decisions, notes, collaborators, communications', () => {
  it('[TC-APP-016] decisions are append-only audit rows that record the current status and never change the application status', async () => {
    const employer = await createEmployer();
    const app = await preparedApplication(employer);
    const h = authHeader(employer.ownerToken);
    const d1 = await api().post(`${app.appBase}/decisions`).set(h).send({ decisionType: 'hold', reasonCode: 'timing', notes: 'Waiting for budget' });
    expect(d1.status).toBe(201);
    expect(d1.body.data.decision).toMatchObject({ decisionType: 'hold', reasonCode: 'timing', applicationStatusAtDecision: 'applied', createdBy: { membershipId: String(employer.ownerMember._id) } });
    const d2 = await api().post(`${app.appBase}/decisions`).set(h).send({ decisionType: 'rejected', reasonCode: 'insufficient_experience' });
    expect(d2.status).toBe(201);
    expect((await EmployerJobApplication.findById(app.applicationId).lean())!.status).toBe('applied');

    const list = await api().get(`${app.appBase}/decisions`).set(h);
    expect(list.body.data.decisions.map((d: { decisionType: string }) => d.decisionType).sort()).toEqual(['hold', 'rejected']);
    expect(await EmployerJobApplicationDecision.countDocuments({ applicationId: app.applicationId })).toBe(2);
    for (const body of [{ decisionType: 'fire', reasonCode: 'timing' }, { decisionType: 'hold', reasonCode: 'vibes' }, { decisionType: 'hold', reasonCode: 'timing', notes: 'n'.repeat(2001) }]) {
      expect((await api().post(`${app.appBase}/decisions`).set(h).send(body)).status).toBe(400);
    }
  });

  it('[TC-APP-017] notes carry only validated same-org mentions (foreign memberships are dropped), and surface in the mentioned member\'s mentions feed', async () => {
    const employer = await createEmployer();
    const app = await preparedApplication(employer);
    const recruiter = await staff(employer, OrganizationMemberRole.RECRUITER);
    const other = await createEmployer('QA Foreign Org');
    const h = authHeader(employer.ownerToken);

    const note = await api().post(`${app.appBase}/notes`).set(h).send({ body: '  Strong API answers  ', mentionMembershipIds: [recruiter.member._id.toString()] });
    expect(note.status).toBe(201);
    expect(note.body.data.note).toMatchObject({ body: 'Strong API answers', mentions: [{ membershipId: recruiter.member._id.toString() }] });

    // A membership from another organization is never linked: it is dropped, and the foreign member is not notified.
    const foreign = await api().post(`${app.appBase}/notes`).set(h).send({ body: 'Second note', mentionMembershipIds: [other.ownerMember._id.toString()] });
    expect(foreign.status).toBe(201);
    expect(foreign.body.data.note.mentions).toEqual([]);
    expect((await api().get(`${other.base}/collaboration/mentions`).set(authHeader(other.ownerToken))).body.data.mentions).toEqual([]);
    for (const body of [{}, { body: '' }, { body: 'b'.repeat(3001) }, { body: 'x', mentionMembershipIds: ['bad'] }, { body: 'x', mentionMembershipIds: Array(11).fill(recruiter.member._id.toString()) }]) {
      expect((await api().post(`${app.appBase}/notes`).set(h).send(body)).status).toBe(400);
    }
    expect(await EmployerJobApplicationNote.countDocuments({ applicationId: app.applicationId })).toBe(2);

    const mentions = await api().get(`${employer.base}/collaboration/mentions`).set(authHeader(recruiter.token));
    expect(mentions.body.data.mentions).toHaveLength(1);
    expect(mentions.body.data.mentions[0]).toMatchObject({ applicationId: app.applicationId, body: 'Strong API answers' });
    expect((await api().get(`${app.appBase}/notes`).set(authHeader(recruiter.token))).body.data.notes).toHaveLength(2);
  });

  it('[TC-APP-018] collaborators: assign, re-assign (upsert, no duplicate), list with available members, remove, and 404 for a second remove or a foreign membership', async () => {
    const employer = await createEmployer();
    const app = await preparedApplication(employer);
    const recruiter = await staff(employer, OrganizationMemberRole.RECRUITER);
    const other = await createEmployer('QA Foreign Org');
    const h = authHeader(employer.ownerToken);
    const mid = recruiter.member._id.toString();

    expect((await api().post(`${app.appBase}/collaborators`).set(h).send({ membershipId: mid, collaborationRole: 'interviewer' })).status).toBe(200);
    const upd = await api().put(`${app.appBase}/collaborators`).set(h).send({ membershipId: mid, collaborationRole: 'reviewer' });
    expect(upd.body.data.collaborator).toMatchObject({ membershipId: mid, collaborationRole: 'reviewer' });
    const list = await api().get(`${app.appBase}/collaborators`).set(h);
    expect(list.body.data.collaborators).toHaveLength(1);
    expect(list.body.data.availableMembers.map((m: { role: string }) => m.role).sort()).toEqual(['owner', 'recruiter']);

    expect((await api().post(`${app.appBase}/collaborators`).set(h).send({ membershipId: other.ownerMember._id.toString(), collaborationRole: 'observer' })).status).toBe(404);
    expect((await api().post(`${app.appBase}/collaborators`).set(h).send({ membershipId: mid, collaborationRole: 'boss' })).status).toBe(400);
    expect((await api().delete(`${app.appBase}/collaborators/${mid}`).set(h)).status).toBe(200);
    expect((await api().delete(`${app.appBase}/collaborators/${mid}`).set(h)).status).toBe(404);
    expect((await api().get(`${app.appBase}/collaborators`).set(h)).body.data.collaborators).toEqual([]);
  });

  it('[TC-APP-019] the communication log records without sending anything, filters by channel/direction/type and rejects future or invalid entries', async () => {
    const employer = await createEmployer();
    const app = await preparedApplication(employer);
    const h = authHeader(employer.ownerToken);
    const base = { direction: 'outbound', channel: 'email', communicationType: 'outreach', summary: 'Intro call booked' };
    expect((await api().post(`${app.appBase}/communications`).set(h).send(base)).status).toBe(201);
    expect((await api().post(`${app.appBase}/communications`).set(h).send({ ...base, channel: 'phone', direction: 'inbound', communicationType: 'candidate_question', occurredAt: '2026-01-05T10:00:00.000Z' })).status).toBe(201);
    expect(mail.messages).toHaveLength(0); // a log entry is never an outbound message

    const byChannel = await api().get(`${app.appBase}/communications?channel=phone`).set(h);
    expect(byChannel.body.data.communications).toHaveLength(1);
    expect(byChannel.body.data.communications[0]).toMatchObject({ direction: 'inbound', communicationType: 'candidate_question' });
    expect((await api().get(`${app.appBase}/communications?direction=outbound`).set(h)).body.data.communications).toHaveLength(1);
    expect((await api().get(`${app.appBase}/communications`).set(h)).body.data.communications).toHaveLength(2);

    const future = new Date(Date.now() + 7 * 864e5).toISOString();
    for (const body of [{ ...base, occurredAt: future }, { ...base, summary: '' }, { ...base, channel: 'pigeon' }, { ...base, subject: 's'.repeat(301) }]) {
      expect((await api().post(`${app.appBase}/communications`).set(h).send(body)).status).toBe(400);
    }
    expect((await api().get(`${app.appBase}/communications?channel=pigeon`).set(h)).status).toBe(400);
    expect(await EmployerCandidateCommunication.countDocuments({ applicationId: app.applicationId })).toBe(2);
  });
});

describe('M11 Applications — hiring outcome, workflows, skill intelligence', () => {
  it('[TC-APP-020] hiring outcome: a manual note is recorded, reaching a terminal pipeline status syncs the decision, and invalid employment data is 400', async () => {
    const employer = await createEmployer();
    const app = await preparedApplication(employer);
    const h = authHeader(employer.ownerToken);
    expect((await api().get(`${app.appBase}/hiring-outcome`).set(h)).body.data).toEqual({ recorded: false, hiringOutcome: 'no_decision' });
    expect((await api().put(`${app.appBase}/hiring-outcome`).set(h).send({ notes: 'Pending references' })).body.data).toMatchObject({ recorded: true, hiringOutcome: 'no_decision', notes: 'Pending references' });

    await api().post(`${app.appBase}/status`).set(h).send({ status: 'rejected' });
    const outcome = await api().get(`${app.appBase}/hiring-outcome`).set(h);
    expect(outcome.body.data).toMatchObject({ recorded: true, hiringOutcome: 'rejected', source: 'pipeline', notes: 'Pending references', currentApplicationStatus: 'rejected' });
    expect(await EmployerHiringOutcome.countDocuments({ applicationId: app.applicationId })).toBe(1);

    for (const body of [{ employmentOutcome: 'joined' }, { employmentOutcome: { status: 'left', joinedAt: '2026-02-01', leftAt: '2026-01-01' } }, { notes: 'n'.repeat(2001) }]) {
      expect((await api().put(`${app.appBase}/hiring-outcome`).set(h).send(body)).status).toBe(400);
    }
  });

  it('[TC-APP-021] workflow evaluation with no rules is a controlled no-op; an invalid trigger is 400; executions list is empty', async () => {
    const employer = await createEmployer();
    const app = await preparedApplication(employer);
    const h = authHeader(employer.ownerToken);
    expect((await api().post(`${app.appBase}/workflows/evaluate`).set(h).send({ trigger: 'report_ready' })).body.data).toEqual({ evaluated: 0, results: [] });
    expect((await api().post(`${app.appBase}/workflows/evaluate`).set(h).send({ trigger: 'whenever' })).status).toBe(400);
    expect((await api().post(`${app.appBase}/workflows/evaluate`).set(h).send({ trigger: 'report_ready', interviewId: 'bad' })).status).toBe(400);
    expect((await api().get(`${app.appBase}/workflows/executions`).set(h)).body.data.executions).toEqual([]);
  });

  it('[TC-APP-022] skill graph / skill intelligence before any evidence: reads return built:false, the build derives job skills from the finalized JD', async () => {
    const employer = await createEmployer();
    const app = await preparedApplication(employer);
    const h = authHeader(employer.ownerToken);
    expect((await api().get(`${app.appBase}/skill-graph`).set(h)).body.data).toMatchObject({ built: false, jobSkills: [], candidateSkills: [] });
    const built = await api().post(`${app.appBase}/skill-graph/build`).set(h).send({});
    expect(built.status).toBe(200);
    expect(built.body.data.jobSkills.map((s: { canonicalName: string }) => s.canonicalName).sort()).toEqual(['MongoDB', 'REST', 'TypeScript']);
    expect((await api().get(`${app.appBase}/skill-graph`).set(h)).body.data.built).toBe(true);
    expect((await api().get(`${app.appBase}/skill-intelligence`).set(h)).status).toBe(200);
    expect((await api().post(`${app.appBase}/skill-intelligence/build`).set(h).send({})).body.data.built).toBe(true);
  });
});

describe('M11 Applications — roles and tenant isolation', () => {
  it('[TC-APP-023] admin, recruiter and trainer may create and move applications; a plain member may neither read (QA-BL-006: candidates:view required) nor mutate (403) and leaves no trace', async () => {
    const employer = await createEmployer();
    for (const role of [OrganizationMemberRole.ADMIN, OrganizationMemberRole.RECRUITER, OrganizationMemberRole.TRAINER]) {
      const s = await staff(employer, role);
      const app = await preparedApplication(employer, { token: s.token });
      expect({ role, move: (await api().post(`${app.appBase}/status`).set(authHeader(s.token)).send({ status: 'screening' })).status }).toEqual({ role, move: 200 });
    }
    const member = await staff(employer, OrganizationMemberRole.MEMBER);
    const app = await preparedApplication(employer);
    const h = authHeader(member.token);
    // Phase 2D / QA-BL-006: these three reads were 200 for a plain member; candidate data now needs candidates:view.
    expect((await api().get(apps(employer)).set(h)).status).toBe(403);
    expect((await api().get(app.appBase).set(h)).status).toBe(403);
    expect((await api().get(`${app.appBase}/timeline`).set(h)).status).toBe(403);
    expect((await api().get(app.appBase).set(authHeader(employer.ownerToken))).status).toBe(200);
    const mutations: Array<[string, string, Record<string, unknown>]> = [
      ['post', apps(employer), { jobId: app.jobId, candidateId: app.candidate._id.toString() }],
      ['put', app.appBase, { notes: 'x' }],
      ['post', `${app.appBase}/status`, { status: 'screening' }],
      ['patch', `${app.appBase}/pipeline-stage`, { status: 'screening' }],
      ['post', `${app.appBase}/notes`, { body: 'x' }],
      ['post', `${app.appBase}/decisions`, { decisionType: 'hold', reasonCode: 'timing' }],
      ['post', `${app.appBase}/collaborators`, { membershipId: member.member._id.toString(), collaborationRole: 'observer' }],
      ['post', `${app.appBase}/communications`, { direction: 'outbound', channel: 'email', communicationType: 'outreach', summary: 's' }],
      ['put', `${app.appBase}/hiring-outcome`, { notes: 'x' }],
      ['post', `${app.appBase}/screening`, {}],
      ['post', `${app.appBase}/shortlist`, {}],
      ['post', `${app.appBase}/interview-invitation`, {}],
    ];
    for (const [method, path, body] of mutations) {
      const res = await (api() as unknown as Record<string, (p: string) => import('supertest').Test>)[method](path).set(h).send(body);
      expect({ method, path, status: res.status }).toEqual({ method, path, status: 403 });
    }
    expect((await EmployerJobApplication.findById(app.applicationId).lean())!).toMatchObject({ status: 'applied', notes: 'QA referral' });
    expect(await EmployerJobApplicationNote.countDocuments({ applicationId: app.applicationId })).toBe(0);
  });

  it('[TC-APP-024] cross-tenant: staff of org B cannot read or mutate org A\'s application through B\'s URL (404) nor through A\'s URL (403)', async () => {
    const a = await createEmployer('QA Tenant A');
    const b = await createEmployer('QA Tenant B');
    const appA = await preparedApplication(a);
    const hb = authHeader(b.ownerToken);
    const viaB = `${b.base}/applications/${appA.applicationId}`;
    for (const [method, path] of [
      ['get', viaB],
      ['get', `${viaB}/timeline`],
      ['get', `${viaB}/notes`],
      ['post', `${viaB}/status`],
      ['post', `${viaB}/notes`],
      ['post', `${viaB}/decisions`],
    ] as const) {
      const body = path.endsWith('/status') ? { status: 'screening' } : path.endsWith('/notes') ? { body: 'x' } : { decisionType: 'hold', reasonCode: 'timing' };
      const res = await api()[method](path).set(hb).send(method === 'post' ? body : undefined);
      expect({ path, status: res.status }).toEqual({ path, status: 404 });
    }
    expect((await api().get(`${b.base}/applications`).set(hb)).body.data.applications).toEqual([]);
    expect((await api().get(appA.appBase).set(hb)).status).toBe(403);
    expect((await api().post(`${appA.appBase}/status`).set(hb).send({ status: 'screening' })).status).toBe(403);
    expect((await EmployerJobApplication.findById(appA.applicationId).lean())!.status).toBe('applied');
  });

  it('[TC-APP-025] guests and individual users with no membership are refused: 401 without a token, 403 with a token', async () => {
    const employer = await createEmployer();
    const app = await preparedApplication(employer);
    expect((await api().get(apps(employer))).status).toBe(401);
    expect((await api().post(`${app.appBase}/status`).send({ status: 'screening' })).status).toBe(401);
    const individual = await createUserWithToken({ label: 'individual' });
    expect((await api().get(apps(employer)).set(authHeader(individual.token))).status).toBe(403);
    const admin = await createUserWithToken({ label: 'superadmin', role: 'admin' });
    expect((await api().get(app.appBase).set(authHeader(admin.token))).status).toBe(403);
  });
});
