/**
 * Authentication hardening defects found by the QA Phase 1 API suites.
 * Each test asserts the correct behaviour and FAILS until fixed. Do not weaken them.
 */
jest.mock('express-rate-limit', () => require('../api/helpers/rateLimitPassthrough'));

import jwt from 'jsonwebtoken';
import { Types } from 'mongoose';
import { api } from '../api/helpers/app';
import { createUser, createUserWithToken, authHeader, TEST_PASSWORD } from '../api/helpers/factories';
import { env } from '../../src/config/environment';

describe('Session and response hardening', () => {
  it('[TC-SEC-SESS-LEGACY-001] a JWT without a session id stops working after a password change (QA-BL-040)', async () => {
    const { user, token } = await createUserWithToken({ label: 'legacy' });
    // A token shaped like the pre-PR-AUTH-3 format: valid signature and expiry, no sessionId.
    const legacy = jwt.sign({ id: user._id.toString(), role: 'user' }, env.jwtSecret, { expiresIn: '7d' });
    expect((await api().get('/api/v1/auth/me').set(authHeader(legacy))).status).toBe(200);

    const change = await api().put('/api/v1/auth/password').set(authHeader(token)).send({ currentPassword: TEST_PASSWORD, newPassword: 'Qa-New-Passw0rd-2' });
    expect(change.status).toBe(200);
    // Every previously issued credential must be dead after a password change, including this one.
    expect((await api().get('/api/v1/auth/me').set(authHeader(legacy))).status).toBe(401);
  });

  it('[TC-SEC-LEAK-001] login and /auth/me never return internal security counters (QA-BL-041)', async () => {
    const user = await createUser({ label: 'counters' });
    const login = await api().post('/api/v1/auth/login').send({ email: user.email, password: TEST_PASSWORD });
    const me = await api().get('/api/v1/auth/me').set(authHeader(login.body.data.token));
    for (const res of [login, me]) {
      const text = JSON.stringify(res.body);
      expect(text).not.toContain('failedLoginAttempts');
      expect(text).not.toContain('emailVerificationCodeAttempts');
    }
  });

  it('[TC-SEC-ENUM-001] GET /users/:id answers the same for another existing user and for a non-existent id (QA-BL-039)', async () => {
    const me = await createUserWithToken({ label: 'enum-me' });
    const other = await createUser({ label: 'enum-other' });
    const existing = await api().get(`/api/v1/users/${other._id}`).set(authHeader(me.token));
    const missing = await api().get(`/api/v1/users/${new Types.ObjectId()}`).set(authHeader(me.token));
    expect(existing.status).toBe(403);
    expect(missing.status).toBe(existing.status);
    expect(missing.body.message).toBe(existing.body.message);
  });
});
