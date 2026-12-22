/**
 * Authentication lifecycle over real HTTP (QA Phase 1).
 *
 * Registration, email verification, login, logout, password reset/change,
 * session expiry/revocation and stale-token handling, against the real app and
 * an isolated in-memory MongoDB. Emails are captured from the dev console
 * provider; nothing is delivered.
 *
 * Route limiters are replaced by a pass-through in THIS file only so the
 * functional cases are independent of request counts. The real limiters are
 * exercised, unchanged, in rateLimits.api.test.ts.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import jwt from 'jsonwebtoken';
import { api } from '../helpers/app';
import { createUser, createUserWithToken, authHeader, testEmail, TEST_PASSWORD, tokenFor } from '../helpers/factories';
import { captureEmails, extractCode, extractLinkToken, EmailSink } from '../helpers/emailSink';
import { User } from '../../../src/models/user.model';
import { AuthSession } from '../../../src/models/AuthSession.model';
import { env } from '../../../src/config/environment';
import { LOGIN_LOCKOUT_DURATION_MS, LOGIN_MAX_FAILED_ATTEMPTS, EMAIL_VERIFICATION_CODE_MAX_ATTEMPTS } from '../../../src/constants/authSecurity';

const NEW_PASSWORD = 'Qa-New-Passw0rd-2';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => {
  mail.restore();
  jest.useRealTimers();
});

const registerBody = (email: string, extra: Record<string, unknown> = {}) => ({
  name: 'QA Register',
  email,
  password: TEST_PASSWORD,
  acceptedTerms: true,
  acceptedPrivacyPolicy: true,
  ...extra,
});

const login = (email: string, password = TEST_PASSWORD) => api().post('/api/v1/auth/login').send({ email, password });
const me = (token: string) => api().get('/api/v1/auth/me').set(authHeader(token));

describe('Registration', () => {
  it('[TC-AUTH-REG-001] registers a new account, returns a working token and sends one verification email', async () => {
    const email = testEmail('reg');
    const res = await api().post('/api/v1/auth/register').send(registerBody(email));

    expect(res.status).toBe(201);
    expect(res.body.data.token).toEqual(expect.any(String));
    const body = JSON.stringify(res.body);
    for (const secret of ['password', 'emailVerificationTokenHash', 'emailVerificationCodeHash']) {
      expect(body).not.toContain(`"${secret}"`);
    }
    expect(res.body.data.user.isVerified).toBe(false);
    expect(res.body.data.user.role).toBe('user');

    expect(mail.to(email)).toHaveLength(1);
    expect(extractCode(mail.latestTo(email))).toMatch(/^\d{6}$/);
    expect((await me(res.body.data.token)).status).toBe(200);
  });

  it('[TC-AUTH-REG-002] rejects a duplicate email with 409 Conflict and sends no email', async () => {
    const user = await createUser({ label: 'dup' });
    const res = await api().post('/api/v1/auth/register').send(registerBody(user.email));
    // Phase 1A (QA-BL-004): a duplicate record is a conflict — 409, was 400 — identical for the concurrent race.
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('EMAIL_ALREADY_REGISTERED');
    expect(res.body.message).toBe('User already exists with this email');
    expect(mail.messages).toHaveLength(0);
  });

  it('[TC-AUTH-REG-003] treats a differently-cased duplicate email as the same account (409, never 201 or 500)', async () => {
    const user = await createUser({ label: 'case' });
    const res = await api().post('/api/v1/auth/register').send(registerBody(user.email.toUpperCase()));
    expect(res.status).toBe(409); // Phase 1A (QA-BL-004): duplicate = 409 Conflict, was 400
    expect(res.body.code).toBe('EMAIL_ALREADY_REGISTERED');
    expect(await User.countDocuments({ email: user.email })).toBe(1);
  });

  it('[TC-AUTH-REG-004] requires both consent flags to be literal true', async () => {
    for (const extra of [{ acceptedTerms: false }, { acceptedPrivacyPolicy: 'true' }, { acceptedTerms: undefined }]) {
      const res = await api().post('/api/v1/auth/register').send(registerBody(testEmail('consent'), extra));
      expect(res.status).toBe(400);
    }
    expect(mail.messages).toHaveLength(0);
  });

  it('[TC-AUTH-REG-005] rejects invalid email, empty name and out-of-range passwords', async () => {
    const cases = [
      registerBody('not-an-email'),
      registerBody(testEmail('noname'), { name: '  ' }),
      registerBody(testEmail('short'), { password: 'Ab1-xyz' }),
      registerBody(testEmail('long'), { password: 'A'.repeat(129) }),
    ];
    for (const body of cases) {
      const res = await api().post('/api/v1/auth/register').send(body);
      expect(res.status).toBe(400);
    }
  });

  it('[TC-AUTH-REG-006] ignores privilege fields supplied at registration (no mass assignment)', async () => {
    const email = testEmail('mass');
    const res = await api()
      .post('/api/v1/auth/register')
      .send(registerBody(email, { role: 'admin', isVerified: true, isActive: true, emailVerifiedAt: new Date().toISOString() }));
    expect(res.status).toBe(201);
    const stored = await User.findOne({ email });
    expect(stored!.role).toBe('user');
    expect(stored!.isVerified).toBe(false);
  });
});

describe('Email verification', () => {
  async function registerFresh(label: string) {
    const email = testEmail(label);
    const res = await api().post('/api/v1/auth/register').send(registerBody(email));
    expect(res.status).toBe(201);
    return { email, token: res.body.data.token as string, message: mail.latestTo(email) };
  }

  it('[TC-AUTH-VERIFY-001] verifies through the emailed link token, and the link is single-use', async () => {
    const { email, message } = await registerFresh('link');
    const linkToken = extractLinkToken(message, 'verify-email');

    const res = await api().get(`/api/v1/auth/verify-email/${linkToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('verified');
    expect((await User.findOne({ email }))!.isVerified).toBe(true);

    const replay = await api().get(`/api/v1/auth/verify-email/${linkToken}`);
    expect(replay.status).toBe(400);
    expect(replay.body.code).toBe('EMAIL_VERIFICATION_INVALID');
    expect((await User.findOne({ email }))!.isVerified).toBe(true);
  });

  it('[TC-AUTH-VERIFY-002] verifies through the emailed 6-digit code for the signed-in user', async () => {
    const { email, token, message } = await registerFresh('code');
    const res = await api().post('/api/v1/auth/verify-email-code').set(authHeader(token)).send({ code: extractCode(message) });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('verified');
    expect((await User.findOne({ email }))!.isVerified).toBe(true);
  });

  it('[TC-AUTH-VERIFY-003] locks the code after the maximum wrong attempts, even for the right code, until a new one is requested', async () => {
    const { token, message } = await registerFresh('lock');
    const right = extractCode(message);
    const wrong = right === '000000' ? '111111' : '000000';

    for (let i = 0; i < EMAIL_VERIFICATION_CODE_MAX_ATTEMPTS; i++) {
      const res = await api().post('/api/v1/auth/verify-email-code').set(authHeader(token)).send({ code: wrong });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('EMAIL_VERIFICATION_CODE_INVALID');
    }
    const locked = await api().post('/api/v1/auth/verify-email-code').set(authHeader(token)).send({ code: right });
    expect(locked.status).toBe(429);
    expect(locked.body.code).toBe('EMAIL_VERIFICATION_CODE_LOCKED');
  });

  it('[TC-AUTH-VERIFY-004] rejects unknown and expired link tokens without verifying anyone', async () => {
    const unknown = await api().get(`/api/v1/auth/verify-email/${'a'.repeat(64)}`);
    expect(unknown.status).toBe(400);
    expect(unknown.body.code).toBe('EMAIL_VERIFICATION_INVALID');

    const { email, message } = await registerFresh('expired');
    await User.updateOne({ email }, { $set: { emailVerificationExpire: new Date(Date.now() - 1000) } });
    const expired = await api().get(`/api/v1/auth/verify-email/${extractLinkToken(message, 'verify-email')}`);
    expect(expired.status).toBe(400);
    expect(expired.body.code).toBe('EMAIL_VERIFICATION_EXPIRED');
    expect((await User.findOne({ email }))!.isVerified).toBe(false);
  });

  it('[TC-AUTH-VERIFY-005] an unverified account is blocked from verified-only actions until it verifies', async () => {
    const { token, message } = await registerFresh('gate');
    const blocked = await api().post('/api/v1/organizations').set(authHeader(token)).send({});
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('EMAIL_NOT_VERIFIED');

    await api().post('/api/v1/auth/verify-email-code').set(authHeader(token)).send({ code: extractCode(message) });
    const after = await api().post('/api/v1/organizations').set(authHeader(token)).send({});
    expect(after.body.code).not.toBe('EMAIL_NOT_VERIFIED');
  });

  it('[TC-AUTH-VERIFY-006] resend is authenticated, rate-limited by cooldown and a no-op once verified', async () => {
    const anon = await api().post('/api/v1/auth/resend-verification');
    expect(anon.status).toBe(401);

    const { email, token, message } = await registerFresh('resend');
    const cooldown = await api().post('/api/v1/auth/resend-verification').set(authHeader(token));
    expect(cooldown.body.data.status).toBe('cooldown');
    expect(mail.to(email)).toHaveLength(1);

    await api().post('/api/v1/auth/verify-email-code').set(authHeader(token)).send({ code: extractCode(message) });
    const done = await api().post('/api/v1/auth/resend-verification').set(authHeader(token));
    expect(done.body.data.status).toBe('already_verified');
    expect(mail.to(email)).toHaveLength(1);
  });
});

describe('Login', () => {
  it('[TC-AUTH-LOGIN-001] signs in with correct credentials, case-insensitively, without returning secrets', async () => {
    const user = await createUser({ label: 'login' });
    const res = await login(user.email.toUpperCase());
    expect(res.status).toBe(200);
    const body = JSON.stringify(res.body);
    // Exposure of the internal failedLoginAttempts counter is tracked separately as TC-SEC-LEAK-001 (defects project).
    for (const secret of ['"password"', 'loginLockedUntil', 'resetPasswordToken', 'emailVerificationTokenHash', 'emailVerificationCodeHash']) {
      expect(body).not.toContain(secret);
    }
    expect((await me(res.body.data.token)).status).toBe(200);
  });

  it('[TC-AUTH-LOGIN-002] wrong password, unknown email and deleted account give the identical generic 401', async () => {
    const user = await createUser({ label: 'generic' });
    const deleted = await createUser({ label: 'deleted', isDeleted: true });
    const responses = [await login(user.email, 'Wrong-Passw0rd-9'), await login(testEmail('nobody')), await login(deleted.email)];
    for (const res of responses) {
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ success: false, message: 'Invalid credentials', code: 'INVALID_CREDENTIALS' });
    }
  });

  it('[TC-AUTH-LOGIN-003] locks the account after repeated failures (even the right password fails) and unlocks after the lockout window', async () => {
    const user = await createUser({ label: 'lockout' });
    for (let i = 0; i < LOGIN_MAX_FAILED_ATTEMPTS; i++) {
      expect((await login(user.email, 'Wrong-Passw0rd-9')).status).toBe(401);
    }
    const whileLocked = await login(user.email);
    expect(whileLocked.status).toBe(401);
    expect(whileLocked.body.code).toBe('INVALID_CREDENTIALS');

    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'queueMicrotask', 'hrtime', 'performance'] });
    jest.setSystemTime(Date.now() + LOGIN_LOCKOUT_DURATION_MS + 1000);
    const afterWindow = await login(user.email);
    expect(afterWindow.status).toBe(200);
  });

  it('[TC-AUTH-LOGIN-004] a deactivated account with the right password is refused with ACCOUNT_INACTIVE', async () => {
    const user = await createUser({ label: 'inactive', isActive: false });
    const res = await login(user.email);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('ACCOUNT_INACTIVE');
    expect(res.body.data?.token).toBeUndefined();
  });

  it('[TC-AUTH-LOGIN-005] rejects malformed login bodies with 400', async () => {
    expect((await api().post('/api/v1/auth/login').send({ email: 'x', password: 'y' })).status).toBe(400);
    expect((await api().post('/api/v1/auth/login').send({ email: testEmail('nopw') })).status).toBe(400);
    expect((await api().post('/api/v1/auth/login').send({ email: { $ne: null }, password: TEST_PASSWORD })).status).toBe(400);
  });
});

describe('Logout and sessions', () => {
  it('[TC-AUTH-LOGOUT-001] logout revokes only the current session', async () => {
    const user = await createUser({ label: 'logout' });
    const a = await tokenFor(user);
    const b = await tokenFor(user);

    expect((await api().post('/api/v1/auth/logout').set(authHeader(a))).status).toBe(200);
    const revoked = await me(a);
    expect(revoked.status).toBe(401);
    expect(revoked.body.code).toBe('AUTH_SESSION_REVOKED');
    expect((await me(b)).status).toBe(200);
  });

  it('[TC-AUTH-LOGOUT-002] logout-all revokes every session of that user and no other user', async () => {
    const user = await createUser({ label: 'logoutall' });
    const other = await createUserWithToken({ label: 'bystander' });
    const a = await tokenFor(user);
    const b = await tokenFor(user);

    expect((await api().post('/api/v1/auth/logout-all').set(authHeader(a))).status).toBe(200);
    expect((await me(a)).status).toBe(401);
    expect((await me(b)).status).toBe(401);
    expect((await me(other.token)).status).toBe(200);
  });

  it('[TC-AUTH-LOGOUT-003] protected routes reject missing, malformed and non-Bearer credentials', async () => {
    const user = await createUser({ label: 'nobearer' });
    const token = await tokenFor(user);
    const variants: Array<Record<string, string>> = [{}, { Authorization: 'Bearer' }, { Authorization: 'Bearer not.a.jwt' }, { Authorization: `Basic ${token}` }, { Authorization: token }];
    for (const headers of variants) {
      const res = await api().get('/api/v1/auth/me').set(headers);
      expect(res.status).toBe(401);
    }
  });

  it('[TC-AUTH-SESS-001] an expired JWT is refused with AUTH_SESSION_EXPIRED', async () => {
    const user = await createUser({ label: 'jwtexp' });
    const expired = jwt.sign({ id: user._id.toString(), role: 'user', sessionId: 'x' }, env.jwtSecret, { expiresIn: -10 });
    const res = await me(expired);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('AUTH_SESSION_EXPIRED');
  });

  it('[TC-AUTH-SESS-002] a JWT signed with any other secret, or with alg "none", is refused', async () => {
    const user = await createUser({ label: 'forged' });
    const otherSecret = jwt.sign({ id: user._id.toString(), role: 'admin' }, 'some-other-secret-value-that-is-long-enough');
    const unsigned = jwt.sign({ id: user._id.toString(), role: 'admin' }, '', { algorithm: 'none' });
    for (const token of [otherSecret, unsigned]) {
      const res = await me(token);
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('AUTH_SESSION_EXPIRED');
    }
  });

  it('[TC-AUTH-SESS-003] a session past its server-side expiry is refused even though the JWT itself is still valid', async () => {
    const { user, token } = await createUserWithToken({ label: 'sessexp' });
    await AuthSession.updateMany({ userId: user._id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await me(token);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('AUTH_SESSION_REVOKED');
  });

  it('[TC-AUTH-SESS-004] a session id that belongs to another user is refused', async () => {
    const victim = await createUserWithToken({ label: 'victim' });
    const attacker = await createUser({ label: 'attacker' });
    const victimSessionId = (jwt.decode(victim.token) as { sessionId: string }).sessionId;
    const spliced = jwt.sign({ id: attacker._id.toString(), role: 'user', sessionId: victimSessionId }, env.jwtSecret, { expiresIn: '1h' });
    expect((await me(spliced)).status).toBe(401);
  });
});

describe('Stale authentication', () => {
  it('[TC-AUTH-STALE-001] role comes from the database: a demoted admin\'s old token no longer opens admin routes', async () => {
    const { user, token } = await createUserWithToken({ label: 'demoted', role: 'admin' });
    expect((await api().get('/api/v1/admin/dashboard').set(authHeader(token))).status).not.toBe(403);

    await User.updateOne({ _id: user._id }, { $set: { role: 'user' } });
    const res = await api().get('/api/v1/admin/dashboard').set(authHeader(token));
    expect(res.status).toBe(403);
  });

  it('[TC-AUTH-STALE-002] a role claim forged into the JWT payload grants nothing', async () => {
    const user = await createUser({ label: 'claim' });
    const real = await tokenFor(user);
    const { sessionId } = jwt.decode(real) as { sessionId: string };
    const forged = jwt.sign({ id: user._id.toString(), role: 'admin', sessionId }, env.jwtSecret, { expiresIn: '1h' });
    expect((await api().get('/api/v1/admin/dashboard').set(authHeader(forged))).status).toBe(403);
  });

  it('[TC-AUTH-STALE-003] an existing token stops working the moment the account is deactivated', async () => {
    const { user, token } = await createUserWithToken({ label: 'deact' });
    await User.updateOne({ _id: user._id }, { $set: { isActive: false } });
    const res = await me(token);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('ACCOUNT_INACTIVE');
  });

  it('[TC-AUTH-STALE-004] an existing token of a deleted account gets the generic revoked response (deletion is not disclosed)', async () => {
    const { user, token } = await createUserWithToken({ label: 'del' });
    await User.updateOne({ _id: user._id }, { $set: { isDeleted: true, isActive: false } });
    const res = await me(token);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('AUTH_SESSION_REVOKED');
  });

  it('[TC-AUTH-STALE-005] a token for a user id that no longer exists is refused', async () => {
    const { user, token } = await createUserWithToken({ label: 'gone' });
    await User.deleteOne({ _id: user._id });
    expect((await me(token)).status).toBe(401);
  });
});

describe('Password reset and change', () => {
  it('[TC-AUTH-PWD-001] forgot-password answers identically for known and unknown emails and only mails the real account', async () => {
    const user = await createUser({ label: 'forgot' });
    const unknown = testEmail('ghost');
    const known = await api().post('/api/v1/auth/forgot-password').send({ email: user.email });
    const ghost = await api().post('/api/v1/auth/forgot-password').send({ email: unknown });

    expect(known.status).toBe(200);
    expect(ghost.status).toBe(200);
    expect(known.body.message).toBe(ghost.body.message);
    expect(mail.to(user.email)).toHaveLength(1);
    expect(mail.to(unknown)).toHaveLength(0);
  });

  it('[TC-AUTH-PWD-002] reset sets the new password, revokes every old session, and the token cannot be replayed', async () => {
    const user = await createUser({ label: 'reset' });
    const oldToken = await tokenFor(user);
    await api().post('/api/v1/auth/forgot-password').send({ email: user.email });
    const resetToken = extractLinkToken(mail.latestTo(user.email), 'reset-password');

    const res = await api().put(`/api/v1/auth/reset-password/${resetToken}`).send({ password: NEW_PASSWORD });
    expect(res.status).toBe(200);
    expect((await me(oldToken)).status).toBe(401);
    expect((await login(user.email)).status).toBe(401);
    expect((await login(user.email, NEW_PASSWORD)).status).toBe(200);

    const replay = await api().put(`/api/v1/auth/reset-password/${resetToken}`).send({ password: 'Qa-Third-Passw0rd-3' });
    expect(replay.status).toBe(400);
    expect(replay.body.code).toBe('PASSWORD_RESET_INVALID');
  });

  it('[TC-AUTH-PWD-003] an expired or unknown reset token is refused and the password is unchanged', async () => {
    const user = await createUser({ label: 'resetexp' });
    await api().post('/api/v1/auth/forgot-password').send({ email: user.email });
    const resetToken = extractLinkToken(mail.latestTo(user.email), 'reset-password');
    await User.updateOne({ _id: user._id }, { $set: { resetPasswordExpire: new Date(Date.now() - 1000) } });

    for (const t of [resetToken, 'f'.repeat(64)]) {
      const res = await api().put(`/api/v1/auth/reset-password/${t}`).send({ password: NEW_PASSWORD });
      expect(res.status).toBe(400);
    }
    expect((await login(user.email)).status).toBe(200);
  });

  it('[TC-AUTH-PWD-004] a newer reset request invalidates the older link', async () => {
    const user = await createUser({ label: 'reset2' });
    await api().post('/api/v1/auth/forgot-password').send({ email: user.email });
    const first = extractLinkToken(mail.latestTo(user.email), 'reset-password');
    await api().post('/api/v1/auth/forgot-password').send({ email: user.email });
    const second = extractLinkToken(mail.latestTo(user.email), 'reset-password');
    expect(second).not.toBe(first);

    expect((await api().put(`/api/v1/auth/reset-password/${first}`).send({ password: NEW_PASSWORD })).status).toBe(400);
    expect((await api().put(`/api/v1/auth/reset-password/${second}`).send({ password: NEW_PASSWORD })).status).toBe(200);
  });

  it('[TC-AUTH-PWD-005] a deleted account never receives a reset email', async () => {
    const deleted = await createUser({ label: 'delreset', isDeleted: true });
    const res = await api().post('/api/v1/auth/forgot-password').send({ email: deleted.email });
    expect(res.status).toBe(200);
    expect(mail.to(deleted.email)).toHaveLength(0);
  });

  it('[TC-AUTH-PWD-006] change-password needs the current password, enforces length, and then revokes every session', async () => {
    const user = await createUser({ label: 'change' });
    const a = await tokenFor(user);
    const b = await tokenFor(user);

    const wrong = await api().put('/api/v1/auth/password').set(authHeader(a)).send({ currentPassword: 'Wrong-Passw0rd-9', newPassword: NEW_PASSWORD });
    expect(wrong.status).toBe(401);
    const short = await api().put('/api/v1/auth/password').set(authHeader(a)).send({ currentPassword: TEST_PASSWORD, newPassword: 'short' });
    expect(short.status).toBe(400);
    expect((await me(a)).status).toBe(200);

    const ok = await api().put('/api/v1/auth/password').set(authHeader(a)).send({ currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD });
    expect(ok.status).toBe(200);
    expect(ok.body.data.requiresReauthentication).toBe(true);
    expect((await me(a)).status).toBe(401);
    expect((await me(b)).status).toBe(401);
    expect((await login(user.email, NEW_PASSWORD)).status).toBe(200);
  });
});

describe('Profile and user record access', () => {
  it('[TC-AUTH-PROFILE-001] changing the email marks the account unverified and mails a fresh challenge to the new address', async () => {
    const { user, token } = await createUserWithToken({ label: 'emailchange' });
    const next = testEmail('emailchange-new');
    const res = await api().put('/api/v1/auth/profile').set(authHeader(token)).send({ email: next });
    expect(res.status).toBe(200);
    const stored = await User.findById(user._id);
    expect(stored!.email).toBe(next);
    expect(stored!.isVerified).toBe(false);
    expect(mail.to(next)).toHaveLength(1);
    const blocked = await api().post('/api/v1/organizations').set(authHeader(token)).send({});
    expect(blocked.body.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('[TC-AUTH-PROFILE-002] a user cannot raise their own role or reactivate themselves through profile or user update', async () => {
    const { user, token } = await createUserWithToken({ label: 'selfpromote' });
    await api().put('/api/v1/auth/profile').set(authHeader(token)).send({ role: 'admin', isVerified: true });
    await api().put(`/api/v1/users/${user._id}`).set(authHeader(token)).send({ role: 'admin', isActive: true });
    const stored = await User.findById(user._id);
    expect(stored!.role).toBe('user');
  });

  it('[TC-AUTH-PROFILE-003] a user can read and update only their own user record', async () => {
    const a = await createUserWithToken({ label: 'ua' });
    const b = await createUser({ label: 'ub', name: 'Original B' });
    expect((await api().get(`/api/v1/users/${a.user._id}`).set(authHeader(a.token))).status).toBe(200);
    expect((await api().get(`/api/v1/users/${b._id}`).set(authHeader(a.token))).status).toBe(403);
    expect((await api().put(`/api/v1/users/${b._id}`).set(authHeader(a.token)).send({ name: 'Hijacked' })).status).toBe(403);
    expect((await User.findById(b._id))!.name).toBe('Original B');
  });
});
