/**
 * Routing and guards through the real <App/>: ProtectedRoute (incl. adminOnly),
 * GuestRoute, the '/' redirect and the catch-all 404.
 */
import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { API, fail, guestSession, ok, server, SESSIONS, USERS } from '../../test/fakeBackend';
import { renderApp } from '../../test/render';
import { deferred } from './helpers';

const path = () => window.location.pathname;
const headerTitle = async (title: string) => {
  const banner = await screen.findByRole('banner');
  await waitFor(() => expect(within(banner).getByRole('heading', { level: 1 })).toHaveTextContent(title));
};
const quietConsole = () => vi.spyOn(console, 'error').mockImplementation(() => undefined);

describe('ProtectedRoute', () => {
  it('[TC-FE-SESS-050] a guest opening a protected page is redirected to /login', async () => {
    guestSession();
    renderApp('/history');
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(path()).toBe('/login');
  });

  it('[TC-FE-SESS-051] every protected area (personal, organization, institute, employer, student, candidate, admin) redirects a guest to /login', async () => {
    guestSession();
    const protectedPaths = [
      '/dashboard',
      '/setup',
      '/profile',
      '/settings',
      '/account',
      '/billing/history',
      '/organizations/new',
      '/organizations/org-company/members',
      '/organizations/org-institute/institute/batches',
      '/organizations/org-company/employer/jobs',
      '/student/assignments',
      '/candidate-portal',
      '/admin',
      '/admin/organizations',
    ];
    for (const p of protectedPaths) {
      const view = renderApp(p);
      await screen.findByRole('heading', { name: 'Welcome back' });
      expect(path()).toBe('/login');
      view.unmount();
    }
  });

  it('[TC-FE-SESS-052] shows an accessible "Loading..." status while the initial session check runs, then the page', async () => {
    SESSIONS.INDIVIDUAL_USER();
    const release = deferred();
    server.use(
      http.get(`${API}/auth/me`, async () => {
        await release.promise;
        return ok(USERS.individual);
      })
    );
    renderApp('/profile');
    expect(screen.getByRole('status')).toHaveTextContent('Loading...');
    release.resolve();
    await headerTitle('Profile');
    expect(screen.queryByText('Loading...')).not.toBeInTheDocument();
  });

  it('[TC-FE-SESS-053] a 5xx during the session check keeps the token and shows "We couldn\'t verify your session" with a working Try Again', async () => {
    quietConsole();
    SESSIONS.INDIVIDUAL_USER();
    let attempt = 0;
    server.use(
      http.get(`${API}/auth/me`, () => {
        attempt += 1;
        return attempt === 1 ? fail(502, 'Bad gateway') : ok(USERS.individual);
      })
    );
    const { user } = renderApp('/profile');
    expect(await screen.findByRole('heading', { name: "We couldn't verify your session" })).toBeInTheDocument();
    expect(screen.getByText('We could not verify your session right now. Check your connection and try again.')).toBeInTheDocument();
    expect(path()).toBe('/profile');
    expect(localStorage.getItem('authToken')).not.toBeNull();
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    await headerTitle('Profile');
    expect(attempt).toBe(2);
    expect(path()).toBe('/profile');
  });

  it('[TC-FE-SESS-054] a network failure during the session check shows the same recoverable screen (no sign-out)', async () => {
    quietConsole();
    SESSIONS.INDIVIDUAL_USER();
    server.use(http.get(`${API}/auth/me`, () => HttpResponse.error()));
    renderApp('/history');
    expect(await screen.findByRole('heading', { name: "We couldn't verify your session" })).toBeInTheDocument();
    expect(path()).toBe('/history');
    expect(localStorage.getItem('authToken')).not.toBeNull();
  });

  it('[TC-FE-SESS-055] a 429 during the session check shows the rate-limit message on the recoverable screen (UI-7 QA-BL-020)', async () => {
    SESSIONS.INDIVIDUAL_USER();
    server.use(
      http.get(`${API}/auth/me`, () =>
        fail(429, 'Too many requests. Please try again in 45 seconds.', 'RATE_LIMITED', { retryAfterSeconds: 45 })
      )
    );
    renderApp('/profile');
    expect(await screen.findByRole('heading', { name: "We couldn't verify your session" })).toBeInTheDocument();
    expect(screen.getByText('Too many requests. Please try again in 45 seconds.')).toBeInTheDocument();
    expect(screen.queryByText(/check your connection/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try Again' })).toBeEnabled();
  });

  it('[TC-FE-SESS-056] a deactivated account (401 ACCOUNT_INACTIVE) at startup lands on /login with the deactivated notice', async () => {
    localStorage.setItem('authToken', 'tok-deactivated');
    server.use(http.get(`${API}/auth/me`, () => fail(401, 'Your account has been deactivated', 'ACCOUNT_INACTIVE')));
    renderApp('/dashboard');
    await screen.findByRole('heading', { name: 'Welcome back' });
    expect(screen.getByRole('status')).toHaveTextContent(
      'Your account has been deactivated. Contact support if you think this is a mistake.'
    );
    expect(path()).toBe('/login');
  });

  it('[TC-FE-SESS-057] signing in from /login through the real app lands on /dashboard inside the authenticated shell', async () => {
    guestSession();
    server.use(http.post(`${API}/auth/login`, () => ok({ token: 'tok-app', user: USERS.individual })));
    const { user } = renderApp('/login');
    await user.type(await screen.findByLabelText('Email Address'), USERS.individual.email);
    await user.type(screen.getByLabelText('Password'), 'Password123');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await headerTitle('Dashboard');
    expect(path()).toBe('/dashboard');
  });

  it('[TC-FE-SESS-058] logging out from the header menu clears the session and returns to /login; Back navigation to a protected page is blocked', async () => {
    SESSIONS.INDIVIDUAL_USER();
    const logouts: string[] = [];
    server.use(
      http.post(`${API}/auth/logout`, ({ request }) => {
        logouts.push(request.headers.get('authorization') ?? '');
        return ok({});
      })
    );
    const { user } = renderApp('/profile');
    await headerTitle('Profile');
    await user.click(within(screen.getByRole('banner')).getByRole('button', { name: /Indu Individual/ }));
    await user.click(screen.getByRole('button', { name: 'Logout' }));
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(path()).toBe('/login');
    expect(localStorage.getItem('authToken')).toBeNull();
    expect(logouts).toEqual(['Bearer qa-token-u-individual']);
    window.history.pushState({}, '', '/profile');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await waitFor(() => expect(path()).toBe('/login'));
  });
});

describe('ProtectedRoute adminOnly (M17)', () => {
  it('[TC-FE-SESS-060] SUPER_ADMIN can open /admin', async () => {
    quietConsole();
    SESSIONS.SUPER_ADMIN();
    renderApp('/admin');
    await headerTitle('Admin Dashboard');
    expect(path()).toBe('/admin');
  });

  it('[TC-FE-SESS-061] SUPER_ADMIN can open /admin/organizations (header "Organizations", UI-7 QA-BL-028)', async () => {
    quietConsole();
    SESSIONS.SUPER_ADMIN();
    renderApp('/admin/organizations');
    await headerTitle('Organizations');
    expect(path()).toBe('/admin/organizations');
  });

  it.each([
    ['TC-FE-SESS-062', 'INDIVIDUAL_USER'],
    ['TC-FE-SESS-063', 'COMPANY_OWNER'],
    ['TC-FE-SESS-064', 'INSTITUTE_OWNER'],
    ['TC-FE-SESS-065', 'RECRUITER'],
    ['TC-FE-SESS-066', 'STUDENT'],
  ] as const)('[%s] %s (not a platform admin) opening /admin or /admin/organizations is redirected to /setup', async (_id, role) => {
    quietConsole();
    SESSIONS[role]();
    const first = renderApp('/admin');
    await headerTitle('New Interview');
    expect(path()).toBe('/setup');
    first.unmount();
    renderApp('/admin/organizations');
    await headerTitle('New Interview');
    expect(path()).toBe('/setup');
  });

  it('[TC-FE-SESS-067] a guest opening /admin goes to /login (not /setup)', async () => {
    guestSession();
    renderApp('/admin');
    await screen.findByRole('heading', { name: 'Welcome back' });
    expect(path()).toBe('/login');
  });
});

describe('GuestRoute (UI-7 QA-BL-025)', () => {
  it('[TC-FE-SESS-070] a signed-in user opening /login is sent to /dashboard', async () => {
    quietConsole();
    SESSIONS.INDIVIDUAL_USER();
    renderApp('/login');
    await headerTitle('Dashboard');
    expect(path()).toBe('/dashboard');
    expect(screen.queryByRole('heading', { name: 'Welcome back' })).not.toBeInTheDocument();
  });

  it('[TC-FE-SESS-071] a signed-in user opening /register is sent to /dashboard', async () => {
    quietConsole();
    SESSIONS.COMPANY_OWNER();
    renderApp('/register');
    await headerTitle('Dashboard');
    expect(path()).toBe('/dashboard');
    expect(screen.queryByRole('heading', { name: 'Create your account' })).not.toBeInTheDocument();
  });

  it('[TC-FE-SESS-072] a stale stored token never blocks signing in: /login renders and the dead token is cleared', async () => {
    localStorage.setItem('authToken', 'tok-dead');
    server.use(http.get(`${API}/auth/me`, () => fail(401, 'expired', 'AUTH_SESSION_EXPIRED')));
    renderApp('/login');
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    await waitFor(() => expect(localStorage.getItem('authToken')).toBeNull());
    expect(path()).toBe('/login');
  });

  it('[TC-FE-SESS-073] while the session check is still running /login shows the form (no redirect yet)', async () => {
    SESSIONS.INDIVIDUAL_USER();
    const release = deferred();
    server.use(
      http.get(`${API}/auth/me`, async () => {
        await release.promise;
        return ok(USERS.individual);
      })
    );
    renderApp('/login');
    expect(screen.getByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(path()).toBe('/login');
    quietConsole();
    release.resolve();
    await waitFor(() => expect(path()).toBe('/dashboard'));
  });
});

describe('Root redirect and 404 (UI-7 QA-BL-010)', () => {
  it('[TC-FE-NAV-001] "/" sends a guest to /login (via /dashboard)', async () => {
    guestSession();
    renderApp('/');
    await screen.findByRole('heading', { name: 'Welcome back' });
    expect(path()).toBe('/login');
  });

  it('[TC-FE-NAV-002] "/" sends a signed-in user to /dashboard', async () => {
    quietConsole();
    SESSIONS.INDIVIDUAL_USER();
    renderApp('/');
    await headerTitle('Dashboard');
    expect(path()).toBe('/dashboard');
  });

  it('[TC-FE-NAV-003] an unknown URL shows "Page not found" with a "Go to sign in" action for a guest', async () => {
    guestSession();
    const { user } = renderApp('/this/does/not-exist');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByText('Error 404')).toBeInTheDocument();
    expect(path()).toBe('/this/does/not-exist');
    const action = screen.getByRole('link', { name: 'Go to sign in' });
    expect(action).toHaveAttribute('href', '/login');
    await user.click(action);
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
  });

  it('[TC-FE-NAV-004] an unknown URL shows "Back to dashboard" for a signed-in user and it returns to /dashboard', async () => {
    quietConsole();
    SESSIONS.INDIVIDUAL_USER();
    const { user } = renderApp('/organizations/org-company/no-such-page');
    const back = await screen.findByRole('link', { name: 'Back to dashboard' });
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(back).toHaveAttribute('href', '/dashboard');
    await user.click(back);
    await headerTitle('Dashboard');
    expect(path()).toBe('/dashboard');
  });

  it('[TC-FE-NAV-005] near-miss URLs (trailing segment on a public route, missing token) are 404s, not blank screens', async () => {
    guestSession();
    for (const p of ['/reset-password', '/verify-email', '/login/extra', '/adminx']) {
      const view = renderApp(p);
      expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
      view.unmount();
    }
  });
});
