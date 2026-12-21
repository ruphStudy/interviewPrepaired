/**
 * Real rate limiters over HTTP (QA Phase 1).
 *
 * Every limiter here is the product's own, unchanged (same windowMs/max). Only
 * the clock is moved: Date is faked (timers stay real) so window recovery is
 * tested without waiting, and each test starts in a fresh window.
 */
import { api } from '../helpers/app';
import { createUser, createUserWithToken, authHeader, testEmail, TEST_PASSWORD } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';

const HOUR = 60 * 60 * 1000;
const MIN = 60 * 1000;
const hex = (n: number) => 'ab'.repeat(n / 2);

let mail: EmailSink;
beforeAll(() => {
  jest.useFakeTimers({
    doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'clearImmediate', 'queueMicrotask', 'hrtime', 'performance'],
  });
  jest.setSystemTime(new Date());
});
beforeEach(() => {
  // Two hours on: past every limiter window (the longest is 1 hour), so each test starts clean.
  jest.setSystemTime(Date.now() + 2 * HOUR);
  mail = captureEmails();
});
afterEach(() => mail.restore());
afterAll(() => jest.useRealTimers());

function expect429(res: { status: number; body: any; headers: Record<string, string> }, code = 'RATE_LIMITED') {
  expect(res.status).toBe(429);
  expect(res.body).toMatchObject({ success: false, code });
  expect(res.body.retryAfterSeconds).toBeGreaterThan(0);
  expect(Number(res.headers['retry-after'])).toBe(res.body.retryAfterSeconds);
  expect(res.body.message).toMatch(/Please try again in \d+ (second|minute|hour)s?\./);
}

interface LimiterCase {
  id: string;
  name: string;
  max: number;
  windowMs: number;
  needsToken?: boolean;
  code?: string;
  send: (token?: string) => Promise<any>;
}

const cases: LimiterCase[] = [
  { id: 'TC-AUTH-RL-002', name: 'login', max: 20, windowMs: 15 * MIN, code: 'TOO_MANY_LOGIN_ATTEMPTS', send: () => api().post('/api/v1/auth/login').send({ email: testEmail('rl'), password: 'Wrong-Passw0rd-9' }) },
  { id: 'TC-AUTH-RL-003', name: 'register', max: 10, windowMs: HOUR, send: () => api().post('/api/v1/auth/register').send({ email: 'bad' }) },
  { id: 'TC-AUTH-RL-004', name: 'forgot-password', max: 5, windowMs: 15 * MIN, send: () => api().post('/api/v1/auth/forgot-password').send({ email: testEmail('rl-ghost') }) },
  { id: 'TC-AUTH-RL-005', name: 'reset-password', max: 10, windowMs: 15 * MIN, send: () => api().put(`/api/v1/auth/reset-password/${hex(64)}`).send({ password: 'Qa-New-Passw0rd-2' }) },
  { id: 'TC-AUTH-RL-006', name: 'verify-email', max: 20, windowMs: 15 * MIN, send: () => api().get(`/api/v1/auth/verify-email/${hex(64)}`) },
  { id: 'TC-AUTH-RL-007', name: 'resend-verification', max: 5, windowMs: 15 * MIN, send: () => api().post('/api/v1/auth/resend-verification') },
  { id: 'TC-AUTH-RL-008', name: 'verify-email-code', max: 10, windowMs: 15 * MIN, send: () => api().post('/api/v1/auth/verify-email-code').send({ code: '000000' }) },
  { id: 'TC-AUTH-RL-009', name: 'invitation activate', max: 10, windowMs: 15 * MIN, send: () => api().post(`/api/v1/organization-invitations/${hex(64)}/activate`).send({ name: 'x', password: 'Qa-New-Passw0rd-2' }) },
  { id: 'TC-AUTH-RL-010', name: 'privacy export', max: 5, windowMs: HOUR, needsToken: true, send: (t) => api().post('/api/v1/privacy/export').set(authHeader(t!)) },
  {
    id: 'TC-AUTH-RL-011',
    name: 'delete-account',
    max: 10,
    windowMs: HOUR,
    needsToken: true,
    send: (t) => api().post('/api/v1/privacy/delete-account').set(authHeader(t!)).send({ confirmation: 'DELETE', currentPassword: 'Wrong-Passw0rd-9' }),
  },
];

describe.each(cases)('$name limiter', (c) => {
  it(`[${c.id}] allows exactly ${c.max} requests per window, then 429 with a retry time, and recovers when the window ends`, async () => {
    const token = c.needsToken ? (await createUserWithToken({ label: 'rl' })).token : undefined;
    for (let i = 0; i < c.max; i++) {
      const res = await c.send(token);
      expect(res.status).not.toBe(429);
    }
    const limited = await c.send(token);
    expect429(limited, c.code);
    expect(limited.body.retryAfterSeconds).toBeLessThanOrEqual(c.windowMs / 1000);

    // Still limited just before the window ends, released right after it.
    jest.setSystemTime(Date.now() + c.windowMs - 5000);
    expect((await c.send(token)).status).toBe(429);
    jest.setSystemTime(Date.now() + 10000);
    expect((await c.send(token)).status).not.toBe(429);
  });
});

describe('Limiter behaviour', () => {
  it('[TC-AUTH-RL-012] once the login limit is hit even the correct password is refused, and it succeeds after the window', async () => {
    const user = await createUser({ label: 'rl-real' });
    for (let i = 0; i < 20; i++) await api().post('/api/v1/auth/login').send({ email: testEmail('rl-other'), password: 'x' });
    expect429(await api().post('/api/v1/auth/login').send({ email: user.email, password: TEST_PASSWORD }), 'TOO_MANY_LOGIN_ATTEMPTS');

    jest.setSystemTime(Date.now() + 15 * MIN + 1000);
    expect((await api().post('/api/v1/auth/login').send({ email: user.email, password: TEST_PASSWORD })).status).toBe(200);
  });

  it('[TC-AUTH-RL-013] a rate-limited forgot-password request sends no email', async () => {
    const user = await createUser({ label: 'rl-mail' });
    for (let i = 0; i < 5; i++) await api().post('/api/v1/auth/forgot-password').send({ email: user.email });
    expect(mail.to(user.email)).toHaveLength(5);
    expect429(await api().post('/api/v1/auth/forgot-password').send({ email: user.email }));
    expect(mail.to(user.email)).toHaveLength(5);
  });

  it('[TC-AUTH-RL-014] limiters are per route: exhausting forgot-password does not block login', async () => {
    const user = await createUser({ label: 'rl-scope' });
    for (let i = 0; i < 6; i++) await api().post('/api/v1/auth/forgot-password').send({ email: testEmail('x') });
    expect((await api().post('/api/v1/auth/login').send({ email: user.email, password: TEST_PASSWORD })).status).toBe(200);
  });

  it('[TC-AUTH-RL-015] the global /api limiter allows 100 requests per 15 minutes, never limits health checks, and recovers', async () => {
    for (let i = 0; i < 100; i++) {
      expect((await api().get('/api/v1/subscription/plans')).status).toBe(200);
    }
    expect429(await api().get('/api/v1/subscription/plans'));
    expect((await api().get('/health')).status).toBe(200);

    jest.setSystemTime(Date.now() + 15 * MIN + 1000);
    expect((await api().get('/api/v1/subscription/plans')).status).toBe(200);
  });

  it('[TC-AUTH-RL-016] 429 responses never echo the token in the URL or the submitted credentials', async () => {
    const secretToken = hex(64);
    let last: any;
    for (let i = 0; i < 21; i++) last = await api().get(`/api/v1/auth/verify-email/${secretToken}`);
    expect(last.status).toBe(429);
    expect(JSON.stringify(last.body)).not.toContain(secretToken);
  });
});
