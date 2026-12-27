/**
 * QA-5B account security closure (workstream W1) over real HTTP:
 *  - QA-BL-300: an account deactivation revokes every session/token issued before it; reactivation restores none.
 *  - QA-BL-301: the only owner of a non-archived organization cannot delete their own account; the deletion job
 *    re-checks ownership so a concurrent ownership change stops the cleanup with a recorded (dead-lettered) failure.
 *  - QA-BL-351: completing the emailed account set-up link verifies the address it was sent to — and only that one.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { addMember, authHeader, createOrganization, createUser, createUserWithToken, testEmail, tokenFor, TEST_PASSWORD } from '../helpers/factories';
import { captureEmails, EmailSink, extractLinkToken } from '../helpers/emailSink';
import { User } from '../../../src/models/user.model';
import Organization from '../../../src/models/Organization.model';
import { AuthSession } from '../../../src/models/AuthSession.model';
import { AuthSecurityEvent } from '../../../src/models/AuthSecurityEvent.model';
import { Interview } from '../../../src/models/interview.model';
import { OperationalJob } from '../../../src/models/OperationalJob.model';
import { PrivacyActionAudit } from '../../../src/models/PrivacyActionAudit.model';
import { operationalJobService } from '../../../src/services/OperationalJobService';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { env } from '../../../src/config/environment';
import { createInstituteWorld, createStudent, InstituteWorld } from '../institute/fixtures';
import { OperationalJobType } from '../../../src/constants/operationalJob';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

const me = (token: string) => api().get('/api/v1/auth/me').set(authHeader(token));
const login = (email: string, password = TEST_PASSWORD) => api().post('/api/v1/auth/login').send({ email, password });
const sessionIdOf = (token: string) => (jwt.decode(token) as { sessionId: string }).sessionId;

describe('QA-BL-300: account deactivation revokes sessions', () => {
  let admin: { token: string };
  beforeAll(async () => {
    const created = await createUserWithToken({ label: 'w1-admin', role: 'admin' });
    admin = { token: created.token };
  });

  it('[TC-QA5B-AUTH-001] admin deactivation revokes every session; after reactivation the old tokens stay refused and a fresh login works', async () => {
    const user = await createUser({ label: 'deact' });
    const tokenA = await tokenFor(user);
    const tokenB = await tokenFor(user);
    expect((await me(tokenA)).status).toBe(200);

    const off = await api().put(`/api/v1/admin/users/${user._id}`).set(authHeader(admin.token)).send({ isActive: false });
    expect(off.status).toBe(200);
    const sessions = await AuthSession.find({ userId: user._id }).lean();
    expect(sessions).toHaveLength(2);
    for (const s of sessions) expect(s).toMatchObject({ status: 'revoked', revokedReason: 'account_deactivated' });
    expect((await User.findById(user._id).select('+tokensInvalidBefore'))!.tokensInvalidBefore).toBeInstanceOf(Date);
    expect((await me(tokenA)).body.code).toBe('ACCOUNT_INACTIVE');
    expect((await login(user.email)).body.code).toBe('ACCOUNT_INACTIVE');
    const event = await AuthSecurityEvent.findOne({ userId: user._id, eventType: 'session_revoked' }).lean();
    expect(event?.metadata).toMatchObject({ reason: 'account_deactivated', revokedSessions: 2 });

    const on = await api().put(`/api/v1/admin/users/${user._id}`).set(authHeader(admin.token)).send({ isActive: true });
    expect(on.status).toBe(200);
    for (const token of [tokenA, tokenB]) {
      const res = await me(token);
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('AUTH_SESSION_REVOKED');
    }
    expect(await AuthSession.countDocuments({ userId: user._id, status: 'active' })).toBe(0);

    const fresh = await login(user.email);
    expect(fresh.status).toBe(200);
    expect((await me(fresh.body.data.token)).status).toBe(200);
  });

  it('[TC-QA5B-AUTH-002] a legacy token without a session id issued before the deactivation stays refused after reactivation', async () => {
    const user = await createUser({ label: 'deact-legacy' });
    const legacy = jwt.sign({ id: user._id.toString(), role: 'user', iat: Math.floor(Date.now() / 1000) - 60 }, env.jwtSecret as string, { expiresIn: '1h' });
    expect((await me(legacy)).status).toBe(200);
    await api().put(`/api/v1/admin/users/${user._id}`).set(authHeader(admin.token)).send({ isActive: false }).expect(200);
    await api().put(`/api/v1/admin/users/${user._id}`).set(authHeader(admin.token)).send({ isActive: true }).expect(200);
    const res = await me(legacy);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('AUTH_SESSION_REVOKED');
  });

  it('[TC-QA5B-AUTH-003] the legacy admin path PUT /users/:id also revokes sessions on deactivation; a non-deactivating update revokes nothing', async () => {
    const user = await createUser({ label: 'deact-users' });
    const token = await tokenFor(user);
    await api().put(`/api/v1/admin/users/${user._id}`).set(authHeader(admin.token)).send({ name: 'Renamed Person' }).expect(200);
    expect((await me(token)).status).toBe(200);
    expect(await AuthSession.countDocuments({ userId: user._id, status: 'active' })).toBe(1);

    await api().put(`/api/v1/users/${user._id}`).set(authHeader(admin.token)).send({ isActive: false }).expect(200);
    expect(await AuthSession.findOne({ sessionId: sessionIdOf(token) }).lean()).toMatchObject({ status: 'revoked', revokedReason: 'account_deactivated' });
    await api().put(`/api/v1/users/${user._id}`).set(authHeader(admin.token)).send({ isActive: true }).expect(200);
    expect((await me(token)).body.code).toBe('AUTH_SESSION_REVOKED');
  });
});

describe('QA-BL-301: sole organization owner cannot delete their account', () => {
  const deleteAccount = (token: string) =>
    api().post('/api/v1/privacy/delete-account').set(authHeader(token)).send({ confirmation: 'DELETE', currentPassword: TEST_PASSWORD });

  async function addInterview(userId: Types.ObjectId) {
    await Interview.collection.insertOne({
      userId,
      topic: 'System design',
      difficulty: 'intermediate',
      experienceYears: 3,
      status: 'completed',
      totalQuestions: 1,
      currentQuestionNumber: 1,
      questions: [{ questionText: 'Q', answerText: 'A' }],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  }

  async function runDeletionJobFor(userId: Types.ObjectId) {
    await operationalJobService.runOnce();
    return OperationalJob.findOne({ jobType: OperationalJobType.ACCOUNT_DELETION, 'payload.userId': userId.toString() }).lean();
  }

  it('[TC-QA5B-AUTH-010] the sole owner of an active company is refused with 409 SOLE_OWNER_ORGANIZATIONS naming the organization; nothing changes', async () => {
    const { owner, organization } = await createOrganization({ type: OrganizationType.COMPANY, name: 'Desai Talent Partners' });
    const token = await tokenFor(owner);
    const res = await deleteAccount(token);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SOLE_OWNER_ORGANIZATIONS');
    expect(res.body.message).toContain('Desai Talent Partners');
    expect(res.body.errors.organizations).toEqual([
      { id: organization._id.toString(), name: 'Desai Talent Partners', type: 'company', status: 'active' },
    ]);
    const after = await User.findById(owner._id).select('+deletionClaimedAt').lean();
    expect(after).toMatchObject({ isDeleted: false, isActive: true, email: owner.email });
    expect(after!.deletionClaimedAt).toBeUndefined();
    expect((await me(token)).status).toBe(200);
    expect(await PrivacyActionAudit.countDocuments({ subjectUserId: owner._id })).toBe(0);
    expect(await OperationalJob.countDocuments({ 'payload.userId': owner._id.toString() })).toBe(0);
  });

  it('[TC-QA5B-AUTH-011] the sole owner of an institute is refused; a suspended organization blocks too', async () => {
    const owner = await createUser({ label: 'inst-owner' });
    await createOrganization({ type: OrganizationType.INSTITUTE, owner, name: 'Pune Skills Institute' });
    await createOrganization({ type: OrganizationType.COMPANY, owner, name: 'Paused Co', status: OrganizationStatus.SUSPENDED });
    const res = await deleteAccount(await tokenFor(owner));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SOLE_OWNER_ORGANIZATIONS');
    expect(res.body.errors.organizations.map((o: { name: string; type: string }) => `${o.type}:${o.name}`).sort()).toEqual(['company:Paused Co', 'institute:Pune Skills Institute']);
    expect((await User.findById(owner._id).lean())!.isDeleted).toBe(false);
  });

  it('[TC-QA5B-AUTH-012] an archived (closed) organization does not block; an organization admin who is not the owner can delete', async () => {
    const owner = await createUser({ label: 'arch-owner' });
    await createOrganization({ owner, status: OrganizationStatus.ARCHIVED });
    expect((await deleteAccount(await tokenFor(owner))).status).toBe(202);
    expect((await User.findById(owner._id).lean())!.isDeleted).toBe(true);

    const { organization } = await createOrganization();
    const admin = await createUser({ label: 'org-admin' });
    await addMember(organization, admin, OrganizationMemberRole.ADMIN);
    expect((await deleteAccount(await tokenFor(admin))).status).toBe(202);
  });

  it('[TC-QA5B-AUTH-013] after a Super Admin transfers ownership the former owner can delete; the job completes and the organization keeps its new owner', async () => {
    const superAdmin = await createUserWithToken({ label: 'transfer-admin', role: 'admin' });
    const { owner, organization } = await createOrganization({ name: 'Handover Labs' });
    const token = await tokenFor(owner);
    expect((await deleteAccount(token)).status).toBe(409);

    const successor = await createUser({ label: 'successor' });
    const transfer = await api()
      .post(`/api/v1/admin/organizations/${organization._id}/change-owner`)
      .set(authHeader(superAdmin.token))
      .send({ email: successor.email });
    expect(transfer.status).toBe(200);
    await addInterview(owner._id as Types.ObjectId);

    expect((await deleteAccount(token)).status).toBe(202);
    const job = await runDeletionJobFor(owner._id as Types.ObjectId);
    expect(job).toMatchObject({ status: 'completed', payload: { source: 'self_service' } });
    expect(await Interview.countDocuments({ userId: owner._id })).toBe(0);
    expect(String((await Organization.findById(organization._id).lean())!.ownerUserId)).toBe(successor._id.toString());
  });

  it('[TC-QA5B-AUTH-014] race: an organization transferred to the account between the request and the job stops the cleanup — job dead-lettered with SOLE_OWNER_ORGANIZATIONS, data kept, audit not completed; retry after re-transfer completes', async () => {
    const user = await createUser({ label: 'race-user' });
    await addInterview(user._id as Types.ObjectId);
    expect((await deleteAccount(await tokenFor(user))).status).toBe(202);

    // The ownership change lands after the request-time check (e.g. a Super Admin transfer resolved before the
    // account was anonymised): the account is now the only owner of an active organization.
    const { organization } = await createOrganization({ name: 'Late Transfer Ltd' });
    await Organization.updateOne({ _id: organization._id }, { $set: { ownerUserId: user._id } });

    const job = await runDeletionJobFor(user._id as Types.ObjectId);
    expect(job).toMatchObject({ status: 'dead_letter', failureCode: 'SOLE_OWNER_ORGANIZATIONS' });
    expect(job!.failureMessage).toContain('Late Transfer Ltd');
    expect(await Interview.countDocuments({ userId: user._id })).toBe(1);
    expect(await PrivacyActionAudit.findOne({ subjectUserId: user._id, action: 'deletion_requested' }).lean()).toMatchObject({ status: 'processing' });

    // Operations hand the organization to someone else, then retry the job: the cleanup now completes.
    const successor = await createUser({ label: 'race-successor' });
    await Organization.updateOne({ _id: organization._id }, { $set: { ownerUserId: successor._id } });
    await operationalJobService.manualRetry(job!._id.toString(), successor._id.toString());
    const retried = await runDeletionJobFor(user._id as Types.ObjectId);
    expect(retried!.status).toBe('completed');
    expect(await Interview.countDocuments({ userId: user._id })).toBe(0);
    expect(await PrivacyActionAudit.findOne({ subjectUserId: user._id, action: 'deletion_requested' }).lean()).toMatchObject({ status: 'completed' });
  });

  it('[TC-QA5B-AUTH-015] race: concurrent deletion requests of a sole owner are all refused and no claim is left behind; Super Admin deletion is refused too (QA-BL-370)', async () => {
    const { owner } = await createOrganization({ name: 'Twin Submit Co' });
    const token = await tokenFor(owner);
    const results = await Promise.all([deleteAccount(token), deleteAccount(token), deleteAccount(token)]);
    for (const res of results) expect([409, 202]).toContain(res.status);
    expect(results.filter((r) => r.status === 202)).toHaveLength(0);
    expect((await User.findById(owner._id).select('+deletionClaimedAt').lean())!.deletionClaimedAt).toBeUndefined();

    // QA-BL-370 (QA-5C, approved): Super Admin deletion of the sole owner is refused the same way (was 202 before).
    const superAdmin = await createUserWithToken({ label: 'del-admin', role: 'admin' });
    const adminDelete = await api().delete(`/api/v1/admin/users/${owner._id}`).set(authHeader(superAdmin.token));
    expect(adminDelete.status).toBe(409);
    expect(adminDelete.body.code).toBe('SOLE_OWNER_ORGANIZATIONS');
    expect(await OperationalJob.countDocuments({ 'payload.userId': owner._id.toString() })).toBe(0);
  });
});

describe('QA-BL-351: activation through the emailed set-up link verifies the email', () => {
  let world: InstituteWorld;
  beforeAll(async () => {
    world = await createInstituteWorld();
  });

  async function addStudentAccount(label: string) {
    const email = testEmail(label);
    await createStudent(world, { firstName: 'Ananya', lastName: 'Kulkarni', email });
    const token = extractLinkToken(mail.latestTo(email), 'reset-password');
    return { email, token };
  }
  const activate = (token: string, password = 'New-Passw0rd-123') => api().put(`/api/v1/auth/reset-password/${token}`).send({ password });

  it('[TC-QA5B-AUTH-020] a student created by the institute is verified after completing the emailed set-up link (single use, event recorded)', async () => {
    const { email, token } = await addStudentAccount('setup-student');
    const before = await User.findOne({ email }).select('+resetPasswordEmailHash').lean();
    expect(before).toMatchObject({ isVerified: false, pendingPasswordActivation: true });
    expect(before!.resetPasswordEmailHash).toBe(crypto.createHash('sha256').update(email).digest('hex'));

    const res = await activate(token);
    expect(res.status).toBe(200);
    expect(res.body.data.wasFirstActivation).toBe(true);
    const after = await User.findOne({ email }).select('+resetPasswordToken +resetPasswordEmailHash').lean();
    expect(after).toMatchObject({ isVerified: true, pendingPasswordActivation: false });
    expect(after!.emailVerifiedAt).toBeInstanceOf(Date);
    expect(after!.resetPasswordToken).toBeUndefined();
    expect(after!.resetPasswordEmailHash).toBeUndefined();
    expect(await AuthSecurityEvent.countDocuments({ userId: after!._id, eventType: 'email_verified', 'metadata.method': 'account_setup_link' })).toBe(1);
    expect(JSON.stringify((await login(email, 'New-Passw0rd-123')).body)).not.toContain('resetPasswordEmailHash');

    // Reuse of the consumed link is refused.
    expect((await activate(token, 'Other-Passw0rd-123')).body.code).toBe('PASSWORD_RESET_INVALID');
  });

  it('[TC-QA5B-AUTH-021] an expired, unknown or foreign token is refused and verifies nobody', async () => {
    const { email, token } = await addStudentAccount('expired-student');
    await User.updateOne({ email }, { $set: { resetPasswordExpire: new Date(Date.now() - 1000) } });
    expect((await activate(token)).body.code).toBe('PASSWORD_RESET_INVALID');
    expect((await activate(crypto.randomBytes(32).toString('hex'))).body.code).toBe('PASSWORD_RESET_INVALID');
    expect((await User.findOne({ email }).lean())!.isVerified).toBe(false);
  });

  it('[TC-QA5B-AUTH-022] if the email changed after the link was sent, activation sets the password but does not verify the new address', async () => {
    const { email, token } = await addStudentAccount('moved-student');
    const newEmail = testEmail('moved-student-new');
    await User.updateOne({ email }, { $set: { email: newEmail } });
    const res = await activate(token);
    expect(res.status).toBe(200);
    const after = await User.findOne({ email: newEmail }).lean();
    expect(after).toMatchObject({ isVerified: false, pendingPasswordActivation: false });
    expect(after!.emailVerifiedAt).toBeUndefined();
    expect(await AuthSecurityEvent.countDocuments({ userId: after!._id, eventType: 'email_verified' })).toBe(0);
  });

  it('[TC-QA5B-AUTH-023] a link issued before the binding existed (no stored address hash) does not verify', async () => {
    const { email, token } = await addStudentAccount('legacy-student');
    await User.updateOne({ email }, { $unset: { resetPasswordEmailHash: 1 } });
    expect((await activate(token)).status).toBe(200);
    expect((await User.findOne({ email }).lean())!.isVerified).toBe(false);
  });

  it('[TC-QA5B-AUTH-024] an ordinary forgot-password reset of an activated, unverified account leaves the verification state unchanged', async () => {
    const user = await createUser({ label: 'plain-reset', isVerified: false });
    await api().post('/api/v1/auth/forgot-password').send({ email: user.email }).expect(200);
    const token = extractLinkToken(mail.latestTo(user.email), 'reset-password');
    const res = await activate(token);
    expect(res.status).toBe(200);
    expect(res.body.data.wasFirstActivation).toBe(false);
    expect((await User.findById(user._id).lean())!.isVerified).toBe(false);
  });
});
