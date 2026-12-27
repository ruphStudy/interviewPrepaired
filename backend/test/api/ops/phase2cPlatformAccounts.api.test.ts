/**
 * QA Phase 2C, workstream C — regression coverage for the platform-wide request handling, Super Admin, account and
 * operations fixes (QA-BL-090, 064, 082, 078, 103, 105, 057, 080, 058, 070, 113). Real Express app, real services and
 * models on the isolated in-memory database; the email provider is replaced at its send boundary only.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createOrganization, createUser, createUserWithToken, testEmail, tokenFor, TEST_PASSWORD } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import { ADMIN_BASE, createSuperAdmin, seedInterview } from '../admin/fixtures';
import { User } from '../../../src/models/user.model';
import Organization from '../../../src/models/Organization.model';
import OrganizationMember from '../../../src/models/OrganizationMember.model';
import { OrganizationProvisioningAudit } from '../../../src/models/OrganizationProvisioningAudit.model';
import { Interview } from '../../../src/models/interview.model';
import { OperationalJob } from '../../../src/models/OperationalJob.model';
import { EmailDelivery } from '../../../src/models/EmailDelivery.model';
import { EmailSuppression } from '../../../src/models/EmailSuppression.model';
import { OperationalJobType } from '../../../src/constants/operationalJob';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { EmailSuppressionReason, EmailTemplateCode } from '../../../src/constants/email';
import { operationalJobService } from '../../../src/services/OperationalJobService';
import { emailRetryService } from '../../../src/services/EmailRetryService';
import { transactionalEmailService } from '../../../src/services/TransactionalEmailService';
import { emailWebhookService } from '../../../src/services/EmailWebhookService';
import { organizationProvisioningService } from '../../../src/services/OrganizationProvisioningService';
import { organizationInvitationService } from '../../../src/services/OrganizationInvitationService';
import { userIdentityService } from '../../../src/services/UserIdentityService';
import { organizationService } from '../../../src/services/OrganizationService';
import { ApiError } from '../../../src/utils/ApiError';

const ORGS = `${ADMIN_BASE}/organizations`;
const HOURS_AGO = (h: number) => new Date(Date.now() - h * 3600_000);

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => {
  mail.restore();
  jest.restoreAllMocks();
});

const registerBody = (email: string) => ({ name: 'QA Phase2C', email, password: TEST_PASSWORD, acceptedTerms: true, acceptedPrivacyPolicy: true });

describe('Platform request handling (QA-BL-090, QA-BL-064)', () => {
  it('[TC-PLAT-ERR-036] QA-BL-090: over HTTP a truncated JSON body is 400 MALFORMED_BODY and a body over 10 MB is 413, both with safe messages', async () => {
    const { token } = await createUserWithToken({ label: 'p2c-json' });
    const truncated = await api().post('/api/v1/question-sets').set(authHeader(token)).set('Content-Type', 'application/json').send('{"name": "x", "secret": "body-echo-');
    expect(truncated.status).toBe(400);
    expect(truncated.body).toMatchObject({ success: false, code: 'MALFORMED_BODY' });
    expect(JSON.stringify(truncated.body)).not.toContain('body-echo');

    const huge = await api().post('/api/v1/question-sets').set(authHeader(token)).send({ name: 'x', blob: 'q'.repeat(10 * 1024 * 1024 + 10) });
    expect(huge.status).toBe(413);
    expect(huge.body).toMatchObject({ success: false, code: 'PAYLOAD_TOO_LARGE' });
  });

  it('[TC-PLAT-ERR-037] QA-BL-064: a knowledge-base upload over 5 MB is 413 FILE_TOO_LARGE and a file under the wrong field is 400 UNEXPECTED_FILE_FIELD; nothing is stored', async () => {
    const { organization, owner } = await createOrganization({ type: OrganizationType.COMPANY });
    const token = await tokenFor(owner);
    const kb = await api().post(`/api/v1/organizations/${organization._id}/knowledge-bases`).set(authHeader(token)).send({ name: 'KB' }).expect(201);
    const path = `/api/v1/organizations/${organization._id}/knowledge-bases/${kb.body.data.id}/documents/upload`;

    const big = await api().post(path).set(authHeader(token)).attach('file', Buffer.alloc(5 * 1024 * 1024 + 1, 0x61), { filename: 'big.txt', contentType: 'text/plain' });
    expect(big.status).toBe(413);
    expect(big.body.code).toBe('FILE_TOO_LARGE');
    expect(big.body.message).not.toMatch(/multer|File too large/);

    const wrongField = await api().post(path).set(authHeader(token)).attach('document', Buffer.from('hello'), { filename: 'notes.txt', contentType: 'text/plain' });
    expect(wrongField.status).toBe(400);
    expect(wrongField.body.code).toBe('UNEXPECTED_FILE_FIELD');
  });
});

describe('Super Admin search and analytics (QA-BL-078, QA-BL-103)', () => {
  it('[TC-ADM-USR-031] QA-BL-078: metacharacters match literally, "(" is not a 500, and search/topic longer than 200 characters is a 400', async () => {
    const { token } = await createSuperAdmin('p2c-search');
    const dotted = await createUser({ label: 'p2c-dot', name: 'QA a.b Literal' });
    await createUser({ label: 'p2c-nodot', name: 'QA axb Pattern' });
    await seedInterview(dotted, { topic: 'Topic a.b literal' });
    await seedInterview(dotted, { topic: 'Topic axb pattern' });

    const users = await api().get(`${ADMIN_BASE}/users?search=${encodeURIComponent('a.b')}`).set(authHeader(token));
    expect(users.status).toBe(200);
    expect(users.body.data.users.map((u: { _id: string }) => u._id)).toEqual([dotted._id.toString()]);
    expect((await api().get(`${ADMIN_BASE}/users?search=${encodeURIComponent('(')}`).set(authHeader(token))).status).toBe(200);

    const interviews = await api().get(`${ADMIN_BASE}/interviews?topic=${encodeURIComponent('a.b')}`).set(authHeader(token));
    expect(interviews.status).toBe(200);
    expect(interviews.body.data.pagination.total).toBe(1);

    expect((await api().get(`${ADMIN_BASE}/users?search=${'x'.repeat(201)}`).set(authHeader(token))).status).toBe(400);
    expect((await api().get(`${ADMIN_BASE}/interviews?topic=${'x'.repeat(201)}`).set(authHeader(token))).status).toBe(400);
  });

  it('[TC-ADM-ANL-030] QA-BL-103: scores 8 and 10 both land in the top (8-10) bucket, lower scores in theirs, and no "Other" bucket appears', async () => {
    const { token } = await createSuperAdmin('p2c-analytics');
    const user = await createUser({ label: 'p2c-scores' });
    for (const score of [0, 7.9, 8, 10]) {
      await seedInterview(user, { status: 'evaluated', averageOverallScore: score });
    }
    const res = await api().get(`${ADMIN_BASE}/analytics`).set(authHeader(token));
    expect(res.status).toBe(200);
    const buckets = Object.fromEntries(res.body.data.scoreDistribution.map((b: { _id: unknown; count: number }) => [String(b._id), b.count]));
    expect(buckets).toEqual({ '0': 1, '6': 1, '8': 2 });
  });
});

describe('Account list paging and personal stats (QA-BL-082, QA-BL-105)', () => {
  it('[TC-PROF-030] QA-BL-082: GET /users rejects page 0, non-numeric page, limit 0 and limit 101 with 400; valid paging still works; a non-admin is still 403', async () => {
    const admin = await createUserWithToken({ label: 'p2c-users-admin', role: 'admin' });
    for (const q of ['page=0', 'page=abc', 'limit=0', 'limit=101', 'page=1.5']) {
      const res = await api().get(`/api/v1/users?${q}`).set(authHeader(admin.token));
      expect({ q, status: res.status }).toEqual({ q, status: 400 });
    }
    const ok = await api().get('/api/v1/users?page=1&limit=1').set(authHeader(admin.token));
    expect(ok.status).toBe(200);
    expect(ok.body.data).toHaveLength(1);
    expect(ok.body.pagination ?? ok.body.meta?.pagination ?? ok.body).toBeDefined();

    const plain = await createUserWithToken({ label: 'p2c-users-plain' });
    expect((await api().get('/api/v1/users?page=-1').set(authHeader(plain.token))).status).toBe(403);
  });

  it('[TC-PROF-031] QA-BL-105: with interviews inserted out of order, lastInterviewDate (response and persisted user.stats) is the newest and recentInterviews is newest first', async () => {
    const { user, token } = await createUserWithToken({ label: 'p2c-stats' });
    const base = { userId: user._id, topic: 'QA', difficulty: 'beginner', experienceYears: 1, status: 'completed', totalQuestions: 1, currentQuestionNumber: 1, questions: [] };
    const dates = ['2026-03-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'];
    await Interview.collection.insertMany(dates.map((d) => ({ ...base, createdAt: new Date(d) })));

    const res = await api().get('/api/v1/users/stats').set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data.lastInterviewDate).toBe('2026-07-01T00:00:00.000Z');
    expect(res.body.data.recentInterviews.map((i: { createdAt: string }) => i.createdAt)).toEqual([
      '2026-07-01T00:00:00.000Z',
      '2026-03-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
    ]);
    expect((await User.findById(user._id).lean())!.stats?.lastInterviewDate?.toISOString()).toBe('2026-07-01T00:00:00.000Z');
  });

  it('[TC-COLLAB-032] QA-BL-082: collaboration inboxes reject non-numeric/zero paging with 400 and accept the maximum page size', async () => {
    const { organization, owner } = await createOrganization({ type: OrganizationType.COMPANY });
    const token = await tokenFor(owner);
    const base = `/api/v1/organizations/${organization._id}/collaboration`;
    expect((await api().get(`${base}/notifications`).set(authHeader(token)).query({ page: 'abc' })).status).toBe(400);
    expect((await api().get(`${base}/mentions`).set(authHeader(token)).query({ limit: 0 })).status).toBe(400);
    const max = await api().get(`${base}/notifications`).set(authHeader(token)).query({ page: 1, limit: 100 });
    expect(max.status).toBe(200);
    expect(JSON.stringify(max.body)).toContain('"limit":100');
    expect((await api().get(`${base}/mentions`).set(authHeader(token)).query({ page: 2, limit: 3 })).status).toBe(200);
  });
});

describe('Organization ownership transfer (QA-BL-057)', () => {
  it('[TC-ADM-ORG-030] QA-BL-057: transferring a suspended organization to an EXISTING user is refused with 409 and changes no membership, audit or mail', async () => {
    const { token } = await createSuperAdmin('p2c-transfer');
    const { organization, owner } = await createOrganization({ status: OrganizationStatus.SUSPENDED });
    const target = await createUser({ label: 'p2c-existing-target' });
    const res = await api().post(`${ORGS}/${organization._id}/change-owner`).set(authHeader(token)).send({ email: target.email });
    expect(res.status).toBe(409);
    expect((await Organization.findById(organization._id))!.ownerUserId.toString()).toBe(owner._id.toString());
    expect(await OrganizationMember.findOne({ organizationId: organization._id, userId: owner._id }).lean()).toMatchObject({ role: OrganizationMemberRole.OWNER });
    expect(await OrganizationMember.countDocuments({ organizationId: organization._id, userId: target._id })).toBe(0);
    expect(await OrganizationProvisioningAudit.countDocuments({ organizationId: organization._id, action: 'owner_changed' })).toBe(0);
    expect(mail.to(target.email)).toHaveLength(0);
  });

  it('[TC-ADM-ORG-031] QA-BL-057 (concurrency): an organization suspended while a transfer is in flight is not transferred, and the account the transfer created is removed', async () => {
    const admin = await createSuperAdmin('p2c-transfer-race');
    const { organization, owner } = await createOrganization();
    const newEmail = testEmail('p2c-race-target');
    // Deterministic interleaving: the suspension lands after changeOwner has read the (still active) organization.
    const lookup = userIdentityService.findUserByEmail.bind(userIdentityService);
    jest.spyOn(userIdentityService, 'findUserByEmail').mockImplementation(async (email: string) => {
      await Organization.updateOne({ _id: organization._id }, { $set: { status: OrganizationStatus.SUSPENDED } });
      return lookup(email);
    });
    await expect(
      organizationProvisioningService.changeOwner(organization._id.toString(), admin.user._id.toString(), { newOwnerEmail: newEmail })
    ).rejects.toMatchObject({ statusCode: 409 });
    expect((await Organization.findById(organization._id))!.ownerUserId.toString()).toBe(owner._id.toString());
    expect(await User.countDocuments({ email: newEmail })).toBe(0);
    expect(await OrganizationMember.findOne({ organizationId: organization._id, userId: owner._id }).lean()).toMatchObject({ role: OrganizationMemberRole.OWNER });
  });
});

describe('Organization provisioning failures (QA-BL-080)', () => {
  const provision = (token: string, body: Record<string, unknown>) => api().post(ORGS).set(authHeader(token)).send(body);

  it('[TC-ADM-ORG-032] QA-BL-080: a request rejected by the organization service after the owner account was created leaves no account behind, and the same key then succeeds once', async () => {
    const { token } = await createSuperAdmin('p2c-prov');
    const ownerEmail = testEmail('p2c-prov-owner');
    const key = `p2c-prov-${new Types.ObjectId()}`;
    const created = jest.spyOn(userIdentityService, 'createUserAwaitingActivation');
    // A rejection raised by OrganizationService itself, i.e. after the owner account has been created.
    jest.spyOn(organizationService, 'createOrganization').mockRejectedValueOnce(new ApiError(400, 'QA organization rejected'));
    const bad = await provision(token, { name: 'QA P2C Rejected', type: 'company', ownerEmail, idempotencyKey: key });
    expect(bad.status).toBe(400);
    expect(created).toHaveBeenCalledTimes(1); // the account WAS created, then removed by the compensation
    expect(await User.countDocuments({ email: ownerEmail })).toBe(0);

    const good = await provision(token, { name: 'QA P2C Rejected', type: 'company', ownerEmail, idempotencyKey: key });
    expect(good.status).toBe(201);
    const replay = await provision(token, { name: 'QA P2C Rejected', type: 'company', ownerEmail, idempotencyKey: key });
    expect(replay.status).toBe(201);
    expect(replay.body.data.organization.id).toBe(good.body.data.organization.id);
    expect(await Organization.countDocuments({ name: 'QA P2C Rejected' })).toBe(1);
    expect(await User.countDocuments({ email: ownerEmail })).toBe(1);
  });

  it('[TC-ADM-ORG-035] QA-BL-080: a profile that does not match the organization type is a 400 (not a 500) and creates no account', async () => {
    const { token } = await createSuperAdmin('p2c-prov-mismatch');
    const ownerEmail = testEmail('p2c-prov-mismatch-owner');
    const res = await provision(token, { name: 'QA P2C Mismatch', type: 'company', ownerEmail, instituteProfile: { affiliation: 'QA University' }, idempotencyKey: `p2c-mm-${new Types.ObjectId()}` });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/instituteProfile/);
    expect(await User.countDocuments({ email: ownerEmail })).toBe(0);
  });

  it('[TC-ADM-ORG-033] QA-BL-080 (concurrency): two simultaneous retries of a failed key create exactly one organization and one owner', async () => {
    const { token } = await createSuperAdmin('p2c-prov-race');
    const ownerEmail = testEmail('p2c-prov-race-owner');
    const key = `p2c-prov-race-${new Types.ObjectId()}`;
    expect((await provision(token, { name: 'QA P2C Race', type: 'company', ownerEmail, companyProfile: { companySize: 'gigantic' }, idempotencyKey: key })).status).toBe(400);

    const results = await Promise.all([1, 2].map(() => provision(token, { name: 'QA P2C Race', type: 'company', ownerEmail, idempotencyKey: key })));
    expect(results.map((r) => r.status).sort()).toEqual(expect.arrayContaining([201]));
    expect(results.every((r) => r.status === 201 || r.status === 409)).toBe(true);
    expect(await Organization.countDocuments({ name: 'QA P2C Race' })).toBe(1);
    expect(await User.countDocuments({ email: ownerEmail })).toBe(1);
  });

  it('[TC-ADM-ORG-034] QA-BL-080: a key whose failed attempt had already created the organization is never re-claimed into a second organization', async () => {
    const { token } = await createSuperAdmin('p2c-prov-partial');
    const ownerEmail = testEmail('p2c-prov-partial-owner');
    const key = `p2c-prov-partial-${new Types.ObjectId()}`;
    jest.spyOn(organizationInvitationService, 'createOwnerInvitation').mockRejectedValueOnce(new Error('QA invitation store down'));
    const failed = await provision(token, { name: 'QA P2C Partial', type: 'company', ownerEmail, idempotencyKey: key });
    expect(failed.status).toBe(500);
    expect(JSON.stringify(failed.body)).not.toContain('QA invitation store down');

    const retry = await provision(token, { name: 'QA P2C Partial', type: 'company', ownerEmail, idempotencyKey: key });
    expect(retry.status).toBe(409);
    expect(await Organization.countDocuments({ name: 'QA P2C Partial' })).toBe(1);
    expect(await User.countDocuments({ email: ownerEmail })).toBe(1);
  });
});

describe('Operational job leases (QA-BL-070, QA-BL-113)', () => {
  const storageJob = (overrides: Record<string, unknown> = {}) =>
    OperationalJob.create({
      jobType: OperationalJobType.STORAGE_DELETE_RETRY,
      payload: { objectKey: `qa-phase2c/${new Types.ObjectId()}.txt` },
      status: 'active',
      nextAttemptAt: HOURS_AGO(3),
      ...overrides,
    });

  it('[TC-OPS-JOB-030] QA-BL-070: an active job whose worker still holds a live lease is never reclaimed (no double execution)', async () => {
    const job = await storageJob({ claimToken: 'live-worker', leaseExpiresAt: new Date(Date.now() + 10 * 60_000) });
    await operationalJobService.runOnce();
    expect(await OperationalJob.findById(job._id).lean()).toMatchObject({ status: 'active', claimToken: 'live-worker', attemptCount: 0 });
  });

  it('[TC-OPS-JOB-031] QA-BL-070: a stale job whose interrupted attempt was its last is dead-lettered with LEASE_EXPIRED instead of running again', async () => {
    const job = await storageJob({ attemptCount: 4, maxAttempts: 5, claimToken: 'dead-worker', leaseExpiresAt: HOURS_AGO(1) });
    await operationalJobService.runOnce();
    const after = await OperationalJob.findById(job._id).lean();
    expect(after).toMatchObject({ status: 'dead_letter', attemptCount: 5, failureCode: 'LEASE_EXPIRED' });
    expect(after!.claimToken).toBeUndefined();
  });

  it('[TC-OPS-JOB-032] QA-BL-070: two simultaneous ticks reclaim a stale job exactly once', async () => {
    const job = await storageJob({ claimToken: 'dead-worker', leaseExpiresAt: HOURS_AGO(1) });
    const claims = await Promise.all([1, 2].map(() => (operationalJobService as any).claimNext()));
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await OperationalJob.findById(job._id).lean()).toMatchObject({ status: 'active', attemptCount: 1 });
  });

  it('[TC-OPS-JOB-033] QA-BL-070: a worker that lost its claim cannot overwrite the new owner\'s state', async () => {
    const job = await storageJob({ claimToken: 'dead-worker', leaseExpiresAt: HOURS_AGO(1) });
    const claimed = await (operationalJobService as any).claimNext();
    await OperationalJob.updateOne({ _id: job._id }, { $set: { claimToken: 'other-worker', leaseExpiresAt: new Date(Date.now() + 600_000) } });
    await (operationalJobService as any).process(claimed);
    expect(await OperationalJob.findById(job._id).lean()).toMatchObject({ status: 'active', claimToken: 'other-worker' });
  });

  it('[TC-OPS-JOB-034] QA-BL-070: an admin may retry a stale active job (it becomes pending) but not one a live worker holds', async () => {
    const { token } = await createSuperAdmin('p2c-ops');
    const live = await storageJob({ claimToken: 'live', leaseExpiresAt: new Date(Date.now() + 600_000) });
    const stale = await storageJob({ claimToken: 'dead', leaseExpiresAt: HOURS_AGO(1) });
    expect((await api().post(`${ADMIN_BASE}/operational-jobs/${live._id}/retry`).set(authHeader(token))).status).toBe(400);
    const res = await api().post(`${ADMIN_BASE}/operational-jobs/${stale._id}/retry`).set(authHeader(token));
    expect(res.status).toBe(200);
    const after = await OperationalJob.findById(stale._id).lean();
    expect(after).toMatchObject({ status: 'pending', manualRetryCount: 1 });
    expect(after!.claimToken).toBeUndefined();
  });

  it('[TC-OPS-JOB-035] QA-BL-113: attemptCount equals the attempts made for a permanent failure and for a transient failure that is still being retried', async () => {
    const permanent = await operationalJobService.enqueue({ jobType: OperationalJobType.STORAGE_DELETE_RETRY, payload: {}, maxAttempts: 3 });
    await operationalJobService.runOnce();
    expect(await OperationalJob.findById(permanent._id).lean()).toMatchObject({ status: 'dead_letter', attemptCount: 1 });

    const flaky = await operationalJobService.enqueue({ jobType: OperationalJobType.STORAGE_DELETE_RETRY, payload: { objectKey: '../../outside-root-p2c.txt' }, maxAttempts: 3 });
    await operationalJobService.runOnce();
    expect(await OperationalJob.findById(flaky._id).lean()).toMatchObject({ status: 'pending', attemptCount: 1 });
  });
});

describe('Email delivery leases (QA-BL-070)', () => {
  const stuck = (overrides: Record<string, unknown> = {}) =>
    EmailDelivery.create({
      recipient: testEmail('p2c-stuck'),
      recipientHash: 'qa-hash',
      templateCode: EmailTemplateCode.PASSWORD_RESET,
      status: 'sending',
      provider: 'dev-console',
      subjectSnapshot: 'QA P2C stuck',
      attemptCount: 1,
      maxAttempts: 5,
      idempotencyKey: `qa-p2c-stuck-${new Types.ObjectId()}`,
      pendingContent: { html: '<p>QA</p>', text: 'QA' },
      ...overrides,
    });

  it('[TC-OPS-EML-030] QA-BL-070: a delivery whose sender still holds a live lease is not sent again by the worker', async () => {
    const d = await stuck({ claimToken: 'live-sender', leaseExpiresAt: new Date(Date.now() + 5 * 60_000) });
    await emailRetryService.runOnce();
    expect(await EmailDelivery.findById(d._id).lean()).toMatchObject({ status: 'sending', attemptCount: 1 });
    expect(mail.messages).toHaveLength(0);
  });

  it('[TC-OPS-EML-031] QA-BL-070: a stale delivery with no attempts left is failed with its content discarded and is never sent', async () => {
    const d = await stuck({ attemptCount: 5, claimToken: 'dead-sender', leaseExpiresAt: HOURS_AGO(1) });
    await emailRetryService.runOnce();
    const after = await EmailDelivery.findById(d._id).select('+pendingContent').lean();
    expect(after).toMatchObject({ status: 'failed', failureCode: 'LEASE_EXPIRED' });
    expect(after!.pendingContent).toBeUndefined();
    expect(mail.messages).toHaveLength(0);
  });

  it('[TC-OPS-EML-032] QA-BL-070: an inline send completes and releases its claim; overlapping worker ticks never send it a second time', async () => {
    const to = testEmail('p2c-inline');
    const delivery = await transactionalEmailService.sendTransactionalEmail({
      to,
      templateCode: EmailTemplateCode.PASSWORD_RESET,
      subject: 'QA P2C inline',
      html: '<p>inline</p>',
      text: 'inline',
      idempotencyKey: `qa-p2c-inline-${new Types.ObjectId()}`,
    });
    await Promise.all([emailRetryService.runOnce(), emailRetryService.runOnce()]);
    const after = await EmailDelivery.findById(delivery._id).lean();
    expect(after).toMatchObject({ status: 'sent', attemptCount: 1 });
    expect(after!.claimToken).toBeUndefined();
    expect(mail.to(to)).toHaveLength(1);
  });
});

describe('Deleted-account suppression (QA-BL-058)', () => {
  async function registerAndDelete(email: string): Promise<void> {
    const reg = await api().post('/api/v1/auth/register').send(registerBody(email));
    expect(reg.status).toBe(201);
    const del = await api().post('/api/v1/privacy/delete-account').set(authHeader(reg.body.data.token)).send({ confirmation: 'DELETE', currentPassword: TEST_PASSWORD });
    expect(del.status).toBe(202);
    await operationalJobService.runOnce();
  }
  const sendTo = (to: string) =>
    transactionalEmailService.sendTransactionalEmail({
      to,
      templateCode: EmailTemplateCode.PASSWORD_RESET,
      subject: 'QA P2C suppression',
      html: '<p>s</p>',
      text: 's',
      idempotencyKey: `qa-p2c-supp-${new Types.ObjectId()}`,
    });

  it('[TC-PRIV-030] QA-BL-058: after deletion (no new account) the address stays suppressed; the suppression is tagged as a deletion suppression', async () => {
    const email = testEmail('p2c-deleted-only');
    await registerAndDelete(email);
    mail.clear();
    expect((await sendTo(email)).status).toBe('suppressed');
    expect(mail.to(email)).toHaveLength(0);
    expect(await EmailSuppression.findOne({ normalizedEmail: email }).lean()).toMatchObject({ reason: EmailSuppressionReason.MANUAL, source: 'account_deletion' });
  });

  it('[TC-PRIV-031] QA-BL-058: a re-registered account receives mail, and once that account is deleted too the address is suppressed again', async () => {
    const email = testEmail('p2c-twice');
    await registerAndDelete(email);
    mail.clear();
    await registerAndDelete(email);
    expect(mail.to(email).length).toBeGreaterThanOrEqual(1); // the second account's verification email
    mail.clear();
    expect((await sendTo(email)).status).toBe('suppressed');
    expect(mail.to(email)).toHaveLength(0);
  });

  it('[TC-PRIV-032] QA-BL-058: bounce/complaint suppressions still apply to a re-registered address, including a bounce recorded after the deletion suppression', async () => {
    const bounced = testEmail('p2c-bounced');
    await EmailSuppression.create({ normalizedEmail: bounced, reason: EmailSuppressionReason.HARD_BOUNCE, provider: 'resend' });
    expect((await api().post('/api/v1/auth/register').send(registerBody(bounced))).status).toBe(201);
    expect(mail.to(bounced)).toHaveLength(0);

    const email = testEmail('p2c-bounce-after');
    await registerAndDelete(email);
    expect((await api().post('/api/v1/auth/register').send(registerBody(email))).status).toBe(201);
    await (emailWebhookService as any).suppress(email, EmailSuppressionReason.HARD_BOUNCE, 'resend');
    expect(await EmailSuppression.findOne({ normalizedEmail: email }).lean()).toMatchObject({ reason: EmailSuppressionReason.HARD_BOUNCE });
    mail.clear();
    expect((await sendTo(email)).status).toBe('suppressed');
    expect(mail.to(email)).toHaveLength(0);
  });
});
