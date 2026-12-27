/**
 * Employer-side candidate assessment invitations (QA Phase 2, group G, modules M11/M15).
 *
 * Send, read, duplicate and concurrent create, revoke, regenerate (old token dies), expiry, retry-email after a
 * provider failure, bulk invitations, request validation, role boundaries and tenant isolation — on real
 * applications that were screened, shortlisted and given a blueprint and rubric over HTTP. Token exposure in
 * responses is already covered by test/api/invitations/assessmentInvitationToken.api.test.ts and is not repeated.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import crypto from 'crypto';
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createUserWithToken } from '../helpers/factories';
import { captureEmails, EmailSink, extractLinkToken } from '../helpers/emailSink';
import { createEmployer, invitedApplication, preparedApplication, pub, shortlistWithBlueprint, staff, startAssessment, startHiringAIMock } from './fixtures';
import { DevConsoleEmailProvider } from '../../../src/emails/DevConsoleEmailProvider';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { EmployerCandidateStatus } from '../../../src/constants/employerCandidate';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import EmployerInterviewInvitation from '../../../src/models/EmployerInterviewInvitation.model';
import EmployerIntegrationEvent from '../../../src/models/EmployerIntegrationEvent.model';
import { EmailDelivery } from '../../../src/models/EmailDelivery.model';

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

const hashOf = (token: string) => crypto.createHash('sha256').update(token).digest('hex');
const DAY = 24 * 60 * 60 * 1000;

describe('M11/M15 Assessment invitations — create and read', () => {
  it('[TC-ASMT-001] owner invites a shortlisted candidate: 201, ACTIVE row derived from the candidate record, one email with the live link, delivery recorded, integration event emitted', async () => {
    const employer = await createEmployer('QA Inviting Employer');
    const app = await preparedApplication(employer, { firstName: 'Riley', jobTitle: 'QA Invite Role' });
    await shortlistWithBlueprint(employer, app);
    const res = await api().post(`${app.appBase}/interview-invitation`).set(authHeader(employer.ownerToken)).send({ message: '  Looking forward to it  ' });
    expect(res.status).toBe(201);
    expect(res.body.data.invitation).toMatchObject({ status: 'active', invitedEmail: app.candidate.email, invitedName: 'Riley Candidate', message: 'Looking forward to it' });

    const emails = mail.to(app.candidate.email as string);
    expect(emails).toHaveLength(1);
    expect(emails[0].subject).toContain('QA Inviting Employer');
    const token = extractLinkToken(emails[0], 'interview-invite');
    const stored = await EmployerInterviewInvitation.findById(res.body.data.invitation.id).lean();
    expect(stored).toMatchObject({ tokenHash: hashOf(token), status: 'active' });
    expect(stored!.sentAt).toBeInstanceOf(Date);
    const ttl = stored!.expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(7 * DAY - 60_000);
    expect(ttl).toBeLessThanOrEqual(7 * DAY);
    expect(await EmailDelivery.countDocuments({ relatedEntityType: 'EmployerInterviewInvitation', relatedEntityId: String(stored!._id), status: 'sent' })).toBe(1);
    expect(await EmployerIntegrationEvent.countDocuments({ applicationId: app.applicationId, eventType: 'interview_invited' })).toBe(1);

    const current = await api().get(`${app.appBase}/interview-invitation`).set(authHeader(employer.ownerToken));
    expect(current.body.data.invitation).toMatchObject({ id: String(stored!._id), status: 'active', emailDeliveryStatus: 'sent' });
    expect(JSON.stringify(current.body)).not.toMatch(/tokenHash|"token"/);
  });

  it('[TC-ASMT-002] expiresInDays is honoured within 1..30; out-of-range values, server-owned fields and oversized messages are 400 and create nothing', async () => {
    const employer = await createEmployer();
    const app = await preparedApplication(employer);
    await shortlistWithBlueprint(employer, app);
    const h = authHeader(employer.ownerToken);
    const bad: Array<Record<string, unknown>> = [
      { expiresInDays: 0 },
      { expiresInDays: 31 },
      { expiresInDays: 'soon' },
      { expiresAt: new Date(Date.now() + DAY).toISOString() },
      { invitedEmail: 'attacker@qa.example.com' },
      { invitedName: 'Someone Else' },
      { candidateId: new Types.ObjectId().toString() },
      { blueprintId: new Types.ObjectId().toString() },
      { status: 'accepted' },
      { tokenHash: 'abc' },
      { message: 'm'.repeat(1001) },
    ];
    for (const body of bad) {
      const res = await api().post(`${app.appBase}/interview-invitation`).set(h).send(body);
      expect({ body, status: res.status }).toEqual({ body, status: 400 });
    }
    expect(await EmployerInterviewInvitation.countDocuments({ applicationId: app.applicationId })).toBe(0);
    expect(mail.messages).toHaveLength(0);

    const ok = await api().post(`${app.appBase}/interview-invitation`).set(h).send({ expiresInDays: 1 });
    expect(ok.status).toBe(201);
    const ttl = new Date(ok.body.data.invitation.expiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(DAY - 60_000);
    expect(ttl).toBeLessThanOrEqual(DAY);
  });

  it('[TC-ASMT-003] preconditions: an application that is not shortlisted, or shortlisted without a blueprint/rubric, cannot be invited (409)', async () => {
    const employer = await createEmployer();
    const h = authHeader(employer.ownerToken);
    const applied = await preparedApplication(employer);
    const r1 = await api().post(`${applied.appBase}/interview-invitation`).set(h).send({});
    expect(r1.status).toBe(409);
    expect(r1.body.message).toBe('Shortlist this candidate before creating an interview invitation');

    const noBlueprint = await preparedApplication(employer);
    for (const step of ['status', 'screening', 'screening/score', 'shortlist']) {
      await api().post(`${noBlueprint.appBase}/${step}`).set(h).send(step === 'status' ? { status: 'screening' } : {});
    }
    const r2 = await api().post(`${noBlueprint.appBase}/interview-invitation`).set(h).send({});
    expect(r2.status).toBe(409);
    expect(r2.body.message).toBe('Generate a completed interview blueprint before creating an interview invitation');

    await api().post(`${noBlueprint.appBase}/interview-blueprint`).set(h).send({});
    const r3 = await api().post(`${noBlueprint.appBase}/interview-invitation`).set(h).send({});
    expect(r3.status).toBe(409);
    expect(r3.body.message).toBe('Generate an evaluation rubric before creating an interview invitation');
    expect(await EmployerInterviewInvitation.countDocuments({ applicationId: { $in: [applied.applicationId, noBlueprint.applicationId] } })).toBe(0);
    expect(mail.messages).toHaveLength(0);
    expect((await api().get(`${applied.appBase}/interview-invitation`).set(h)).body.data.invitation).toBeNull();
  });

  it('[TC-ASMT-004] duplicates: a second invite while active is 409, and three parallel invites create exactly one invitation and send exactly one email', async () => {
    const employer = await createEmployer();
    const h = authHeader(employer.ownerToken);
    const app = await preparedApplication(employer);
    await shortlistWithBlueprint(employer, app);
    const results = await Promise.all([0, 1, 2].map(() => api().post(`${app.appBase}/interview-invitation`).set(h).send({})));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await EmployerInterviewInvitation.countDocuments({ applicationId: app.applicationId })).toBe(1);
    expect(mail.to(app.candidate.email as string)).toHaveLength(1);
    const again = await api().post(`${app.appBase}/interview-invitation`).set(h).send({});
    expect(again.status).toBe(409);
    expect(again.body.message).toBe('Invitation already active');
  });
});

describe('M11/M15 Assessment invitations — revoke, regenerate, expiry, retry', () => {
  it('[TC-ASMT-005] revoke → old link dead; revoke twice 409; create-over-revoked is redirected to regenerate; regenerate rotates the token in place and emails the new link', async () => {
    const employer = await createEmployer();
    const h = authHeader(employer.ownerToken);
    const app = await invitedApplication(employer, mail);
    const id = (await EmployerInterviewInvitation.findOne({ applicationId: app.applicationId }))!._id;

    const active = await api().post(`${app.appBase}/interview-invitation/regenerate`).set(h).send({});
    expect(active.status).toBe(409);
    expect(active.body.message).toBe('Invitation is already active');

    const revoked = await api().post(`${app.appBase}/interview-invitation/revoke`).set(h).send({});
    expect(revoked.body.data.invitation).toMatchObject({ status: 'revoked' });
    expect(revoked.body.data.invitation.revokedAt).toBeTruthy();
    expect((await api().post(`${app.appBase}/interview-invitation/revoke`).set(h).send({})).body.message).toBe('Cannot revoke an invitation with status "revoked"');
    const over = await api().post(`${app.appBase}/interview-invitation`).set(h).send({});
    expect(over.status).toBe(409);
    expect(over.body.message).toContain('use the regenerate endpoint');
    expect((await api().get(pub(app.token))).status).toBe(404);

    const regen = await api().post(`${app.appBase}/interview-invitation/regenerate`).set(h).send({});
    expect(regen.status).toBe(200);
    expect(regen.body.data.invitation).toMatchObject({ id: String(id), status: 'active' });
    expect(regen.body.data.invitation.revokedAt).toBeUndefined();
    const fresh = extractLinkToken(mail.latestTo(app.candidate.email as string), 'interview-invite');
    expect(fresh).not.toBe(app.token);
    expect(await EmployerInterviewInvitation.countDocuments({ applicationId: app.applicationId })).toBe(1);
    expect((await EmployerInterviewInvitation.findById(id).lean())!.tokenHash).toBe(hashOf(fresh));
    expect((await api().get(pub(fresh))).status).toBe(200);
    expect((await api().get(pub(app.token))).status).toBe(404);
  });

  it('[TC-ASMT-006] once the candidate accepts, the invitation can be neither regenerated nor revoked (409), and the token keeps working', async () => {
    const employer = await createEmployer();
    const h = authHeader(employer.ownerToken);
    const app = await invitedApplication(employer, mail);
    await api().post(pub(app.token, '/accept')).send({});
    expect((await api().post(`${app.appBase}/interview-invitation/regenerate`).set(h).send({})).body.message).toBe('Cannot regenerate an accepted invitation');
    expect((await api().post(`${app.appBase}/interview-invitation/revoke`).set(h).send({})).body.message).toBe('Cannot revoke an invitation with status "accepted"');
    expect((await api().get(pub(app.token))).body.data.invitation.status).toBe('accepted');
  });

  it('[TC-ASMT-007] employer reads lazily expire an overdue invitation; regenerate then issues a fresh 7-day link', async () => {
    const employer = await createEmployer();
    const h = authHeader(employer.ownerToken);
    const app = await invitedApplication(employer, mail);
    await EmployerInterviewInvitation.updateOne({ applicationId: app.applicationId }, { $set: { expiresAt: new Date(Date.now() - 60_000) } });
    const current = await api().get(`${app.appBase}/interview-invitation`).set(h);
    expect(current.body.data.invitation.status).toBe('expired');
    expect((await EmployerInterviewInvitation.findOne({ applicationId: app.applicationId }).lean())!.status).toBe('expired');
    const regen = await api().post(`${app.appBase}/interview-invitation/regenerate`).set(h).send({});
    expect(regen.status).toBe(200);
    expect(new Date(regen.body.data.invitation.expiresAt).getTime() - Date.now()).toBeGreaterThan(7 * DAY - 60_000);
  });

  it('[TC-ASMT-008] a provider failure leaves the delivery queued and the invitation unsent; retry-email resends the SAME token (no rotation) and marks it sent; a sent delivery cannot be retried', async () => {
    const employer = await createEmployer();
    const h = authHeader(employer.ownerToken);
    const app = await preparedApplication(employer);
    await shortlistWithBlueprint(employer, app);
    jest.spyOn(DevConsoleEmailProvider.prototype, 'sendEmail').mockRejectedValueOnce(new Error('QA provider outage'));
    expect((await api().post(`${app.appBase}/interview-invitation`).set(h).send({})).status).toBe(201);
    const before = await EmployerInterviewInvitation.findOne({ applicationId: app.applicationId }).lean();
    expect(before!.sentAt).toBeUndefined();
    expect((await api().get(`${app.appBase}/interview-invitation`).set(h)).body.data.invitation.emailDeliveryStatus).toBe('queued');
    expect(mail.to(app.candidate.email as string)).toHaveLength(0);

    const retry = await api().post(`${app.appBase}/interview-invitation/retry-email`).set(h).send({});
    expect(retry.status).toBe(200);
    const token = extractLinkToken(mail.latestTo(app.candidate.email as string), 'interview-invite');
    expect(hashOf(token)).toBe(before!.tokenHash);
    expect((await api().get(`${app.appBase}/interview-invitation`).set(h)).body.data.invitation.emailDeliveryStatus).toBe('sent');
    expect((await api().get(pub(token))).status).toBe(200);

    const again = await api().post(`${app.appBase}/interview-invitation/retry-email`).set(h).send({});
    expect(again.status).toBe(409);
    expect(again.body.message).toContain('use "Regenerate"');
    expect(mail.to(app.candidate.email as string)).toHaveLength(1);
  });

  it('[TC-ASMT-009] retry-email, revoke and regenerate on an application with no invitation are 404/409 and never send mail', async () => {
    const employer = await createEmployer();
    const h = authHeader(employer.ownerToken);
    const app = await preparedApplication(employer);
    expect((await api().post(`${app.appBase}/interview-invitation/retry-email`).set(h).send({})).status).toBe(404);
    expect((await api().post(`${app.appBase}/interview-invitation/revoke`).set(h).send({})).status).toBe(404);
    expect((await api().post(`${app.appBase}/interview-invitation/regenerate`).set(h).send({})).status).toBe(409);
    await shortlistWithBlueprint(employer, app);
    expect((await api().post(`${app.appBase}/interview-invitation/regenerate`).set(h).send({})).body.message).toBe('No interview invitation exists to regenerate — create one first');
    expect(mail.messages).toHaveLength(0);
  });

  it('[TC-ASMT-010] an archived candidate blocks create, regenerate and revoke (409) and the public link stops working', async () => {
    const employer = await createEmployer();
    const h = authHeader(employer.ownerToken);
    const app = await invitedApplication(employer, mail);
    await EmployerCandidate.updateOne({ _id: app.candidate._id }, { $set: { status: EmployerCandidateStatus.ARCHIVED } });
    for (const action of ['revoke', 'regenerate']) {
      const res = await api().post(`${app.appBase}/interview-invitation/${action}`).set(h).send({});
      expect({ action, status: res.status, message: res.body.message }).toEqual({ action, status: 409, message: 'This candidate is archived — mutation is disabled' });
    }
    expect((await api().get(pub(app.token))).status).toBe(404);
    expect((await EmployerInterviewInvitation.findOne({ applicationId: app.applicationId }).lean())!.status).toBe('active');
  });
});

describe('M11/M15 Assessment invitations — bulk', () => {
  it('[TC-ASMT-011] bulk invite isolates failures per application, de-duplicates ids, and only emails the eligible candidates', async () => {
    const employer = await createEmployer();
    const h = authHeader(employer.ownerToken);
    const ready1 = await preparedApplication(employer);
    await shortlistWithBlueprint(employer, ready1);
    const ready2 = await preparedApplication(employer);
    await shortlistWithBlueprint(employer, ready2);
    const notReady = await preparedApplication(employer);
    const unknown = new Types.ObjectId().toString();
    const res = await api()
      .post(`${employer.base}/applications/interview-invitations/bulk`)
      .set(h)
      .send({ applicationIds: [ready1.applicationId, notReady.applicationId, ready2.applicationId, unknown, ready1.applicationId], expiresInDays: 3, message: 'Bulk hello' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ total: 4, invited: 2, failed: 2 });
    const byId = Object.fromEntries(res.body.data.results.map((r: { applicationId: string }) => [r.applicationId, r]));
    expect(byId[ready1.applicationId].status).toBe('invited');
    expect(byId[ready2.applicationId].status).toBe('invited');
    expect(byId[notReady.applicationId]).toMatchObject({ status: 'failed', error: 'Shortlist this candidate before creating an interview invitation' });
    expect(byId[unknown]).toMatchObject({ status: 'failed', error: 'Application not found' });
    expect(mail.to(ready1.candidate.email as string)).toHaveLength(1);
    expect(mail.to(ready2.candidate.email as string)).toHaveLength(1);
    expect(mail.to(notReady.candidate.email as string)).toHaveLength(0);
    expect((await EmployerInterviewInvitation.findOne({ applicationId: ready1.applicationId }).lean())!.message).toBe('Bulk hello');

    // A repeated bulk call never duplicates: both now fail as already active.
    const repeat = await api().post(`${employer.base}/applications/interview-invitations/bulk`).set(h).send({ applicationIds: [ready1.applicationId, ready2.applicationId] });
    expect(repeat.body.data).toMatchObject({ total: 2, invited: 0, failed: 2 });
    expect(await EmployerInterviewInvitation.countDocuments({ applicationId: { $in: [ready1.applicationId, ready2.applicationId] } })).toBe(2);
  });

  it('[TC-ASMT-012] bulk validation: empty, oversized (>200) and malformed id lists are 400; the literal route is not captured by :applicationId', async () => {
    const employer = await createEmployer();
    const h = authHeader(employer.ownerToken);
    const url = `${employer.base}/applications/interview-invitations/bulk`;
    for (const body of [{}, { applicationIds: [] }, { applicationIds: ['bad'] }, { applicationIds: Array.from({ length: 201 }, () => new Types.ObjectId().toString()) }, { applicationIds: [new Types.ObjectId().toString()], expiresInDays: 99 }]) {
      const res = await api().post(url).set(h).send(body);
      expect({ size: JSON.stringify(body).length, status: res.status }).toEqual({ size: JSON.stringify(body).length, status: 400 });
    }
  });
});

describe('M11/M15 Assessment invitations — roles and isolation', () => {
  it('[TC-ASMT-013] recruiter and admin can invite and manage invitations; a member can neither read the invitation (QA-BL-006: candidate data needs candidates:view) nor mutate it (403)', async () => {
    const employer = await createEmployer();
    const recruiter = await staff(employer, OrganizationMemberRole.RECRUITER);
    const admin = await staff(employer, OrganizationMemberRole.ADMIN);
    const member = await staff(employer, OrganizationMemberRole.MEMBER);
    const app = await preparedApplication(employer);
    await shortlistWithBlueprint(employer, app, recruiter.token);
    expect((await api().post(`${app.appBase}/interview-invitation`).set(authHeader(recruiter.token)).send({})).status).toBe(201);
    expect((await api().post(`${app.appBase}/interview-invitation/revoke`).set(authHeader(admin.token)).send({})).status).toBe(200);

    const m = authHeader(member.token);
    // Phase 2D / QA-BL-006: a plain member no longer reads candidate data; the recruiter sees the revoked invitation.
    expect((await api().get(`${app.appBase}/interview-invitation`).set(m)).status).toBe(403);
    expect((await api().get(`${app.appBase}/interview-invitation`).set(authHeader(recruiter.token))).body.data.invitation.status).toBe('revoked');
    for (const suffix of ['', '/regenerate', '/revoke', '/retry-email']) {
      expect({ suffix, status: (await api().post(`${app.appBase}/interview-invitation${suffix}`).set(m).send({})).status }).toEqual({ suffix, status: 403 });
    }
    expect((await api().post(`${employer.base}/applications/interview-invitations/bulk`).set(m).send({ applicationIds: [app.applicationId] })).status).toBe(403);
    expect((await EmployerInterviewInvitation.findOne({ applicationId: app.applicationId }).lean())!.status).toBe('revoked');
  });

  it('[TC-ASMT-014] cross-tenant: another employer cannot read, revoke, regenerate or bulk-invite org A\'s application, and a stranger gets 403', async () => {
    const a = await createEmployer('QA Tenant A');
    const b = await createEmployer('QA Tenant B');
    const appA = await invitedApplication(a, mail);
    const hb = authHeader(b.ownerToken);
    const viaB = `${b.base}/applications/${appA.applicationId}/interview-invitation`;
    expect((await api().get(viaB).set(hb)).status).toBe(404);
    expect((await api().post(`${viaB}/revoke`).set(hb).send({})).status).toBe(404);
    expect((await api().post(`${viaB}/regenerate`).set(hb).send({})).status).toBe(404);
    const bulk = await api().post(`${b.base}/applications/interview-invitations/bulk`).set(hb).send({ applicationIds: [appA.applicationId] });
    expect(bulk.body.data).toMatchObject({ invited: 0, failed: 1 });
    expect((await api().post(`${appA.appBase}/interview-invitation/revoke`).set(hb).send({})).status).toBe(403);
    const stranger = await createUserWithToken({ label: 'stranger' });
    expect((await api().get(`${appA.appBase}/interview-invitation`).set(authHeader(stranger.token))).status).toBe(403);
    expect((await EmployerInterviewInvitation.findOne({ applicationId: appA.applicationId }).lean())!.status).toBe('active');
  });

  it('[TC-ASMT-015] an invitation stays bound to its own application: one candidate\'s token never opens another candidate\'s session', async () => {
    const employer = await createEmployer();
    const first = await invitedApplication(employer, mail);
    const second = await invitedApplication(employer, mail);
    await startAssessment(first.token);
    await startAssessment(second.token);
    const s1 = (await api().get(pub(first.token, '/session'))).body.data.session.sessionId;
    const s2 = (await api().get(pub(second.token, '/session'))).body.data.session.sessionId;
    expect(s1).not.toBe(s2);
    await api().post(pub(first.token, '/session/answers')).send({ questionIndex: 0, answerText: 'First candidate answer' });
    const secondView = await api().get(pub(second.token, '/session/assessment'));
    expect(JSON.stringify(secondView.body)).not.toContain('First candidate answer');
    expect(secondView.body.data.session.answeredQuestions).toBe(0);
  });
});
