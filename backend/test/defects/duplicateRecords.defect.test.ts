/**
 * Duplicate records answered with HTTP 500 (QA-BL-004).
 *
 * The global errorHandler maps ValidationError/CastError to 400 but has no case
 * for MongoDB duplicate-key errors (code 11000), so any write that hits a unique
 * index without a service-level pre-check surfaces as 500 "Internal Server Error"
 * (and is reported to monitoring as a server fault). Expected: a 4xx (409 or the
 * route's existing 400 wording), with no internal error text.
 *
 * These tests FAIL until the defect is fixed. Do not weaken them.
 */
jest.mock('express-rate-limit', () => require('../api/helpers/rateLimitPassthrough'));

import { api } from '../api/helpers/app';
import { createUser, createUserWithToken, authHeader, testEmail, TEST_PASSWORD } from '../api/helpers/factories';
import { captureEmails, EmailSink } from '../api/helpers/emailSink';
import { User } from '../../src/models/user.model';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

function expectClientConflict(res: { status: number; body: any }) {
  expect(res.status).toBeGreaterThanOrEqual(400);
  expect(res.status).toBeLessThan(500);
  expect(JSON.stringify(res.body)).not.toMatch(/E11000|duplicate key/i);
}

describe('Duplicate-key writes must be client errors, never 500', () => {
  it('[TC-PLAT-ERR-001] PUT /auth/profile with an email that another account already uses', async () => {
    const existing = await createUser({ label: 'taken' });
    const me = await createUserWithToken({ label: 'mover' });
    const res = await api().put('/api/v1/auth/profile').set(authHeader(me.token)).send({ email: existing.email });
    expectClientConflict(res);
    expect((await User.findById(me.user._id))!.email).toBe(me.user.email);
  });

  it('[TC-PLAT-ERR-002] PUT /users/:id (own record) with an email that another account already uses', async () => {
    const existing = await createUser({ label: 'taken2' });
    const me = await createUserWithToken({ label: 'mover2' });
    const res = await api().put(`/api/v1/users/${me.user._id}`).set(authHeader(me.token)).send({ email: existing.email });
    expectClientConflict(res);
  });

  it('[TC-PLAT-ERR-003] two simultaneous registrations for the same email: one succeeds, the other is a 4xx', async () => {
    const email = testEmail('race');
    const body = { name: 'Race', email, password: TEST_PASSWORD, acceptedTerms: true, acceptedPrivacyPolicy: true };
    const results = await Promise.all([1, 2, 3].map(() => api().post('/api/v1/auth/register').send(body)));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 201)) expectClientConflict(r);
    expect(await User.countDocuments({ email })).toBe(1);
  });
});
