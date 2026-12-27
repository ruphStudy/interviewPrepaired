import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { Route } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import LoginPage from '../../pages/LoginPage';
import { API, fail, guestSession, ok, server, USERS } from '../../test/fakeBackend';
import { currentLocation, renderWithProviders } from '../../test/render';
import { deferred } from './helpers';

const extraRoutes = (
  <>
    <Route path="/dashboard" element={<p>Dashboard landing</p>} />
    <Route path="/register" element={<p>Register landing</p>} />
    <Route path="/forgot-password" element={<p>Forgot landing</p>} />
  </>
);
const renderLogin = () => renderWithProviders(<LoginPage />, { path: '/login', route: '/login', extraRoutes });

const emailInput = () => screen.getByLabelText('Email Address');
const passwordInput = () => screen.getByLabelText('Password');
const submit = () => screen.getByRole('button', { name: /sign in/i });

function captureLogin(response: () => Response | Promise<Response>) {
  const bodies: unknown[] = [];
  server.use(
    http.post(`${API}/auth/login`, async ({ request }) => {
      bodies.push(await request.json());
      return response();
    })
  );
  return bodies;
}

describe('LoginPage', () => {
  it('[TC-FE-AUTH-001] signs in with valid credentials: posts email and password, stores the token and lands on /dashboard', async () => {
    guestSession();
    const bodies = captureLogin(() => ok({ token: 'tok-login', user: USERS.individual }));
    const { user } = renderLogin();
    await user.type(emailInput(), 'individual@qa.example.com');
    await user.type(passwordInput(), 'CorrectHorse1');
    await user.click(submit());
    await waitFor(() => expect(currentLocation()).toBe('/dashboard'));
    expect(bodies).toEqual([{ email: 'individual@qa.example.com', password: 'CorrectHorse1' }]);
    expect(localStorage.getItem('authToken')).toBe('tok-login');
  });

  it('[TC-FE-AUTH-002] invalid credentials show the server\'s generic message, keep the visitor on /login and store no token', async () => {
    guestSession();
    captureLogin(() => fail(401, 'Invalid credentials'));
    const { user } = renderLogin();
    await user.type(emailInput(), 'nobody@qa.example.com');
    await user.type(passwordInput(), 'wrong-pass');
    await user.click(submit());
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid credentials');
    expect(currentLocation()).toBe('/login');
    expect(localStorage.getItem('authToken')).toBeNull();
    // The entered email is kept so the user can correct the password.
    expect(emailInput()).toHaveValue('nobody@qa.example.com');
    expect(submit()).toBeEnabled();
  });

  it('[TC-FE-AUTH-003] a 429 TOO_MANY_LOGIN_ATTEMPTS shows the backend lock-out message with the wait time', async () => {
    guestSession();
    captureLogin(() =>
      fail(429, 'Too many login attempts. Please try again in 15 minutes.', 'TOO_MANY_LOGIN_ATTEMPTS', { retryAfterSeconds: 900 })
    );
    const { user } = renderLogin();
    await user.type(emailInput(), 'individual@qa.example.com');
    await user.type(passwordInput(), 'Password123');
    await user.click(submit());
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many login attempts. Please try again in 15 minutes.');
    expect(currentLocation()).toBe('/login');
  });

  it('[TC-FE-AUTH-004] a proxy 429 without a JSON body still shows a readable wait message (never "status code 429")', async () => {
    guestSession();
    captureLogin(() => new HttpResponse('Too Many Requests', { status: 429, headers: { 'Retry-After': '120' } }));
    const { user } = renderLogin();
    await user.type(emailInput(), 'individual@qa.example.com');
    await user.type(passwordInput(), 'Password123');
    await user.click(submit());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Too many requests. Please try again in 2 minutes.');
    expect(alert).not.toHaveTextContent(/status code/i);
  });

  it('[TC-FE-AUTH-005] a deactivated account at sign-in sees the server reason (ACCOUNT_INACTIVE)', async () => {
    guestSession();
    captureLogin(() => fail(401, 'Your account has been deactivated', 'ACCOUNT_INACTIVE'));
    const { user } = renderLogin();
    await user.type(emailInput(), 'gone@qa.example.com');
    await user.type(passwordInput(), 'Password123');
    await user.click(submit());
    expect(await screen.findByRole('alert')).toHaveTextContent('Your account has been deactivated');
  });

  it('[TC-FE-AUTH-006] a network failure shows an error and keeps the form usable', async () => {
    guestSession();
    captureLogin(() => HttpResponse.error());
    const { user } = renderLogin();
    await user.type(emailInput(), 'individual@qa.example.com');
    await user.type(passwordInput(), 'Password123');
    await user.click(submit());
    const alert = await screen.findByRole('alert');
    expect(alert.textContent?.trim().length).toBeGreaterThan(0);
    expect(currentLocation()).toBe('/login');
    expect(submit()).toBeEnabled();
  });

  it('[TC-FE-AUTH-007] while signing in the button is disabled and reads "Signing in..." so a double click sends one request', async () => {
    guestSession();
    const release = deferred();
    const bodies = captureLogin(async () => {
      await release.promise;
      return ok({ token: 'tok-slow', user: USERS.individual });
    });
    const { user } = renderLogin();
    await user.type(emailInput(), 'individual@qa.example.com');
    await user.type(passwordInput(), 'Password123');
    await user.click(submit());
    const busy = await screen.findByRole('button', { name: 'Signing in...' });
    expect(busy).toBeDisabled();
    await user.click(busy);
    release.resolve();
    await waitFor(() => expect(currentLocation()).toBe('/dashboard'));
    expect(bodies).toHaveLength(1);
  });

  it('[TC-FE-AUTH-008] empty email or password blocks submission (required fields) and sends no request', async () => {
    guestSession();
    const bodies = captureLogin(() => ok({ token: 't', user: USERS.individual }));
    const { user } = renderLogin();
    expect(emailInput()).toBeRequired();
    expect(passwordInput()).toBeRequired();
    await user.click(submit());
    expect(emailInput()).toBeInvalid();
    await user.type(emailInput(), 'individual@qa.example.com');
    await user.click(submit());
    expect(passwordInput()).toBeInvalid();
    expect(bodies).toHaveLength(0);
    expect(currentLocation()).toBe('/login');
  });

  it('[TC-FE-AUTH-009] a malformed email address is rejected before any request is sent', async () => {
    guestSession();
    const bodies = captureLogin(() => ok({ token: 't', user: USERS.individual }));
    const { user } = renderLogin();
    await user.type(emailInput(), 'not-an-email');
    await user.type(passwordInput(), 'Password123');
    await user.click(submit());
    expect(emailInput()).toBeInvalid();
    expect(bodies).toHaveLength(0);
  });

  it('[TC-FE-AUTH-010] the "session expired" notice from a sign-out is shown once on /login and not again after a remount', async () => {
    guestSession();
    sessionStorage.setItem('authExpiredMessage', 'Your session has expired. Please sign in again.');
    const first = renderLogin();
    expect(await screen.findByRole('status')).toHaveTextContent('Your session has expired. Please sign in again.');
    expect(sessionStorage.getItem('authExpiredMessage')).toBeNull();
    first.unmount();
    renderLogin();
    await screen.findByRole('heading', { name: 'Welcome back' });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('[TC-FE-AUTH-011] the deactivated-account notice is shown on /login (UI-7 QA-BL-022)', async () => {
    guestSession();
    sessionStorage.setItem('authExpiredMessage', 'Your account has been deactivated. Contact support if you think this is a mistake.');
    renderLogin();
    expect(await screen.findByRole('status')).toHaveTextContent('Your account has been deactivated.');
  });

  it('[TC-FE-AUTH-012] submitting clears a previous notice and a previous error; a later success navigates', async () => {
    guestSession();
    sessionStorage.setItem('authExpiredMessage', 'Your session has expired. Please sign in again.');
    let attempt = 0;
    captureLogin(() => {
      attempt += 1;
      return attempt === 1 ? fail(401, 'Invalid credentials') : ok({ token: 'tok-2', user: USERS.individual });
    });
    const { user } = renderLogin();
    expect(await screen.findByRole('status')).toBeInTheDocument();
    await user.type(emailInput(), 'individual@qa.example.com');
    await user.type(passwordInput(), 'wrong');
    await user.click(submit());
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid credentials');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    await user.clear(passwordInput());
    await user.type(passwordInput(), 'CorrectHorse1');
    await user.click(submit());
    await waitFor(() => expect(currentLocation()).toBe('/dashboard'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('[TC-FE-AUTH-013] "Forgot password?" and "Sign up" links lead to password recovery and registration', async () => {
    guestSession();
    const { user, unmount } = renderLogin();
    await user.click(screen.getByRole('link', { name: 'Forgot password?' }));
    expect(currentLocation()).toBe('/forgot-password');
    unmount();
    const second = renderLogin();
    await second.user.click(screen.getByRole('link', { name: 'Sign up' }));
    expect(currentLocation()).toBe('/register');
  });

  it('[TC-FE-AUTH-014] the password field masks input and both fields carry sign-in autocomplete hints', () => {
    guestSession();
    renderLogin();
    expect(passwordInput()).toHaveAttribute('type', 'password');
    expect(passwordInput()).toHaveAttribute('autocomplete', 'current-password');
    expect(emailInput()).toHaveAttribute('type', 'email');
    expect(emailInput()).toHaveAttribute('autocomplete', 'email');
  });
});
