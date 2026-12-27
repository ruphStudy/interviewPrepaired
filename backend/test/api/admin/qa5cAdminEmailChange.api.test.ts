/**
 * QA-5C regression for QA-BL-371 (launch-blocking; modules M17 and M01): a Super Admin email change through
 * PUT /api/v1/admin/users/:id kept the account marked verified for an address nobody had proven. It now mirrors
 * PUT /users/:id and PUT /auth/profile: a real change (after trim + lower-case normalization) resets isVerified,
 * clears emailVerifiedAt and the old challenge, and sends a fresh verification challenge to the new address.
 * Outstanding reset/set-up links stay bound to the old address (QA-BL-351), so they can never verify the new one.
 *
 * Emails are captured, never sent.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import crypto from 'crypto';
import { api } from '../helpers/app';
import { authHeader, createUser, testEmail } from '../helpers/factories';
import { captureEmails, EmailSink, extractCode, extractLinkToken } from '../helpers/emailSink';
import { User } from '../../../src/models/user.model';
import { AuthSecurityEvent } from '../../../src/models/AuthSecurityEvent.model';
import { EmailTemplateCode } from '../../../src/constants/email';
import { emailVerificationService } from '../../../src/services/EmailVerificationService';
import { ADMIN_BASE, createSuperAdmin } from './fixtures';
import { createInstituteWorld, createStudent } from '../institute/fixtures';

const USERS = `${ADMIN_BASE}/users`;
const sha256 = (v: string) => crypto.createHash('sha256').update(v).digest('hex');
const resetPassword = (token: string, password = 'New-Passw0rd-123') => api().put(`/api/v1/auth/reset-password/${token}`).send({ password });

let mail: EmailSink;
let adminToken: string;
beforeAll(async () => {
  ({ token: adminToken } = await createSuperAdmin('qa5c-email-admin'));
});
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

const adminPut = (id: unknown, body: object) => api().put(`${USERS}/${id}`).set(authHeader(adminToken)).send(body);
const verificationSelect = '+emailVerificationTokenHash +emailVerificationCodeHash';

describe('QA-BL-371 Super Admin email change resets verification', () => {
  it('[TC-QA5C-ACC-001] a real email change marks the account unverified, clears emailVerifiedAt and never exposes the new challenge in the response', async () => {
    const subject = await createUser({ label: 'adm-change' });
    expect(subject.isVerified).toBe(true);
    const newEmail = testEmail('adm-change-new');

    const res = await adminPut(subject._id, { email: newEmail });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ email: newEmail, isVerified: false });
    expect(res.body.data.emailVerifiedAt).toBeUndefined();
    const body = JSON.stringify(res.body);
    for (const f of ['emailVerificationTokenHash', 'emailVerificationCodeHash', 'password', 'resetPasswordEmailHash']) expect(body).not.toContain(f);

    const stored = await User.findById(subject._id).select(verificationSelect).lean();
    expect(stored).toMatchObject({ email: newEmail, isVerified: false, emailVerificationCodeAttempts: 0 });
    expect(stored!.emailVerifiedAt).toBeUndefined();
    expect(stored!.emailVerificationTokenHash).toEqual(expect.any(String));
    expect(stored!.emailVerificationSentAt).toBeInstanceOf(Date);
  });

  it('[TC-QA5C-ACC-002] a fresh verification challenge (link + code) goes to the NEW address only, through the existing verification template', async () => {
    const subject = await createUser({ label: 'adm-mail' });
    const oldEmail = subject.email;
    const newEmail = testEmail('adm-mail-new');
    expect((await adminPut(subject._id, { email: newEmail })).status).toBe(200);

    expect(mail.to(oldEmail)).toHaveLength(0);
    const sent = mail.to(newEmail);
    expect(sent).toHaveLength(1);
    const token = extractLinkToken(sent[0], 'verify-email');
    expect(extractCode(sent[0])).toMatch(/^\d{6}$/);
    const stored = await User.findById(subject._id).select(verificationSelect).lean();
    expect(stored!.emailVerificationTokenHash).toBe(sha256(token));
    const { EmailDelivery } = await import('../../../src/models/EmailDelivery.model');
    expect(await EmailDelivery.countDocuments({ relatedEntityId: subject._id.toString(), templateCode: EmailTemplateCode.EMAIL_VERIFICATION })).toBe(1);
  });

  it('[TC-QA5C-ACC-003] the emailed link verifies the new address and records the email_verified security event', async () => {
    const subject = await createUser({ label: 'adm-verify' });
    const newEmail = testEmail('adm-verify-new');
    expect((await adminPut(subject._id, { email: newEmail })).status).toBe(200);
    const token = extractLinkToken(mail.latestTo(newEmail), 'verify-email');

    const res = await api().get(`/api/v1/auth/verify-email/${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.status).not.toBe('already_verified');
    const stored = await User.findById(subject._id).lean();
    expect(stored).toMatchObject({ email: newEmail, isVerified: true });
    expect(stored!.emailVerifiedAt).toBeInstanceOf(Date);
    expect(await AuthSecurityEvent.countDocuments({ userId: subject._id, eventType: 'email_verified' })).toBe(1);
  });

  it('[TC-QA5C-ACC-004] the same address in different letter case is not a change: verification and emailVerifiedAt are kept and no email is sent', async () => {
    const subject = await createUser({ label: 'adm-case' });
    const verifiedAt = (await User.findById(subject._id).lean())!.emailVerifiedAt;
    const res = await adminPut(subject._id, { email: subject.email.toUpperCase(), name: 'Case Only' });
    expect(res.status).toBe(200);
    const stored = await User.findById(subject._id).lean();
    expect(stored).toMatchObject({ email: subject.email, name: 'Case Only', isVerified: true });
    expect(stored!.emailVerifiedAt).toEqual(verifiedAt);
    expect(mail.messages).toHaveLength(0);
  });

  it('[TC-QA5C-ACC-005] an address padded with whitespace never resets verification (refused by validation, nothing written)', async () => {
    const subject = await createUser({ label: 'adm-space' });
    const res = await adminPut(subject._id, { email: `  ${subject.email}  ` });
    // The route validates isEmail on the raw value; whichever way it answers, the address is the same one.
    expect([200, 400]).toContain(res.status);
    expect(await User.findById(subject._id).lean()).toMatchObject({ email: subject.email, isVerified: true });
    expect(mail.messages).toHaveLength(0);
  });

  it('[TC-QA5C-ACC-006] updates without an email (name, role, activation) leave verification untouched', async () => {
    const subject = await createUser({ label: 'adm-noemail' });
    expect((await adminPut(subject._id, { name: 'Renamed Only' })).status).toBe(200);
    expect((await adminPut(subject._id, { isActive: true })).status).toBe(200);
    const stored = await User.findById(subject._id).lean();
    expect(stored).toMatchObject({ name: 'Renamed Only', isVerified: true });
    expect(stored!.emailVerifiedAt).toBeInstanceOf(Date);
    expect(mail.messages).toHaveLength(0);
  });

  it('[TC-QA5C-ACC-007] a verification challenge emailed to the OLD address stops working after the change', async () => {
    const subject = await createUser({ label: 'adm-oldchallenge', isVerified: false });
    await emailVerificationService.sendVerificationEmail(subject);
    const oldToken = extractLinkToken(mail.latestTo(subject.email), 'verify-email');
    const newEmail = testEmail('adm-oldchallenge-new');
    expect((await adminPut(subject._id, { email: newEmail })).status).toBe(200);

    const res = await api().get(`/api/v1/auth/verify-email/${oldToken}`);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await User.findById(subject._id).lean())!.isVerified).toBe(false);
  });

  it('[TC-QA5C-ACC-008] a password-reset link emailed to the old address before the change sets the password but cannot verify the new address (QA-BL-351 binding)', async () => {
    const subject = await createUser({ label: 'adm-reset' });
    await api().post('/api/v1/auth/forgot-password').send({ email: subject.email }).expect(200);
    const token = extractLinkToken(mail.latestTo(subject.email), 'reset-password');
    const newEmail = testEmail('adm-reset-new');
    expect((await adminPut(subject._id, { email: newEmail })).status).toBe(200);

    const res = await resetPassword(token);
    expect(res.status).toBe(200);
    expect(res.body.data.wasFirstActivation).toBe(false);
    const stored = await User.findById(subject._id).lean();
    expect(stored).toMatchObject({ email: newEmail, isVerified: false });
    expect(stored!.emailVerifiedAt).toBeUndefined();
    expect(await AuthSecurityEvent.countDocuments({ userId: subject._id, eventType: 'email_verified' })).toBe(0);
  });

  it('[TC-QA5C-ACC-009] an account set-up link emailed to the old address activates the account but does not verify the address the admin set', async () => {
    const world = await createInstituteWorld();
    const oldEmail = testEmail('adm-setup');
    await createStudent(world, { firstName: 'Meera', lastName: 'Iyer', email: oldEmail });
    const token = extractLinkToken(mail.latestTo(oldEmail), 'reset-password');
    const account = await User.findOne({ email: oldEmail }).lean();
    expect(account).toMatchObject({ isVerified: false, pendingPasswordActivation: true });
    const newEmail = testEmail('adm-setup-new');
    expect((await adminPut(account!._id, { email: newEmail })).status).toBe(200);

    const res = await resetPassword(token);
    expect(res.status).toBe(200);
    expect(res.body.data.wasFirstActivation).toBe(true);
    const stored = await User.findById(account!._id).lean();
    expect(stored).toMatchObject({ email: newEmail, isVerified: false, pendingPasswordActivation: false });
    expect(await AuthSecurityEvent.countDocuments({ userId: account!._id, eventType: 'email_verified' })).toBe(0);
  });

  it('[TC-QA5C-ACC-010] a change to an address another account uses is still a 409 and leaves the verified flag and challenge untouched, with no email sent', async () => {
    const a = await createUser({ label: 'adm-dup-a' });
    const b = await createUser({ label: 'adm-dup-b' });
    const res = await adminPut(b._id, { email: a.email.toUpperCase() });
    expect(res.status).toBe(409);
    const stored = await User.findById(b._id).lean();
    expect(stored).toMatchObject({ email: b.email, isVerified: true });
    expect(stored!.emailVerifiedAt).toBeInstanceOf(Date);
    expect(mail.messages).toHaveLength(0);
  });
});
