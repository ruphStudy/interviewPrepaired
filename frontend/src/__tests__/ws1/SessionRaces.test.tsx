/**
 * BUG-001 session race regressions (catalog TC-AUTH-RACE-001..004), previously
 * verified only with a scripted headless-Chrome harness in Phase 0. Each
 * holds an older session's response in flight while a newer session is
 * established, then releases it.
 */
import { describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import { http } from 'msw';
import { API, bearerOf, fail, ok, server, signedInSession, makeUser } from '../../test/fakeBackend';
import organizationApi from '../../api/organizationApi';
import { renderApp } from '../../test/render';
import { deferred, probe, renderAuth, settle } from './helpers';

const USER_A = makeUser({ id: 'u-a', name: 'Alice Account', email: 'alice@qa.example.com' });
const USER_B = makeUser({ id: 'u-b', name: 'Bob Account', email: 'bob@qa.example.com' });

describe('Session races (BUG-001)', () => {
  it('[TC-AUTH-RACE-001] a stale /auth/me 401 from an earlier session does not log out a newer session', async () => {
    localStorage.setItem('authToken', 'token-a');
    const release = deferred();
    const requested = deferred();
    server.use(
      http.get(`${API}/auth/me`, async ({ request }) => {
        if (bearerOf(request) === 'token-a') {
          requested.resolve();
          await release.promise;
          return fail(401, 'Your session has expired.', 'AUTH_SESSION_EXPIRED');
        }
        return ok(USER_B);
      }),
      http.post(`${API}/auth/login`, () => ok({ token: 'token-b', user: USER_B }))
    );
    const { auth } = renderAuth();
    await requested.promise;
    await act(() => auth().login(USER_B.email, 'Password123'));
    expect(probe('user')).toBe(USER_B.email);

    release.resolve();
    await settle(80);

    expect(probe('state')).toBe('signed-in');
    expect(probe('user')).toBe(USER_B.email);
    expect(probe('token')).toBe('token-b');
    expect(localStorage.getItem('authToken')).toBe('token-b');
    expect(sessionStorage.getItem('authExpiredMessage')).toBeNull();
  });

  it('[TC-AUTH-RACE-002] a stale success for user A does not replace a newer sign-in as user B', async () => {
    localStorage.setItem('authToken', 'token-a');
    const release = deferred();
    const requested = deferred();
    server.use(
      http.get(`${API}/auth/me`, async ({ request }) => {
        if (bearerOf(request) === 'token-a') {
          requested.resolve();
          await release.promise;
          return ok(USER_A);
        }
        return ok(USER_B);
      }),
      http.post(`${API}/auth/login`, () => ok({ token: 'token-b', user: USER_B }))
    );
    const { auth } = renderAuth();
    await requested.promise;
    await act(() => auth().login(USER_B.email, 'Password123'));

    release.resolve();
    await settle(80);

    expect(probe('user')).toBe(USER_B.email);
    expect(probe('token')).toBe('token-b');
    expect(auth().user?.name).toBe('Bob Account');
  });

  it('[TC-AUTH-RACE-003] a stale interceptor 401 after logout and re-login does not log out the new session', async () => {
    signedInSession({ user: USER_A, token: 'token-a' });
    const release = deferred();
    const requested = deferred();
    server.use(
      http.get(`${API}/organizations`, async ({ request }) => {
        if (bearerOf(request) === 'token-a') {
          requested.resolve();
          await release.promise;
          return fail(401, 'Your session has expired.', 'AUTH_SESSION_EXPIRED');
        }
        return ok({ organizations: [], pagination: { page: 1, limit: 100, total: 0, pages: 1 } });
      }),
      http.post(`${API}/auth/login`, () => ok({ token: 'token-b', user: USER_B }))
    );
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { auth } = renderAuth();
    await waitFor(() => expect(probe('user')).toBe(USER_A.email));

    // A request from session A is in flight (real api client, real interceptors).
    const inFlight = organizationApi.listMyOrganizations({ limit: 100 }).catch((e: unknown) => e);
    await requested.promise;

    await act(() => auth().logout());
    await act(() => auth().login(USER_B.email, 'Password123'));
    expect(localStorage.getItem('authToken')).toBe('token-b');

    release.resolve();
    const outcome = await inFlight;
    await settle();

    expect(outcome).toBeInstanceOf(Error);
    expect(localStorage.getItem('authToken')).toBe('token-b');
    expect(probe('state')).toBe('signed-in');
    expect(probe('user')).toBe(USER_B.email);
    expect(sessionStorage.getItem('authExpiredMessage')).toBeNull();
    // No redirect to /login was attempted for the stale 401.
    expect(consoleError.mock.calls.some((args) => String(args[0]).includes('Not implemented: navigation'))).toBe(false);
  });

  it('[TC-AUTH-RACE-004] a genuine 401 (invalid or revoked session) still signs the user out with a notice', async () => {
    localStorage.setItem('authToken', 'revoked-token');
    server.use(http.get(`${API}/auth/me`, () => fail(401, 'Your session has expired.', 'AUTH_SESSION_EXPIRED')));
    renderApp('/profile');
    expect(await screen.findByRole('heading', { name: /welcome back/i })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/login');
    expect(await screen.findByRole('status')).toHaveTextContent('Your session has expired. Please sign in again.');
    expect(localStorage.getItem('authToken')).toBeNull();
    // The notice is consumed: it is shown once only.
    expect(sessionStorage.getItem('authExpiredMessage')).toBeNull();
  });
});
