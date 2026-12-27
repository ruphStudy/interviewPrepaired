/**
 * Privacy over HTTP: policy configuration, consent history, data export lifecycle and account deletion
 * (QA Phase 2, group B, module M05).
 *
 * Background work (export generation, deletion cleanup, retention sweep) is driven by calling the real
 * OperationalJobService, exactly as the worker loop does. Exports are written by the local storage provider to the
 * QA temp directory the safety guard configures; a storage outage is simulated at the provider boundary only.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import fs from 'fs';
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { createUser, createUserWithToken, tokenFor, authHeader, testEmail, TEST_PASSWORD } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import { User } from '../../../src/models/user.model';
import { Interview } from '../../../src/models/interview.model';
import { PaymentOrder } from '../../../src/models/PaymentOrder.model';
import { PrivacyExportRequest } from '../../../src/models/PrivacyExportRequest.model';
import { PrivacyActionAudit } from '../../../src/models/PrivacyActionAudit.model';
import { OperationalJob } from '../../../src/models/OperationalJob.model';
import { EmailSuppression } from '../../../src/models/EmailSuppression.model';
import { InterviewCreditLedger } from '../../../src/models/InterviewCreditLedger.model';
import { AuthSession } from '../../../src/models/AuthSession.model';
import { operationalJobService } from '../../../src/services/OperationalJobService';
import { interviewCreditService } from '../../../src/services/InterviewCreditService';
import { getLocalObjectStorageProvider } from '../../../src/storage';
import { LocalObjectStorageProvider } from '../../../src/storage/LocalObjectStorageProvider';
import { OperationalJobType } from '../../../src/constants/operationalJob';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

const HOUR = 3600_000;
const registerBody = (email: string) => ({ name: 'QA Privacy', email, password: TEST_PASSWORD, acceptedTerms: true, acceptedPrivacyPolicy: true });
const requestExport = (token: string) => api().post('/api/v1/privacy/export').set(authHeader(token));
const getExport = (token: string, id: string) => api().get(`/api/v1/privacy/export/${id}`).set(authHeader(token));
const deleteAccount = (token: string, body: Record<string, unknown> = { confirmation: 'DELETE', currentPassword: TEST_PASSWORD }) =>
  api().post('/api/v1/privacy/delete-account').set(authHeader(token)).send(body);

async function addInterview(userId: Types.ObjectId, topic: string, answer = 'my answer') {
  const { insertedId } = await Interview.collection.insertOne({
    userId,
    topic,
    difficulty: 'intermediate',
    experienceYears: 3,
    status: 'completed',
    totalQuestions: 1,
    currentQuestionNumber: 1,
    questions: [{ questionText: `Question about ${topic}`, answerText: answer }],
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  return insertedId;
}

/** Runs the background job loop once, as the worker would, and returns the job rows of one type. */
async function runJobs(jobType: string) {
  await operationalJobService.runOnce();
  return OperationalJob.find({ jobType: jobType as OperationalJobType }).lean();
}

describe('Policy configuration and consent', () => {
  it('[TC-PRIV-001] GET /privacy/policy-config is public and returns the current terms/privacy versions and working links', async () => {
    const res = await api().get('/api/v1/privacy/policy-config');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.data).sort()).toEqual(['privacyPolicyUrl', 'privacyPolicyVersion', 'termsUrl', 'termsVersion']);
    expect(res.body.data.termsVersion).toBe('1.0');
    expect(res.body.data.privacyPolicyVersion).toBe('1.0');
    expect(res.body.data.termsUrl).toMatch(/^https?:\/\/.+\/terms$/);
    expect(res.body.data.privacyPolicyUrl).toMatch(/^https?:\/\/.+\/privacy$/);
  });

  it('[TC-PRIV-002] registration records both consents; GET /privacy/consent returns only the caller\'s own history, allow-listed', async () => {
    const email = testEmail('consent');
    const reg = await api().post('/api/v1/auth/register').send(registerBody(email));
    expect(reg.status).toBe(201);
    const res = await api().get('/api/v1/privacy/consent').set(authHeader(reg.body.data.token));
    expect(res.status).toBe(200);
    const consents = res.body.data.consents;
    expect(consents.map((c: { consentType: string }) => c.consentType).sort()).toEqual(['privacy_policy', 'terms']);
    for (const c of consents) {
      expect(c).toMatchObject({ version: '1.0', accepted: true, source: 'registration' });
      expect(Object.keys(c).sort()).toEqual(['acceptedAt', 'accepted', 'consentType', 'source', 'version'].sort());
    }
    const other = await createUserWithToken({ label: 'no-consent' });
    expect((await api().get('/api/v1/privacy/consent').set(authHeader(other.token))).body.data.consents).toEqual([]);
    expect((await api().get('/api/v1/privacy/consent')).status).toBe(401);
  });
});

describe('Data export lifecycle', () => {
  it('[TC-PRIV-003] requesting an export answers 202 pending at once, audits it and queues exactly one generation job', async () => {
    const { user, token } = await createUserWithToken({ label: 'export' });
    const res = await requestExport(token);
    expect(res.status).toBe(202);
    expect(res.body.data).toMatchObject({ status: 'pending' });
    expect(Object.keys(res.body.data).sort()).toEqual(['id', 'requestedAt', 'status']);
    const id = res.body.data.id;

    expect(await PrivacyExportRequest.findById(id)).toMatchObject({ status: 'pending' });
    expect((await PrivacyExportRequest.findById(id))!.userId.toString()).toBe(user._id.toString());
    expect(await PrivacyActionAudit.countDocuments({ subjectUserId: user._id, action: 'export_requested' })).toBe(1);
    expect(await OperationalJob.countDocuments({ idempotencyKey: `privacy-export:${id}`, status: 'pending' })).toBe(1);

    const list = await api().get('/api/v1/privacy/export').set(authHeader(token));
    expect(list.body.data.requests.map((r: { id: string }) => r.id)).toEqual([id]);
    const status = await getExport(token, id);
    expect(status.status).toBe(200);
    expect(status.body.data).toMatchObject({ id, status: 'pending' });
  });

  it('[TC-PRIV-004] only one export can be in progress: a second request is 409, and two simultaneous requests create one', async () => {
    const a = await createUserWithToken({ label: 'export-dup' });
    expect((await requestExport(a.token)).status).toBe(202);
    const dup = await requestExport(a.token);
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('PRIVACY_EXPORT_ALREADY_PENDING');

    const b = await createUserWithToken({ label: 'export-race' });
    const raced = await Promise.all([requestExport(b.token), requestExport(b.token)]);
    expect(raced.map((r) => r.status).sort()).toEqual([202, 409]);
    expect(await PrivacyExportRequest.countDocuments({ userId: b.user._id })).toBe(1);
  });

  it('[TC-PRIV-005] the generated archive downloads as a JSON attachment holding the caller\'s own data and nothing secret or foreign', async () => {
    const { user, token } = await createUserWithToken({ label: 'export-full', name: 'QA Export Owner' });
    const stranger = await createUser({ label: 'stranger' });
    await addInterview(user._id, 'Owner topic', 'owner answer');
    await addInterview(stranger._id, 'Stranger topic', 'stranger secret answer');
    await interviewCreditService.addCredits({ userId: user._id.toString(), amount: 3, type: 'ADMIN_ADJUSTMENT' });
    await PaymentOrder.create({ userId: user._id, purchaseType: 'credit_pack', creditPackCode: 'SMALL', amountPaise: 39900, currency: 'INR', provider: 'razorpay', status: 'paid', idempotencyKey: 'qa-export-order', receiptReference: 'rcpt_qaexport', paidAt: new Date() });
    const id = (await requestExport(token)).body.data.id;

    const jobs = await runJobs('PRIVACY_EXPORT_GENERATION');
    expect(jobs.find((j) => j.idempotencyKey === `privacy-export:${id}`)).toMatchObject({ status: 'completed' });
    const done = await PrivacyExportRequest.findById(id);
    expect(done).toMatchObject({ status: 'completed', storageProvider: 'local' });
    expect(done!.expiresAt!.getTime() - done!.completedAt!.getTime()).toBeGreaterThan(47 * HOUR);
    expect(done!.expiresAt!.getTime() - done!.completedAt!.getTime()).toBeLessThanOrEqual(48 * HOUR + 1000);
    expect(await PrivacyActionAudit.countDocuments({ subjectUserId: user._id, action: 'export_completed' })).toBe(1);

    const file = await getExport(token, id).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toMatch(/application\/json/);
    expect(file.headers['content-disposition']).toBe(`attachment; filename="privacy-export-${id}.json"`);
    const text = (file.body as Buffer).toString('utf8');
    const bundle = JSON.parse(text);
    expect(bundle.account).toMatchObject({ name: 'QA Export Owner', email: user.email });
    expect(bundle.interviews).toHaveLength(1);
    expect(bundle.interviews[0]).toMatchObject({ topic: 'Owner topic', questions: [{ questionText: 'Question about Owner topic', answerText: 'owner answer' }] });
    expect(bundle.billing.orders).toHaveLength(1);
    expect(bundle.billing.orders[0]).toMatchObject({ creditPackCode: 'SMALL', status: 'paid', amountPaise: 39900 });
    expect(bundle.billing.creditBalance).toEqual({ balance: 3 });
    expect(bundle.privacy.exportRequests).toHaveLength(1);
    for (const forbidden of ['password', 'TokenHash', 'tokenHash', 'idempotencyKey', stranger.email, 'Stranger topic', 'stranger secret answer']) {
      expect(text).not.toContain(forbidden);
    }
  });

  it('[TC-PRIV-006] nobody else can read or download an export: another user, an unknown id and a malformed id are refused', async () => {
    const owner = await createUserWithToken({ label: 'export-owner' });
    const other = await createUserWithToken({ label: 'export-other' });
    const admin = await createUserWithToken({ label: 'export-admin', role: 'admin' });
    const id = (await requestExport(owner.token)).body.data.id;
    await runJobs('PRIVACY_EXPORT_GENERATION');

    for (const token of [other.token, admin.token]) {
      const res = await getExport(token, id);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('PRIVACY_EXPORT_NOT_FOUND');
    }
    expect((await getExport(other.token, new Types.ObjectId().toString())).body.code).toBe('PRIVACY_EXPORT_NOT_FOUND');
    expect((await getExport(owner.token, 'not-an-id')).status).toBe(400);
    expect((await api().get(`/api/v1/privacy/export/${id}`)).status).toBe(401);
    expect((await api().get('/api/v1/privacy/export').set(authHeader(other.token))).body.data.requests).toEqual([]);
  });

  it('[TC-PRIV-007] an expired export is 410; the retention sweep deletes the file and marks it expired; a new export can then be requested', async () => {
    const { token } = await createUserWithToken({ label: 'export-expiry' });
    const id = (await requestExport(token)).body.data.id;
    await runJobs('PRIVACY_EXPORT_GENERATION');
    const completed = await PrivacyExportRequest.findById(id);
    const absolutePath = getLocalObjectStorageProvider()!.resolveAbsolutePath(completed!.objectKey!);
    expect(fs.existsSync(absolutePath)).toBe(true);

    await PrivacyExportRequest.updateOne({ _id: id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const gone = await getExport(token, id);
    expect(gone.status).toBe(410);
    expect(gone.body.code).toBe('PRIVACY_EXPORT_EXPIRED');

    await operationalJobService.cleanupExpiredPrivacyExports();
    const swept = await PrivacyExportRequest.findById(id);
    expect(swept!.status).toBe('expired');
    expect(swept!.objectKey).toBeUndefined();
    expect(fs.existsSync(absolutePath)).toBe(false);
    const status = await getExport(token, id);
    expect(status.status).toBe(200);
    expect(status.body.data).toMatchObject({ id, status: 'expired' });

    expect((await requestExport(token)).status).toBe(202);
  });

  it('[TC-PRIV-008] a storage outage during generation is retried by the job system and the export then completes', async () => {
    const { token } = await createUserWithToken({ label: 'export-retry' });
    await operationalJobService.runOnce(); // drain jobs queued by earlier tests so the simulated outage hits this export
    const id = (await requestExport(token)).body.data.id;
    const upload = jest.spyOn(LocalObjectStorageProvider.prototype, 'uploadObject').mockRejectedValueOnce(new Error('QA simulated storage outage'));
    try {
      await operationalJobService.runOnce();
      const job = await OperationalJob.findOne({ idempotencyKey: `privacy-export:${id}` }).lean();
      expect(job).toMatchObject({ status: 'pending', attemptCount: 1 });
      expect(job!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
      expect((await PrivacyExportRequest.findById(id).lean())!.status).toBe('processing');
      expect((await getExport(token, id)).body.data.status).toBe('processing');

      await OperationalJob.updateOne({ _id: job!._id }, { $set: { nextAttemptAt: new Date() } });
      await operationalJobService.runOnce();
      expect(await OperationalJob.findById(job!._id)).toMatchObject({ status: 'completed' });
      expect(await PrivacyExportRequest.findById(id)).toMatchObject({ status: 'completed' });
      expect(upload).toHaveBeenCalledTimes(2);
    } finally {
      upload.mockRestore();
    }
  });
});

describe('Account deletion', () => {
  it('[TC-PRIV-009] deletion needs the literal DELETE confirmation and the current password; failures change nothing', async () => {
    const { user, token } = await createUserWithToken({ label: 'del-guard' });
    const cases: Array<[Record<string, unknown>, number]> = [
      [{ currentPassword: TEST_PASSWORD }, 400],
      [{ confirmation: 'delete', currentPassword: TEST_PASSWORD }, 400],
      [{ confirmation: 'DELETE' }, 400],
      [{ confirmation: 'DELETE', currentPassword: 'Wrong-Passw0rd-9' }, 401],
    ];
    for (const [body, status] of cases) {
      expect((await deleteAccount(token, body)).status).toBe(status);
    }
    expect((await deleteAccount(token, { confirmation: 'DELETE', currentPassword: 'Wrong-Passw0rd-9' })).body.code).toBe('PRIVACY_REAUTH_REQUIRED');
    expect(await User.findById(user._id)).toMatchObject({ isDeleted: false, isActive: true, email: user.email });
    expect((await api().get('/api/v1/auth/me').set(authHeader(token))).status).toBe(200);
    expect(await PrivacyActionAudit.countDocuments({ subjectUserId: user._id })).toBe(0);
    expect((await api().post('/api/v1/privacy/delete-account').send({ confirmation: 'DELETE', currentPassword: TEST_PASSWORD })).status).toBe(401);
  });

  it('[TC-PRIV-010] self-service deletion revokes every session at once, anonymises the account and blocks sign-in with the old credentials', async () => {
    const { user, token } = await createUserWithToken({ label: 'del-self', name: 'QA To Be Deleted' });
    const otherDevice = await tokenFor(user);
    const res = await deleteAccount(token);
    expect(res.status).toBe(202);
    expect(res.body.data).toEqual({ status: 'processing' });

    for (const t of [token, otherDevice]) expect((await api().get('/api/v1/auth/me').set(authHeader(t))).status).toBe(401);
    expect(await AuthSession.countDocuments({ userId: user._id, revokedAt: { $exists: false } })).toBe(0);
    const login = await api().post('/api/v1/auth/login').send({ email: user.email, password: TEST_PASSWORD });
    expect(login.status).toBe(401);
    expect(login.body.code).toBe('INVALID_CREDENTIALS');

    const stored = await User.findById(user._id).select('+password');
    expect(stored).toMatchObject({ isDeleted: true, isActive: false, name: 'Deleted User', email: `deleted.${user._id}@deleted.invalid` });
    expect(stored!.deletedAt).toBeInstanceOf(Date);
    expect(await stored!.comparePassword(TEST_PASSWORD)).toBe(false);
    expect(await PrivacyActionAudit.findOne({ subjectUserId: user._id, action: 'deletion_requested' })).toMatchObject({ status: 'processing', metadata: { source: 'self_service' } });
    expect(await OperationalJob.countDocuments({ idempotencyKey: `account-deletion:${user._id}` })).toBe(1);
  });

  it('[TC-PRIV-011] the deletion job removes the person\'s interviews only, keeps financial records, suppresses the old address and completes the audit', async () => {
    const { user, token } = await createUserWithToken({ label: 'del-job' });
    const bystander = await createUser({ label: 'bystander' });
    await addInterview(user._id, 'Mine 1');
    await addInterview(user._id, 'Mine 2');
    const theirs = await addInterview(bystander._id, 'Theirs');
    await interviewCreditService.addCredits({ userId: user._id.toString(), amount: 2, type: 'ADMIN_ADJUSTMENT' });
    await PaymentOrder.create({ userId: user._id, purchaseType: 'credit_pack', creditPackCode: 'SINGLE', amountPaise: 9900, currency: 'INR', provider: 'razorpay', status: 'paid', idempotencyKey: 'qa-del-order', receiptReference: 'rcpt_qadelete', paidAt: new Date() });
    const originalEmail = user.email;

    expect((await deleteAccount(token)).status).toBe(202);
    const jobs = await runJobs('ACCOUNT_DELETION');
    expect(jobs.find((j) => j.idempotencyKey === `account-deletion:${user._id}`)).toMatchObject({ status: 'completed' });

    expect(await Interview.countDocuments({ userId: user._id })).toBe(0);
    expect(await Interview.countDocuments({ _id: theirs })).toBe(1);
    expect(await PaymentOrder.countDocuments({ userId: user._id })).toBe(1);
    expect(await InterviewCreditLedger.countDocuments({ userId: user._id })).toBe(1);
    expect(await EmailSuppression.findOne({ normalizedEmail: originalEmail })).toMatchObject({ reason: 'manual' });
    expect(await PrivacyActionAudit.findOne({ subjectUserId: user._id, action: 'deletion_requested' })).toMatchObject({ status: 'completed' });

    // The freed address can open a brand-new, unrelated account.
    const again = await api().post('/api/v1/auth/register').send(registerBody(originalEmail));
    expect(again.status).toBe(201);
    expect(again.body.data.user._id ?? again.body.data.user.id).not.toBe(user._id.toString());
    expect((await api().get('/api/v1/billing/orders').set(authHeader(again.body.data.token))).body.data.total).toBe(0);
  });

  it('[TC-PRIV-012] a super admin deletes a user through the same privacy lifecycle; admins cannot delete themselves; others are refused', async () => {
    const admin = await createUserWithToken({ label: 'del-admin', role: 'admin' });
    const target = await createUserWithToken({ label: 'del-target' });
    const member = await createUserWithToken({ label: 'del-member' });

    expect((await api().delete(`/api/v1/users/${target.user._id}`).set(authHeader(member.token))).status).toBe(403);
    expect((await api().delete(`/api/v1/users/${admin.user._id}`).set(authHeader(admin.token))).status).toBe(400);
    expect((await api().delete(`/api/v1/users/${new Types.ObjectId()}`).set(authHeader(admin.token))).status).toBe(404);

    const res = await api().delete(`/api/v1/users/${target.user._id}`).set(authHeader(admin.token));
    expect(res.status).toBe(202);
    expect((await api().get('/api/v1/auth/me').set(authHeader(target.token))).status).toBe(401);
    expect(await User.findById(target.user._id)).toMatchObject({ isDeleted: true, name: 'Deleted User' });
    const audit = await PrivacyActionAudit.findOne({ subjectUserId: target.user._id, action: 'deletion_requested' });
    expect(audit).toMatchObject({ metadata: { source: 'admin' } });
    expect(audit!.actorUserId!.toString()).toBe(admin.user._id.toString());

    expect((await api().delete(`/api/v1/users/${target.user._id}`).set(authHeader(admin.token))).status).toBe(202);
    expect(await PrivacyActionAudit.countDocuments({ subjectUserId: target.user._id, action: 'deletion_requested' })).toBe(1);
    expect(await User.findById(admin.user._id)).toMatchObject({ isDeleted: false });
  });
});
