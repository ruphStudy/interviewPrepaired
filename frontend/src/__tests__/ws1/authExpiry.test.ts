import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { http } from 'msw';
import { API, fail, ok, server } from '../../test/fakeBackend';

type AuthExpiry = typeof import('../../utils/authExpiry');

/**
 * utils/authExpiry keeps a module-level `redirecting` flag, so each test gets
 * a fresh copy of the module and a fresh axios instance with the shared 401
 * handler attached, exactly as every authenticated api client does.
 */
async function freshModule(): Promise<AuthExpiry> {
  vi.resetModules();
  return import('../../utils/authExpiry');
}

async function clientWith(mod: AuthExpiry) {
  const instance = axios.create({ baseURL: API });
  mod.attachAuthExpiryHandler(instance);
  return instance;
}

const errorWithAuthorization = (authorization: unknown, asAxiosHeaders = false) => {
  const headers = asAxiosHeaders ? new AxiosHeaders({ Authorization: String(authorization) }) : { Authorization: authorization };
  return { config: { headers } };
};

describe('utils/authExpiry — stale-session detection and sign-in notices', () => {
  let mod: AuthExpiry;
  beforeEach(async () => {
    mod = await freshModule();
  });

  it('[TC-FE-SESS-030] isStaleSessionError is true only when the request bearer differs from the stored token', () => {
    localStorage.setItem('authToken', 'token-current');
    expect(mod.isStaleSessionError(errorWithAuthorization('Bearer token-old'))).toBe(true);
    expect(mod.isStaleSessionError(errorWithAuthorization('Bearer token-old', true))).toBe(true);
    expect(mod.isStaleSessionError(errorWithAuthorization('Bearer token-current'))).toBe(false);
    expect(mod.isStaleSessionError(errorWithAuthorization('Bearer token-current', true))).toBe(false);
    // Lower-case header key and lower-case scheme are recognised.
    expect(mod.isStaleSessionError({ config: { headers: { authorization: 'bearer token-old' } } })).toBe(true);
    // After logout (no stored token) any bearer request is stale.
    localStorage.removeItem('authToken');
    expect(mod.isStaleSessionError(errorWithAuthorization('Bearer token-current'))).toBe(true);
  });

  it('[TC-FE-SESS-031] isStaleSessionError keeps the original behaviour for requests without a bearer token or without config', () => {
    localStorage.setItem('authToken', 'token-current');
    expect(mod.isStaleSessionError(errorWithAuthorization(undefined))).toBe(false);
    expect(mod.isStaleSessionError(errorWithAuthorization('Basic abc'))).toBe(false);
    expect(mod.isStaleSessionError({})).toBe(false);
    expect(mod.isStaleSessionError(null)).toBe(false);
  });

  it('[TC-FE-SESS-032] isStaleSessionError treats an unreadable localStorage as "not stale" (never throws)', () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError: storage disabled');
    });
    expect(mod.isStaleSessionError(errorWithAuthorization('Bearer anything'))).toBe(false);
    spy.mockRestore();
  });

  it('[TC-FE-SESS-033] sessionRejectionMessage tells a deactivated account why (ACCOUNT_INACTIVE) and keeps "session expired" for every other 401 (UI-7 QA-BL-022)', () => {
    expect(mod.sessionRejectionMessage({ response: { data: { code: 'ACCOUNT_INACTIVE' } } })).toBe(
      'Your account has been deactivated. Contact support if you think this is a mistake.'
    );
    expect(mod.sessionRejectionMessage({ response: { data: { code: 'AUTH_SESSION_EXPIRED' } } })).toBe(
      'Your session has expired. Please sign in again.'
    );
    expect(mod.sessionRejectionMessage({ response: { data: {} } })).toBe('Your session has expired. Please sign in again.');
    expect(mod.sessionRejectionMessage(undefined)).toBe('Your session has expired. Please sign in again.');
  });

  it('[TC-FE-SESS-034] the sign-in notice is stored once and consumed exactly once', () => {
    expect(mod.consumeSessionExpiredMessage()).toBeNull();
    mod.rememberSessionRejection({ response: { data: { code: 'ACCOUNT_INACTIVE' } } });
    expect(sessionStorage.getItem('authExpiredMessage')).toMatch(/deactivated/);
    expect(mod.consumeSessionExpiredMessage()).toMatch(/deactivated/);
    expect(sessionStorage.getItem('authExpiredMessage')).toBeNull();
    expect(mod.consumeSessionExpiredMessage()).toBeNull();
  });

  it('[TC-FE-SESS-035] notice storage failures (locked-down sessionStorage) are swallowed', () => {
    const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(() => mod.rememberSessionRejection(new Error('401'))).not.toThrow();
    setSpy.mockRestore();
    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    expect(mod.consumeSessionExpiredMessage()).toBeNull();
    getSpy.mockRestore();
  });
});

describe('utils/authExpiry — shared 401 response interceptor', () => {
  let mod: AuthExpiry;
  let consoleError: ReturnType<typeof vi.spyOn>;
  /** jsdom reports window.location.assign() as "Not implemented: navigation" — proof the redirect to /login was attempted. */
  const redirectAttempts = () =>
    consoleError.mock.calls.filter((args: unknown[]) => String(args[0]).includes('Not implemented: navigation')).length;
  beforeEach(async () => {
    mod = await freshModule();
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    window.history.replaceState({}, '', '/organizations/org-company/dashboard');
  });

  it('[TC-FE-SESS-036] a genuine 401 for the current token clears the stored token, stores the expiry notice and re-throws the untouched error', async () => {
    localStorage.setItem('authToken', 'token-current');
    server.use(http.get(`${API}/qa/protected`, () => fail(401, 'Your session has expired.', 'AUTH_SESSION_EXPIRED')));
    const client = await clientWith(mod);
    const error = await client.get('/qa/protected', { headers: { Authorization: 'Bearer token-current' } }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AxiosError);
    expect((error as AxiosError).response?.status).toBe(401);
    expect(localStorage.getItem('authToken')).toBeNull();
    expect(sessionStorage.getItem('authExpiredMessage')).toBe('Your session has expired. Please sign in again.');
    expect(redirectAttempts()).toBe(1);
  });

  it('[TC-FE-SESS-037] a 401 with ACCOUNT_INACTIVE stores the deactivated-account notice instead of "session expired"', async () => {
    localStorage.setItem('authToken', 'token-current');
    server.use(http.get(`${API}/qa/protected`, () => fail(401, 'Your account has been deactivated', 'ACCOUNT_INACTIVE')));
    const client = await clientWith(mod);
    await client.get('/qa/protected', { headers: { Authorization: 'Bearer token-current' } }).catch(() => undefined);
    expect(localStorage.getItem('authToken')).toBeNull();
    expect(sessionStorage.getItem('authExpiredMessage')).toBe(
      'Your account has been deactivated. Contact support if you think this is a mistake.'
    );
  });

  it('[TC-FE-SESS-038] a stale 401 (request sent with a replaced token) leaves the new session and stores no notice', async () => {
    localStorage.setItem('authToken', 'token-new');
    server.use(http.get(`${API}/qa/protected`, () => fail(401, 'Your session has expired.')));
    const client = await clientWith(mod);
    const error = await client.get('/qa/protected', { headers: { Authorization: 'Bearer token-old' } }).catch((e: unknown) => e);
    expect((error as AxiosError).response?.status).toBe(401);
    expect(localStorage.getItem('authToken')).toBe('token-new');
    expect(sessionStorage.getItem('authExpiredMessage')).toBeNull();
    expect(redirectAttempts()).toBe(0);
  });

  it('[TC-FE-SESS-039] 403, 404, 429, 500 and network failures pass through without touching the session', async () => {
    localStorage.setItem('authToken', 'token-current');
    const statuses = [403, 404, 429, 500];
    for (const status of statuses) {
      server.use(http.get(`${API}/qa/protected`, () => fail(status, `status ${status}`)));
      const client = await clientWith(mod);
      const error = await client.get('/qa/protected', { headers: { Authorization: 'Bearer token-current' } }).catch((e: unknown) => e);
      expect((error as AxiosError).response?.status).toBe(status);
    }
    expect(localStorage.getItem('authToken')).toBe('token-current');
    expect(sessionStorage.getItem('authExpiredMessage')).toBeNull();
    // A 2xx is returned untouched.
    server.use(http.get(`${API}/qa/protected`, () => ok({ fine: true })));
    const client = await clientWith(mod);
    const response = await client.get('/qa/protected', { headers: { Authorization: 'Bearer token-current' } });
    expect(response.data).toEqual({ success: true, data: { fine: true } });
    expect(redirectAttempts()).toBe(0);
  });

  it('[TC-FE-SESS-045] a 401 while already on /login does not lock the guard: a later genuine 401 is still handled', async () => {
    window.history.replaceState({}, '', '/login');
    server.use(http.get(`${API}/qa/protected`, () => fail(401, 'expired')));
    const client = await clientWith(mod);
    localStorage.setItem('authToken', 'token-1');
    await client.get('/qa/protected', { headers: { Authorization: 'Bearer token-1' } }).catch(() => undefined);
    expect(localStorage.getItem('authToken')).toBeNull();
    sessionStorage.clear();
    localStorage.setItem('authToken', 'token-2');
    await client.get('/qa/protected', { headers: { Authorization: 'Bearer token-2' } }).catch(() => undefined);
    expect(localStorage.getItem('authToken')).toBeNull();
    expect(sessionStorage.getItem('authExpiredMessage')).toBe('Your session has expired. Please sign in again.');
    // Already on /login: no redirect is attempted.
    expect(redirectAttempts()).toBe(0);
  });

  it('[TC-FE-SESS-046] concurrent 401s from the same expired session trigger the sign-out flow only once (no redirect loop)', async () => {
    localStorage.setItem('authToken', 'token-current');
    server.use(http.get(`${API}/qa/protected`, () => fail(401, 'expired', 'AUTH_SESSION_EXPIRED')));
    const client = await clientWith(mod);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const results = await Promise.allSettled([
      client.get('/qa/protected', { headers: { Authorization: 'Bearer token-current' } }),
      client.get('/qa/protected', { headers: { Authorization: 'Bearer token-current' } }),
      client.get('/qa/protected', { headers: { Authorization: 'Bearer token-current' } }),
    ]);
    expect(results.every((r) => r.status === 'rejected')).toBe(true);
    const noticeWrites = setItem.mock.calls.filter(([key]) => key === 'authExpiredMessage');
    expect(noticeWrites).toHaveLength(1);
    expect(redirectAttempts()).toBe(1);
    expect(localStorage.getItem('authToken')).toBeNull();
  });
});
