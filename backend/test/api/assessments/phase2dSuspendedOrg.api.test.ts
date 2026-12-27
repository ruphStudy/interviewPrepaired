/**
 * QA Phase 2D — QA-BL-016: a suspended organization cannot initiate new assessments (module M15).
 *
 * Approved policy: "Suspended organizations cannot initiate new assessments. Inspect existing in-progress journeys and
 * recommend safe handling before changing their behavior." So:
 *  - NEW assessments are refused while the owning organization is SUSPENDED: the employer cannot create, bulk-create
 *    or regenerate invitations, and the candidate cannot accept an ACTIVE invitation or create a session that does
 *    not exist yet (409 ASSESSMENT_UNAVAILABLE, candidate-safe — the suspension is never revealed).
 *  - An assessment that has ALREADY STARTED (a session exists) is deliberately unchanged; TC-PUB-P2D-004 pins today's
 *    behaviour so a later product decision changes it knowingly.
 *  - Reinstating the organization restores everything.
 *
 * Real records over HTTP; AI is the per-file local OpenAI mock (no paid calls); email is captured, never sent.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import { ANSWERS, createEmployer, Employer, installHappyFixtures, invitedApplication, preparedApplication, pub, shortlistWithBlueprint, startHiringAIMock } from './fixtures';
import Organization from '../../../src/models/Organization.model';
import Interview from '../../../src/models/interview.model';
import EmployerInterviewInvitation from '../../../src/models/EmployerInterviewInvitation.model';
import EmployerJobApplication from '../../../src/models/EmployerJobApplication.model';
import EmployerIntegrationEvent from '../../../src/models/EmployerIntegrationEvent.model';
import { OrganizationStatus } from '../../../src/constants/organization';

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
  jest.restoreAllMocks();
});

const UNAVAILABLE = {
  success: false,
  code: 'ASSESSMENT_UNAVAILABLE',
  message: 'This assessment is not available right now. Please contact the hiring team or try again later.',
};
const setStatus = (employer: Employer, status: OrganizationStatus) => Organization.updateOne({ _id: employer.organization._id }, { $set: { status } });
const interviewFor = (applicationId: string) => Interview.findOne({ employerApplicationId: new Types.ObjectId(applicationId) });

describe('QA-BL-016 — a suspended organization cannot initiate new assessments', () => {
  it('[TC-PUB-P2D-001] QA-BL-016: accepting an ACTIVE invitation of a suspended organization is 409 ASSESSMENT_UNAVAILABLE without revealing the suspension; the invitation stays ACTIVE and works again after reinstatement', async () => {
    const employer = await createEmployer('QA Suspended Accept');
    const app = await invitedApplication(employer, mail);
    await setStatus(employer, OrganizationStatus.SUSPENDED);

    // Reading the invitation is unchanged (no new assessment is started by a read).
    await api().get(pub(app.token)).expect(200);
    const res = await api().post(pub(app.token, '/accept')).send({});
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject(UNAVAILABLE);
    expect(JSON.stringify(res.body)).not.toMatch(/suspend/i);
    expect((await EmployerInterviewInvitation.findOne({ applicationId: app.applicationId }).lean())!.status).toBe('active');

    await setStatus(employer, OrganizationStatus.ACTIVE);
    const accepted = await api().post(pub(app.token, '/accept')).send({});
    expect(accepted.status).toBe(200);
    expect((await EmployerInterviewInvitation.findOne({ applicationId: app.applicationId }).lean())!.status).toBe('accepted');
  });

  it('[TC-PUB-P2D-002] QA-BL-016: an accepted invitation without a session cannot start one while suspended (409, no Interview created); an accept replay stays an idempotent 200; reinstatement lets the session start', async () => {
    const employer = await createEmployer('QA Suspended Start');
    const app = await invitedApplication(employer, mail);
    await api().post(pub(app.token, '/accept')).send({}).expect(200);
    await api().post(pub(app.token, '/consent')).send({}).expect(200);
    await setStatus(employer, OrganizationStatus.SUSPENDED);

    expect((await api().post(pub(app.token, '/accept')).send({})).status).toBe(200);
    const res = await api().post(pub(app.token, '/session')).send({});
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject(UNAVAILABLE);
    expect(await interviewFor(app.applicationId)).toBeNull();
    expect(await EmployerIntegrationEvent.countDocuments({ organizationId: employer.organization._id, eventType: 'interview_started' })).toBe(0);

    await setStatus(employer, OrganizationStatus.ACTIVE);
    const started = await api().post(pub(app.token, '/session')).send({});
    expect([200, 201]).toContain(started.status);
    expect(await interviewFor(app.applicationId)).not.toBeNull();
    expect([200, 201]).toContain((await api().post(pub(app.token, '/session/questions')).send({})).status);
  });

  it('[TC-PUB-P2D-003] QA-BL-016: while suspended the employer cannot create, bulk-create or regenerate an interview invitation (409, nothing persisted, no email); after reinstatement the invitation is created', async () => {
    const employer = await createEmployer('QA Suspended Invite');
    const app = await preparedApplication(employer);
    await shortlistWithBlueprint(employer, app);
    const h = authHeader(employer.ownerToken);
    await setStatus(employer, OrganizationStatus.SUSPENDED);
    mail.clear();

    const single = await api().post(`${app.appBase}/interview-invitation`).set(h).send({});
    expect(single.status).toBe(409);
    expect(single.body.message).toBe('Organization is suspended');
    const bulk = await api().post(`${employer.base}/applications/interview-invitations/bulk`).set(h).send({ applicationIds: [app.applicationId] });
    expect(bulk.status).toBe(409);
    const regenerate = await api().post(`${app.appBase}/interview-invitation/regenerate`).set(h).send({});
    expect(regenerate.status).toBe(409);
    expect(await EmployerInterviewInvitation.countDocuments({ applicationId: app.applicationId })).toBe(0);
    expect(mail.messages).toHaveLength(0);

    await setStatus(employer, OrganizationStatus.ACTIVE);
    expect((await api().post(`${app.appBase}/interview-invitation`).set(h).send({})).status).toBe(201);
    expect(await EmployerInterviewInvitation.countDocuments({ applicationId: app.applicationId })).toBe(1);
  });

  it('[TC-PUB-P2D-004] QA-BL-016 (current behaviour, pending decision): an assessment already started before the suspension continues unchanged — answers save, submission completes with its side effects — while employer evaluation is blocked until reinstatement', async () => {
    const employer = await createEmployer('QA Suspended In Progress');
    const app = await invitedApplication(employer, mail);
    const { token } = app;
    await api().post(pub(token, '/accept')).send({}).expect(200);
    await api().post(pub(token, '/consent')).send({}).expect(200);
    await api().post(pub(token, '/session')).send({});
    await api().post(pub(token, '/session/questions')).send({});
    await api().post(pub(token, '/session/answers')).send({ questionIndex: 0, answerText: ANSWERS[0], duration: 30 }).expect(200);

    await setStatus(employer, OrganizationStatus.SUSPENDED);

    // The existing session is still served (idempotent start returns it; no second Interview).
    expect([200, 201]).toContain((await api().post(pub(token, '/session')).send({})).status);
    expect(await Interview.countDocuments({ employerApplicationId: new Types.ObjectId(app.applicationId) })).toBe(1);
    for (let i = 1; i < ANSWERS.length; i++) {
      await api().post(pub(token, '/session/answers')).send({ questionIndex: i, answerText: ANSWERS[i], duration: 30 }).expect(200);
    }
    const submitted = await api().post(pub(token, '/session/complete')).send({});
    expect(submitted.status).toBe(200);
    const interview = (await interviewFor(app.applicationId))!;
    expect(interview.status).toBe('completed');
    expect(interview.questions.every((q) => (q.answerText ?? '').length > 0)).toBe(true);
    // Completion side effects still run for a suspended organization today: pipeline sync and the integration event.
    expect((await EmployerJobApplication.findById(app.applicationId).lean())!.status).toBe('interview');
    expect(await EmployerIntegrationEvent.countDocuments({ organizationId: employer.organization._id, eventType: 'interview_completed' })).toBe(1);

    // Employer-side AI evaluation is an interviews:manage write, so the suspended organization cannot run it.
    const h = authHeader(employer.ownerToken);
    const blocked = await api().post(`${app.appBase}/interview-session/evaluate`).set(h).send({});
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toBe('Organization is suspended');

    await setStatus(employer, OrganizationStatus.ACTIVE);
    expect([200, 201]).toContain((await api().post(`${app.appBase}/interview-session/evaluate`).set(h).send({})).status);
  });
});
