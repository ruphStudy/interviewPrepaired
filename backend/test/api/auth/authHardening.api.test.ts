/**
 * Phase 1A regression suite for the authentication hardening fixes:
 * QA-BL-040 (credentials without a session survive a password change), QA-BL-041 (internal security counters in user
 * responses), QA-BL-039 (user-existence disclosure) and QA-BL-004 (duplicate records answered with 500).
 * The original single-case reproductions stay in test/defects/; this file covers the wider scenarios around each fix.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import jwt from 'jsonwebtoken';
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { createUser, createUserWithToken, authHeader, testEmail, TEST_PASSWORD } from '../helpers/factories';
import { captureEmails, extractLinkToken, EmailSink } from '../helpers/emailSink';
import { env } from '../../../src/config/environment';
import { User } from '../../../src/models/user.model';
import { USER_PRIVATE_FIELDS } from '../../../src/constants/userPrivateFields';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

const NEW_PASSWORD = 'Qa-New-Passw0rd-2';
const me = (token: string) => api().get('/api/v1/auth/me').set(authHeader(token));
/** A token in the pre-PR-AUTH-3 shape: valid signature and expiry, no sessionId. */
const legacyTokenFor = (userId: string, extra: Record<string, unknown> = {}) =>
  jwt.sign({ id: userId, role: 'user', ...extra }, env.jwtSecret, { expiresIn: '7d' });

describe('QA-BL-040: credentials without a session are invalidated with everything else', () => {
  it('[TC-SEC-SESS-LEGACY-002] sign out of all devices also kills a token that has no session', async () => {
    const { user, token } = await createUserWithToken({ label: 'legacy-all' });
    const legacy = legacyTokenFor(user._id.toString());
    expect((await me(legacy)).status).toBe(200);
    expect((await api().post('/api/v1/auth/logout-all').set(authHeader(token))).status).toBe(200);
    const res = await me(legacy);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('AUTH_SESSION_REVOKED');
  });

  it('[TC-SEC-SESS-LEGACY-003] a password reset through the emailed link also kills a token that has no session', async () => {
    const user = await createUser({ label: 'legacy-reset' });
    const legacy = legacyTokenFor(user._id.toString());
    expect((await me(legacy)).status).toBe(200);
    await api().post('/api/v1/auth/forgot-password').send({ email: user.email });
    const resetToken = extractLinkToken(mail.latestTo(user.email), 'reset-password');
    expect((await api().put(`/api/v1/auth/reset-password/${resetToken}`).send({ password: NEW_PASSWORD })).status).toBe(200);
    expect((await me(legacy)).status).toBe(401);
  });

  it('[TC-SEC-SESS-LEGACY-004] backward compatibility: a token without a session still works while nothing has been invalidated; one with no issue time is refused once something has', async () => {
    const { user, token } = await createUserWithToken({ label: 'legacy-compat' });
    expect((await me(legacyTokenFor(user._id.toString()))).status).toBe(200);

    expect((await api().put('/api/v1/auth/password').set(authHeader(token)).send({ currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD })).status).toBe(200);
    const noIat = jwt.sign({ id: user._id.toString(), role: 'user' }, env.jwtSecret, { expiresIn: '7d', noTimestamp: true });
    expect((await me(noIat)).status).toBe(401);
  });

  it('[TC-SEC-SESS-LEGACY-005] signing in again right after a password change works immediately (no false sign-out of the new session)', async () => {
    const { user, token } = await createUserWithToken({ label: 'legacy-relogin' });
    expect((await api().put('/api/v1/auth/password').set(authHeader(token)).send({ currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD })).status).toBe(200);
    const login = await api().post('/api/v1/auth/login').send({ email: user.email, password: NEW_PASSWORD });
    expect(login.status).toBe(200);
    expect((await me(login.body.data.token)).status).toBe(200);
    expect((await me(token)).status).toBe(401); // the old session is still revoked
  });
});

describe('QA-BL-041: user responses never carry internal security state', () => {
  /** Field NAMES must not appear anywhere in the JSON — not just at the top level. */
  function expectNoPrivateFields(label: string, body: unknown) {
    const text = JSON.stringify(body);
    for (const field of USER_PRIVATE_FIELDS) {
      expect({ label, field, present: text.includes(`"${field}"`) }).toEqual({ label, field, present: false });
    }
  }

  it('[TC-SEC-LEAK-002] register, login after a failed attempt, /auth/me, profile update, PUT /users/:id and GET /users/:id', async () => {
    const email = testEmail('leak');
    const register = await api().post('/api/v1/auth/register').send({ name: 'Leak', email, password: TEST_PASSWORD, acceptedTerms: true, acceptedPrivacyPolicy: true });
    expect(register.status).toBe(201);
    expectNoPrivateFields('register', register.body);

    expect((await api().post('/api/v1/auth/login').send({ email, password: 'wrong-password-1' })).status).toBe(401);
    expect((await User.findOne({ email }).select('+failedLoginAttempts'))!.failedLoginAttempts).toBe(1); // the counter exists...
    const login = await api().post('/api/v1/auth/login').send({ email, password: TEST_PASSWORD });
    expect(login.status).toBe(200);
    expectNoPrivateFields('login', login.body); // ...but never leaves the server

    const token = login.body.data.token;
    const id = login.body.data.user._id;
    expectNoPrivateFields('me', (await me(token)).body);
    expectNoPrivateFields('profile', (await api().put('/api/v1/auth/profile').set(authHeader(token)).send({ name: 'Leak Renamed' })).body);
    expectNoPrivateFields('put-user', (await api().put(`/api/v1/users/${id}`).set(authHeader(token)).send({ name: 'Leak Again' })).body);
    expectNoPrivateFields('get-user', (await api().get(`/api/v1/users/${id}`).set(authHeader(token))).body);
  });

  it('[TC-SEC-LEAK-003] the admin user list does not carry them either', async () => {
    const admin = await createUserWithToken({ label: 'leak-admin', role: 'admin' });
    await createUser({ label: 'leak-listed' });
    const res = await api().get('/api/v1/users?limit=50').set(authHeader(admin.token));
    expect(res.status).toBe(200);
    expectNoPrivateFields('admin-list', res.body);
  });
});

describe('QA-BL-039: no user-existence oracle on /users/:id', () => {
  it('[TC-SEC-ENUM-002] for a non-admin, another user, a non-existent id and a malformed id all get the same 403 on GET and PUT', async () => {
    const caller = await createUserWithToken({ label: 'enum2' });
    const other = await createUser({ label: 'enum2-other' });
    for (const method of ['get', 'put'] as const) {
      const answers = [];
      for (const id of [other._id.toString(), new Types.ObjectId().toString(), 'not-an-object-id']) {
        const req = api()[method](`/api/v1/users/${id}`).set(authHeader(caller.token));
        const res = method === 'put' ? await req.send({ name: 'x' }) : await req;
        answers.push({ status: res.status, message: res.body.message });
      }
      expect(answers[0].status).toBe(403);
      expect(answers[1]).toEqual(answers[0]);
      expect(answers[2]).toEqual(answers[0]);
    }
    expect((await User.findById(other._id))!.name).toBe(other.name);
  });

  it('[TC-SEC-ENUM-003] an admin still gets 404 for a non-existent id and 200 for a real one (no regression for administrators)', async () => {
    const admin = await createUserWithToken({ label: 'enum-admin', role: 'admin' });
    const other = await createUser({ label: 'enum-admin-target' });
    expect((await api().get(`/api/v1/users/${other._id}`).set(authHeader(admin.token))).status).toBe(200);
    expect((await api().get(`/api/v1/users/${new Types.ObjectId()}`).set(authHeader(admin.token))).status).toBe(404);
  });
});

describe('QA-BL-004: duplicate records are 409 conflicts', () => {
  it('[TC-PLAT-ERR-004] two accounts claiming the same free address at the same moment: exactly one wins, the other gets 409, never 500', async () => {
    const target = testEmail('race-claim');
    const users = await Promise.all([1, 2, 3].map((n) => createUserWithToken({ label: `claim${n}` })));
    const results = await Promise.all(users.map((u) => api().put('/api/v1/auth/profile').set(authHeader(u.token)).send({ email: target })));
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(2);
    for (const r of results) expect(JSON.stringify(r.body)).not.toMatch(/E11000|duplicate key|email_1/i);
    expect(await User.countDocuments({ email: target })).toBe(1);
  });

  it('[TC-PLAT-ERR-005] a differently-cased taken address is a 409; re-submitting your own address is a harmless no-op that keeps verification', async () => {
    const taken = await createUser({ label: 'case-taken' });
    const mover = await createUserWithToken({ label: 'case-mover' });
    const conflict = await api().put('/api/v1/auth/profile').set(authHeader(mover.token)).send({ email: taken.email.toUpperCase() });
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe('EMAIL_IN_USE');

    const same = await api().put('/api/v1/auth/profile').set(authHeader(mover.token)).send({ email: mover.user.email });
    expect(same.status).toBe(200);
    expect((await User.findById(mover.user._id))!.isVerified).toBe(true);
    expect(mail.messages).toHaveLength(0);
  });
});
