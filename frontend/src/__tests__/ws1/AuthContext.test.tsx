import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { AuthProvider, useAuth } from '../../contexts/AuthContext';
import { API, bearerOf, fail, ok, server, signedInSession, USERS, makeUser } from '../../test/fakeBackend';
import { AuthProbe } from './Probes';
import { probe, renderAuth, settle } from './helpers';

const SIGNED_IN = () => waitFor(() => expect(probe('state')).toBe('signed-in'));
const SETTLED = () => waitFor(() => expect(probe('loading')).toBe('false'));

describe('AuthContext — session bootstrap (/auth/me)', () => {
  it('[TC-FE-SESS-001] a stored token is verified with GET /auth/me (Bearer) and the returned user is signed in', async () => {
    const { token } = signedInSession({ user: USERS.individual });
    const seen: (string | null)[] = [];
    server.use(
      http.get(`${API}/auth/me`, ({ request }) => {
        seen.push(bearerOf(request));
        return ok(USERS.individual);
      })
    );
    renderAuth();
    expect(probe('loading')).toBe('true');
    await SIGNED_IN();
    expect(probe('user')).toBe(USERS.individual.email);
    expect(probe('loading')).toBe('false');
    expect(probe('error')).toBe('none');
    expect(seen).toEqual([token]);
  });

  it('[TC-FE-SESS-002] without a stored token no /auth/me request is sent and the visitor is signed out immediately', async () => {
    let calls = 0;
    server.use(
      http.get(`${API}/auth/me`, () => {
        calls += 1;
        return ok(USERS.individual);
      })
    );
    renderAuth();
    await SETTLED();
    await settle();
    expect(probe('state')).toBe('signed-out');
    expect(calls).toBe(0);
  });

  it('[TC-FE-SESS-003] a 401 from /auth/me clears the stored token and remembers the "session expired" notice', async () => {
    localStorage.setItem('authToken', 'expired-token');
    server.use(http.get(`${API}/auth/me`, () => fail(401, 'Your session has expired.', 'AUTH_SESSION_EXPIRED')));
    renderAuth();
    await SETTLED();
    expect(probe('state')).toBe('signed-out');
    expect(probe('token')).toBe('none');
    expect(localStorage.getItem('authToken')).toBeNull();
    expect(sessionStorage.getItem('authExpiredMessage')).toBe('Your session has expired. Please sign in again.');
  });

  it('[TC-FE-SESS-004] a 401 ACCOUNT_INACTIVE from /auth/me signs out with the deactivated-account notice (UI-7 QA-BL-022)', async () => {
    localStorage.setItem('authToken', 'deactivated-token');
    server.use(http.get(`${API}/auth/me`, () => fail(401, 'Your account has been deactivated', 'ACCOUNT_INACTIVE')));
    renderAuth();
    await SETTLED();
    expect(localStorage.getItem('authToken')).toBeNull();
    expect(sessionStorage.getItem('authExpiredMessage')).toBe(
      'Your account has been deactivated. Contact support if you think this is a mistake.'
    );
  });

  it('[TC-FE-SESS-005] a 5xx from /auth/me keeps the token and reports a recoverable verification error', async () => {
    localStorage.setItem('authToken', 'good-token');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    server.use(http.get(`${API}/auth/me`, () => fail(503, 'Service unavailable')));
    renderAuth();
    await SETTLED();
    expect(probe('state')).toBe('signed-out');
    expect(probe('token')).toBe('good-token');
    expect(localStorage.getItem('authToken')).toBe('good-token');
    expect(probe('error')).toBe('We could not verify your session right now. Check your connection and try again.');
    expect(sessionStorage.getItem('authExpiredMessage')).toBeNull();
  });

  it('[TC-FE-SESS-006] a network failure on /auth/me keeps the token and reports the same recoverable error', async () => {
    localStorage.setItem('authToken', 'good-token');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    server.use(http.get(`${API}/auth/me`, () => HttpResponse.error()));
    renderAuth();
    await SETTLED();
    expect(localStorage.getItem('authToken')).toBe('good-token');
    expect(probe('error')).toMatch(/could not verify your session/i);
  });

  it('[TC-FE-SESS-007] a 429 on /auth/me shows the backend rate-limit message, not "check your connection" (UI-7 QA-BL-020)', async () => {
    localStorage.setItem('authToken', 'good-token');
    server.use(
      http.get(`${API}/auth/me`, () =>
        fail(429, 'Too many requests. Please try again in 2 minutes.', 'RATE_LIMITED', { retryAfterSeconds: 120 })
      )
    );
    renderAuth();
    await SETTLED();
    expect(probe('error')).toBe('Too many requests. Please try again in 2 minutes.');
    expect(probe('error')).not.toMatch(/connection/i);
    expect(localStorage.getItem('authToken')).toBe('good-token');
  });

  it('[TC-FE-SESS-008] a bodiless 429 on /auth/me still yields a readable wait message from Retry-After', async () => {
    localStorage.setItem('authToken', 'good-token');
    server.use(http.get(`${API}/auth/me`, () => new HttpResponse(null, { status: 429, headers: { 'Retry-After': '30' } })));
    renderAuth();
    await SETTLED();
    expect(probe('error')).toBe('Too many requests. Please try again in 30 seconds.');
  });

  it('[TC-FE-SESS-009] retryAuth after a transient failure re-verifies the session and clears the error', async () => {
    localStorage.setItem('authToken', 'good-token');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let attempt = 0;
    server.use(
      http.get(`${API}/auth/me`, () => {
        attempt += 1;
        return attempt === 1 ? fail(500, 'boom') : ok(USERS.individual);
      })
    );
    const { auth } = renderAuth();
    await waitFor(() => expect(probe('error')).not.toBe('none'));
    await act(() => auth().retryAuth());
    await SIGNED_IN();
    expect(probe('error')).toBe('none');
    expect(attempt).toBe(2);
  });

  it('[TC-FE-SESS-010] a 200 body with success:false is treated as an invalid session and clears the token', async () => {
    localStorage.setItem('authToken', 'odd-token');
    server.use(http.get(`${API}/auth/me`, () => HttpResponse.json({ success: false, message: 'Invalid session' })));
    renderAuth();
    await SETTLED();
    expect(probe('state')).toBe('signed-out');
    expect(localStorage.getItem('authToken')).toBeNull();
  });

  it('[TC-FE-SESS-011] React StrictMode double-mount sends a single /auth/me request (BUG-001)', async () => {
    signedInSession({ user: USERS.individual });
    let calls = 0;
    server.use(
      http.get(`${API}/auth/me`, () => {
        calls += 1;
        return ok(USERS.individual);
      })
    );
    render(
      <StrictMode>
        <AuthProvider>
          <AuthProbe />
        </AuthProvider>
      </StrictMode>
    );
    await SIGNED_IN();
    await settle();
    expect(calls).toBe(1);
  });

  it('[TC-FE-SESS-012] useAuth outside an AuthProvider throws a clear error', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const Orphan = () => {
      useAuth();
      return null;
    };
    expect(() => render(<Orphan />)).toThrow('useAuth must be used within an AuthProvider');
  });
});

describe('AuthContext — login, register and account actions', () => {
  it('[TC-FE-SESS-013] login posts the credentials, stores the token and signs in without a second /auth/me round trip', async () => {
    let body: unknown = null;
    let meCalls = 0;
    server.use(
      http.post(`${API}/auth/login`, async ({ request }) => {
        body = await request.json();
        return ok({ token: 'token-login', user: USERS.individual });
      }),
      http.get(`${API}/auth/me`, () => {
        meCalls += 1;
        return ok(USERS.individual);
      })
    );
    const { auth } = renderAuth();
    await SETTLED();
    await act(() => auth().login('individual@qa.example.com', 'CorrectHorse1'));
    expect(body).toEqual({ email: 'individual@qa.example.com', password: 'CorrectHorse1' });
    expect(probe('state')).toBe('signed-in');
    expect(probe('token')).toBe('token-login');
    expect(localStorage.getItem('authToken')).toBe('token-login');
    await settle();
    expect(meCalls).toBe(0);
  });

  it('[TC-FE-SESS-014] a failed login rejects with the server message and code and leaves the visitor signed out', async () => {
    server.use(http.post(`${API}/auth/login`, () => fail(401, 'Invalid credentials', 'INVALID_CREDENTIALS')));
    const { auth } = renderAuth();
    await SETTLED();
    let caught: unknown = null;
    await act(async () => {
      caught = await auth()
        .login('a@qa.example.com', 'wrong-password')
        .then(
          () => null,
          (e: unknown) => e
        );
    });
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe('Invalid credentials');
    expect((caught as Error & { code?: string }).code).toBe('INVALID_CREDENTIALS');
    expect(probe('state')).toBe('signed-out');
    expect(localStorage.getItem('authToken')).toBeNull();
  });

  it('[TC-FE-SESS-015] register posts name, email, password and both consent flags and signs the new user in', async () => {
    let body: unknown = null;
    const newUser = makeUser({ id: 'u-new', name: 'New Person', email: 'new@qa.example.com', isVerified: false });
    server.use(
      http.post(`${API}/auth/register`, async ({ request }) => {
        body = await request.json();
        return ok({ token: 'token-register', user: newUser }, 201);
      })
    );
    const { auth } = renderAuth();
    await SETTLED();
    await act(() => auth().register('New Person', 'new@qa.example.com', 'Password123', true, true));
    expect(body).toEqual({
      name: 'New Person',
      email: 'new@qa.example.com',
      password: 'Password123',
      acceptedTerms: true,
      acceptedPrivacyPolicy: true,
    });
    expect(probe('user')).toBe('new@qa.example.com');
    expect(localStorage.getItem('authToken')).toBe('token-register');
  });

  it('[TC-FE-SESS-016] a failed or rate-limited register rejects with the server or rate-limit message', async () => {
    server.use(http.post(`${API}/auth/register`, () => fail(409, 'User already exists with this email')));
    const { auth } = renderAuth();
    await SETTLED();
    await expect(auth().register('A', 'dupe@qa.example.com', 'Password123', true, true)).rejects.toThrow(
      'User already exists with this email'
    );
    server.use(http.post(`${API}/auth/register`, () => HttpResponse.json({ retryAfterSeconds: 600 }, { status: 429 })));
    await expect(auth().register('A', 'dupe@qa.example.com', 'Password123', true, true)).rejects.toThrow(
      'Too many requests. Please try again in 10 minutes.'
    );
    expect(localStorage.getItem('authToken')).toBeNull();
  });

  it('[TC-FE-SESS-017] logout clears local state at once and revokes the old token with POST /auth/logout', async () => {
    const { token } = signedInSession({ user: USERS.individual });
    const revoked: (string | null)[] = [];
    server.use(
      http.post(`${API}/auth/logout`, ({ request }) => {
        revoked.push(bearerOf(request));
        return ok({});
      })
    );
    const { auth } = renderAuth();
    await SIGNED_IN();
    await act(() => auth().logout());
    expect(probe('state')).toBe('signed-out');
    expect(localStorage.getItem('authToken')).toBeNull();
    expect(revoked).toEqual([token]);
  });

  it('[TC-FE-SESS-018] logout still signs out locally when the revoke call fails', async () => {
    signedInSession({ user: USERS.individual });
    server.use(http.post(`${API}/auth/logout`, () => fail(500, 'down')));
    const { auth } = renderAuth();
    await SIGNED_IN();
    await act(() => auth().logout());
    expect(probe('state')).toBe('signed-out');
    expect(localStorage.getItem('authToken')).toBeNull();
  });

  it('[TC-FE-SESS-019] logoutAll calls POST /auth/logout-all with the current bearer, then signs out', async () => {
    const { token } = signedInSession({ user: USERS.individual });
    const seen: (string | null)[] = [];
    server.use(
      http.post(`${API}/auth/logout-all`, ({ request }) => {
        seen.push(bearerOf(request));
        return ok({});
      })
    );
    const { auth } = renderAuth();
    await SIGNED_IN();
    await act(() => auth().logoutAll());
    expect(seen).toEqual([token]);
    expect(probe('state')).toBe('signed-out');
    expect(localStorage.getItem('authToken')).toBeNull();
  });

  it('[TC-FE-SESS-020] logoutAll failure keeps this device signed in and rejects so the caller can show the error', async () => {
    const { token } = signedInSession({ user: USERS.individual });
    server.use(http.post(`${API}/auth/logout-all`, () => fail(500, 'Could not revoke sessions')));
    const { auth } = renderAuth();
    await SIGNED_IN();
    let rejected = false;
    await act(async () => {
      await auth()
        .logoutAll()
        .catch(() => {
          rejected = true;
        });
    });
    expect(rejected).toBe(true);
    expect(probe('state')).toBe('signed-in');
    expect(localStorage.getItem('authToken')).toBe(token);
  });

  it('[TC-FE-SESS-021] refreshUser re-reads /auth/me so a newly verified email is reflected without reload', async () => {
    const unverified = makeUser({ id: 'u-1', email: 'fresh@qa.example.com', isVerified: false });
    signedInSession({ user: unverified, token: 'tok-fresh' });
    let verified = false;
    server.use(http.get(`${API}/auth/me`, () => ok({ ...unverified, isVerified: verified })));
    const { auth } = renderAuth();
    await SIGNED_IN();
    expect(auth().user?.isVerified).toBe(false);
    verified = true;
    await act(() => auth().refreshUser());
    expect(auth().user?.isVerified).toBe(true);
  });

  it('[TC-FE-SESS-022] isAdmin is true only for the platform admin role, never for organization owners', async () => {
    signedInSession({ user: USERS.superAdmin });
    const first = renderAuth();
    await SIGNED_IN();
    expect(probe('admin')).toBe('true');
    first.unmount();
    signedInSession({ user: USERS.companyOwner });
    renderAuth();
    await SIGNED_IN();
    expect(probe('admin')).toBe('false');
  });

  it('[TC-FE-SESS-023] loginWithToken adopts an already-issued token and user (owner activation) and signs in immediately', async () => {
    server.use(http.get(`${API}/auth/me`, ({ request }) => (bearerOf(request) === 'activation-token' ? ok(USERS.companyOwner) : fail(401, 'no'))));
    const { auth } = renderAuth();
    await SETTLED();
    act(() => auth().loginWithToken('activation-token', USERS.companyOwner));
    expect(probe('state')).toBe('signed-in');
    expect(probe('user')).toBe(USERS.companyOwner.email);
    expect(localStorage.getItem('authToken')).toBe('activation-token');
    await settle();
    expect(probe('state')).toBe('signed-in');
  });
});
