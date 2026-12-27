/**
 * QA Phase 2C, workstream E — concurrency regressions for the fixes of QA-BL-065 (application status), QA-BL-095 (job
 * status), QA-BL-096 (public assessment answers) and QA-BL-097 (integration event de-duplication), plus QA-BL-110
 * (archived jobs) and QA-BL-111 (candidate portal expiry), which need the same hiring fixtures.
 *
 * Every race is forced deterministically with the Mongoose-boundary race barrier (both parties pass their checks
 * before either writes). The fixes are database-level (a compare-and-swap save filter, a unique partial index), so
 * these assertions hold across server instances. Positive paths (ordinary sequential use, concurrent work on
 * DIFFERENT targets) and tenant isolation are covered too, so a fix that over-serializes would fail here.
 *
 * Real records over HTTP; AI is the per-file local OpenAI mock (no paid calls); email is captured, never sent.
 */
jest.mock('express-rate-limit', () => require('../api/helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../api/helpers/app';
import { authHeader, createUserWithToken } from '../api/helpers/factories';
import { captureEmails, EmailSink } from '../api/helpers/emailSink';
import { ANSWERS, createEmployer, installHappyFixtures, invitedApplication, preparedApplication, pub, startAssessment, startHiringAIMock } from '../api/assessments/fixtures';
import { as, companyWithStaff, createJobViaApi, setJobStatus } from '../api/employer/fixtures';
import Interview from '../../src/models/interview.model';
import EmployerJob from '../../src/models/EmployerJob.model';
import EmployerJobStatusHistory from '../../src/models/EmployerJobStatusHistory.model';
import EmployerJobApplication from '../../src/models/EmployerJobApplication.model';
import EmployerJobApplicationActivity from '../../src/models/EmployerJobApplicationActivity.model';
import EmployerIntegrationEvent from '../../src/models/EmployerIntegrationEvent.model';
import EmployerInterviewInvitation from '../../src/models/EmployerInterviewInvitation.model';
import { employerIntegrationEventService } from '../../src/services/EmployerIntegrationEventService';
import { intercept, raceBarrier, restoreRaceBarriers, sameId } from './helpers/raceBarrier';
import { EmployerJobStatus } from '../../src/constants/employerJob';

let ai: Awaited<ReturnType<typeof startHiringAIMock>>;
let mail: EmailSink;
beforeAll(async () => {
  ai = await startHiringAIMock();
});
afterAll(async () => ai.restore());
beforeEach(() => {
  mail = captureEmails();
  ai.mock.clearFixtures();
  installHappyFixtures(ai.mock);
});
afterEach(() => {
  mail.restore();
  restoreRaceBarriers();
});

describe('QA-BL-065 — application status transitions are a compare-and-swap', () => {
  it('[TC-APP-P2CE-001] QA-BL-065: three simultaneous identical transitions — exactly one 200, the rest 409, one status_changed activity', async () => {
    const employer = await createEmployer();
    const app = await preparedApplication(employer);
    const h = authHeader(employer.ownerToken);
    raceBarrier({ model: 'EmployerJobApplication', op: 'save', parties: 3, where: (d) => sameId(d._id, app.applicationId) });
    const results = await Promise.all([0, 1, 2].map(() => api().post(`${app.appBase}/status`).set(h).send({ status: 'screening' })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(results.filter((r) => r.status === 409).every((r) => typeof r.body.message === 'string' && !/E11000|DocumentNotFound/.test(r.body.message))).toBe(true);
    expect(await EmployerJobApplicationActivity.countDocuments({ applicationId: app.applicationId, type: 'status_changed' })).toBe(1);
    expect((await EmployerJobApplication.findById(app.applicationId))!.status).toBe('screening');
  });

  it('[TC-APP-P2CE-002] QA-BL-065: sequential transitions still work and the activity history is one chain matching the final status', async () => {
    const employer = await createEmployer();
    const app = await preparedApplication(employer);
    const h = authHeader(employer.ownerToken);
    expect((await api().post(`${app.appBase}/status`).set(h).send({ status: 'screening' })).status).toBe(200);
    expect((await api().post(`${app.appBase}/status`).set(h).send({ status: 'rejected' })).status).toBe(200);
    const repeat = await api().post(`${app.appBase}/status`).set(h).send({ status: 'rejected' });
    expect(repeat.status).toBe(409);
    const moves = await EmployerJobApplicationActivity.find({ applicationId: app.applicationId, type: 'status_changed' }).sort({ occurredAt: 1, _id: 1 }).lean();
    expect(moves.map((m) => [m.fromStatus, m.toStatus])).toEqual([
      ['applied', 'screening'],
      ['screening', 'rejected'],
    ]);
  });

  it('[TC-APP-P2CE-003] QA-BL-065: a different organization cannot transition the application (404) and nothing changes', async () => {
    const employer = await createEmployer();
    const other = await createEmployer('QA Other Employer');
    const app = await preparedApplication(employer);
    const res = await api().post(`${other.base}/applications/${app.applicationId}/status`).set(authHeader(other.ownerToken)).send({ status: 'screening' });
    expect(res.status).toBe(404);
    expect((await EmployerJobApplication.findById(app.applicationId))!.status).toBe('applied');
    expect(await EmployerJobApplicationActivity.countDocuments({ applicationId: app.applicationId, type: 'status_changed' })).toBe(0);
  });
});

describe('QA-BL-095 — job status transitions are a compare-and-swap', () => {
  it('[TC-JOB-P2CE-001] QA-BL-095: two simultaneous identical open->paused transitions — one 200, one 409, one history row', async () => {
    const ctx = await companyWithStaff();
    const jobId = await createJobViaApi(ctx);
    await setJobStatus(ctx, jobId, 'open');
    raceBarrier({ model: 'EmployerJob', op: 'save', where: (d) => sameId(d._id, jobId) });
    const results = await Promise.all([0, 1].map(() => api().post(`${ctx.base}/jobs/${jobId}/status`).set(as(ctx.staff.owner)).send({ status: 'paused' })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await EmployerJobStatusHistory.countDocuments({ jobId, fromStatus: EmployerJobStatus.OPEN })).toBe(1);
    expect((await EmployerJob.findById(jobId).lean())!.status).toBe('paused');
  });

  it('[TC-JOB-P2CE-002] QA-BL-095: sequential transitions draft->open->paused->open->closed each succeed with one history row per move', async () => {
    const ctx = await companyWithStaff();
    const jobId = await createJobViaApi(ctx);
    for (const status of ['open', 'paused', 'open', 'closed']) {
      await setJobStatus(ctx, jobId, status);
    }
    const rows = await EmployerJobStatusHistory.find({ jobId }).sort({ changedAt: 1, _id: 1 }).lean();
    expect(rows.map((r) => `${r.fromStatus}->${r.toStatus}`)).toEqual(['draft->open', 'open->paused', 'paused->open', 'open->closed']);
  });

  it('[TC-JOB-P2CE-003] QA-BL-110: a closed job is read-only (409 JOB_CLOSED, Phase 2D policy); an archived one is 409 for every editor role', async () => {
    const ctx = await companyWithStaff();
    const closedJob = await createJobViaApi(ctx, { title: 'Closed Role' });
    await setJobStatus(ctx, closedJob, 'open');
    await setJobStatus(ctx, closedJob, 'closed');
    // Phase 2D approved policy "Closed jobs should prevent normal mutations" replaced the Phase 2C "closed is still editable" expectation.
    const edit = await api().put(`${ctx.base}/jobs/${closedJob}`).set(as(ctx.staff.owner)).send({ title: 'Closed Role Edited' });
    expect(edit.status).toBe(409);
    expect(edit.body.code).toBe('JOB_CLOSED');
    expect((await EmployerJob.findById(closedJob).lean())!.title).toBe('Closed Role');

    const archived = await createJobViaApi(ctx, { title: 'Archived Role' });
    await setJobStatus(ctx, archived, 'archived');
    for (const who of [ctx.staff.owner, ctx.staff.admin]) {
      const res = await api().put(`${ctx.base}/jobs/${archived}`).set(as(who)).send({ title: 'Edited After Archive' });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Job is archived and cannot be modified');
    }
    expect((await EmployerJob.findById(archived).lean())!.title).toBe('Archived Role');
  });

  it('[TC-JOB-P2CE-004] QA-BL-110: an edit racing an archive never modifies the job after it was archived', async () => {
    const ctx = await companyWithStaff();
    const jobId = await createJobViaApi(ctx, { title: 'Racing Role' });
    // Both requests load the job (not archived yet) before either writes; then the archive's write lands first.
    let archiveSaved!: () => void;
    const archived = new Promise<void>((resolve) => (archiveSaved = resolve));
    intercept({ model: 'EmployerJob', op: 'save', where: (d) => sameId(d._id, jobId) && d.get('status') !== 'archived' }, async (proceed) => {
      await archived;
      return proceed();
    });
    intercept({ model: 'EmployerJob', op: 'save', where: (d) => sameId(d._id, jobId) && d.get('status') === 'archived' }, async (proceed) => {
      try {
        return await proceed();
      } finally {
        archiveSaved();
      }
    });
    const [edit, archive] = await Promise.all([
      api().put(`${ctx.base}/jobs/${jobId}`).set(as(ctx.staff.owner)).send({ title: 'Edited While Archiving' }),
      api().post(`${ctx.base}/jobs/${jobId}/status`).set(as(ctx.staff.owner)).send({ status: 'archived' }),
    ]);
    expect(archive.status).toBe(200);
    expect(edit.status).toBe(409);
    expect((await EmployerJob.findById(jobId).lean())).toMatchObject({ status: 'archived', title: 'Racing Role' });
  });
});

describe('QA-BL-096 — public assessment answers are written conditionally', () => {
  it('[TC-PUB-P2CE-001] QA-BL-096: concurrent answers to DIFFERENT questions both succeed and both are stored', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await startAssessment(app.token);
    const sessionId = (await Interview.findOne({ employerApplicationId: app.applicationId }))!._id;
    raceBarrier({ model: 'Interview', op: 'save', where: (d) => sameId(d._id, sessionId) });
    const results = await Promise.all([0, 1].map((questionIndex) => api().post(pub(app.token, '/session/answers')).send({ questionIndex, answerText: ANSWERS[questionIndex] })));
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    const stored = (await Interview.findById(sessionId))!;
    expect([stored.questions[0].answerText, stored.questions[1].answerText]).toEqual([ANSWERS[0], ANSWERS[1]]);
  });

  it('[TC-PUB-P2CE-002] QA-BL-096: three concurrent answers to one question — one 200, two 409 "already answered", the winner is stored', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await startAssessment(app.token);
    const sessionId = (await Interview.findOne({ employerApplicationId: app.applicationId }))!._id;
    raceBarrier({ model: 'Interview', op: 'save', parties: 3, where: (d) => sameId(d._id, sessionId) });
    const texts = ['First concurrent answer to question one.', 'Second concurrent answer to question one.', 'Third concurrent answer to question one.'];
    const results = await Promise.all(texts.map((answerText) => api().post(pub(app.token, '/session/answers')).send({ questionIndex: 0, answerText })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    for (const r of results.filter((x) => x.status === 409)) expect(r.body.message).toBe('This question has already been answered.');
    const winner = texts[results.findIndex((r) => r.status === 200)];
    expect((await Interview.findById(sessionId))!.questions[0].answerText).toBe(winner);
  });

  it('[TC-PUB-P2CE-003] QA-BL-096: a sequential second answer to an answered question is still 409 and does not overwrite', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await startAssessment(app.token);
    expect((await api().post(pub(app.token, '/session/answers')).send({ questionIndex: 0, answerText: ANSWERS[0] })).status).toBe(200);
    const again = await api().post(pub(app.token, '/session/answers')).send({ questionIndex: 0, answerText: 'An attempt to overwrite the saved answer.' });
    expect(again.status).toBe(409);
    expect((await Interview.findOne({ employerApplicationId: app.applicationId }))!.questions[0].answerText).toBe(ANSWERS[0]);
  });
});

describe('QA-BL-097 — integration events of one-time milestones are de-duplicated by the database', () => {
  it('[TC-INTG-P2CE-001] QA-BL-097: the unique partial dedupe index exists on the integration events collection', async () => {
    await EmployerIntegrationEvent.init();
    const indexes = await EmployerIntegrationEvent.collection.indexes();
    const dedupe = indexes.find((i) => i.name === 'organizationId_1_dedupeKey_1_unique');
    expect(dedupe).toMatchObject({ key: { organizationId: 1, dedupeKey: 1 }, unique: true, partialFilterExpression: { dedupeKey: { $type: 'string' } } });
  });

  it('[TC-INTG-P2CE-002] QA-BL-097: concurrent emits of one interview_started milestone store one event; another organization with the same artifact id is unaffected', async () => {
    const orgA = new Types.ObjectId();
    const orgB = new Types.ObjectId();
    const artifactId = new Types.ObjectId().toString();
    const emit = (organizationId: Types.ObjectId) =>
      employerIntegrationEventService.emitEvent({ organizationId, eventType: 'interview_started', sourceArtifactType: 'Interview', sourceArtifactId: artifactId });
    raceBarrier({ model: 'EmployerIntegrationEvent', op: 'save', isNew: true, parties: 3, where: (d) => sameId(d.get('organizationId'), orgA) });
    await Promise.all([emit(orgA), emit(orgA), emit(orgA), emit(orgB)]);
    expect(await EmployerIntegrationEvent.countDocuments({ organizationId: orgA, eventType: 'interview_started', sourceArtifactId: artifactId })).toBe(1);
    expect(await EmployerIntegrationEvent.countDocuments({ organizationId: orgB, eventType: 'interview_started', sourceArtifactId: artifactId })).toBe(1);
  });

  it('[TC-INTG-P2CE-003] QA-BL-097: repeatable event types (report_ready for a regenerated report, per-status changes) are not de-duplicated', async () => {
    const organizationId = new Types.ObjectId();
    const reportId = new Types.ObjectId().toString();
    for (let i = 0; i < 2; i++) {
      await employerIntegrationEventService.emitEvent({ organizationId, eventType: 'report_ready', sourceArtifactType: 'EmployerHiringAssessmentReport', sourceArtifactId: reportId });
    }
    const appId = new Types.ObjectId().toString();
    await employerIntegrationEventService.emitEvent({ organizationId, eventType: 'application_status_changed', sourceArtifactType: 'EmployerJobApplication', sourceArtifactId: `${appId}:screening` });
    await employerIntegrationEventService.emitEvent({ organizationId, eventType: 'application_status_changed', sourceArtifactType: 'EmployerJobApplication', sourceArtifactId: `${appId}:shortlisted` });
    expect(await EmployerIntegrationEvent.countDocuments({ organizationId, eventType: 'report_ready' })).toBe(2);
    expect(await EmployerIntegrationEvent.countDocuments({ organizationId, eventType: 'application_status_changed' })).toBe(2);
    expect(await EmployerIntegrationEvent.countDocuments({ organizationId, dedupeKey: { $exists: true } })).toBe(0);
  });

  it('[TC-INTG-P2CE-004] QA-BL-097: a repeated (non-concurrent) session start returns the same session and records no second interview_started event', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await api().post(pub(app.token, '/accept')).send({});
    await api().post(pub(app.token, '/consent')).send({});
    const first = await api().post(pub(app.token, '/session')).send({});
    const second = await api().post(pub(app.token, '/session')).send({});
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(await Interview.countDocuments({ employerApplicationId: app.applicationId })).toBe(1);
    expect(await EmployerIntegrationEvent.countDocuments({ applicationId: app.applicationId, eventType: 'interview_started' })).toBe(1);
  });
});

describe('QA-BL-111 — candidate portal expiry', () => {
  it('[TC-CPORT-P2CE-001] QA-BL-111: an ACTIVE invitation before its deadline is still "invited" and upcoming; an ACCEPTED one past the deadline stays "in_progress"', async () => {
    const candidate = await createUserWithToken({ label: 'p2ce-portal' });
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail, { email: candidate.user.email });
    const list = await api().get('/api/v1/candidate-portal/assessments').set(authHeader(candidate.token));
    expect(list.body.data.assessments.map((r: { status: string }) => r.status)).toEqual(['invited']);
    const dashboard = await api().get('/api/v1/candidate-portal/dashboard').set(authHeader(candidate.token));
    expect(dashboard.body.data.dashboards[0].upcoming).toHaveLength(1);

    await api().post(`/api/v1/public/employer-interview-invitations/${app.token}/accept`).send({}).expect(200);
    await EmployerInterviewInvitation.updateOne({ applicationId: app.applicationId }, { $set: { expiresAt: new Date(Date.now() - 60_000) } });
    const after = await api().get('/api/v1/candidate-portal/assessments').set(authHeader(candidate.token));
    expect(after.body.data.assessments.map((r: { status: string }) => r.status)).toEqual(['in_progress']);
  });
});
