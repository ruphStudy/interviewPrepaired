import { describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import { Route } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import ForgotPasswordPage from '../../pages/ForgotPasswordPage';
import ResetPasswordPage from '../../pages/ResetPasswordPage';
import { API, fail, guestSession, ok, server } from '../../test/fakeBackend';
import { currentLocation, renderWithProviders } from '../../test/render';
import { deferred } from './helpers';

const loginRoute = <Route path="/login" element={<p>Login landing</p>} />;
const GENERIC = 'If an account exists for this email, password reset instructions have been sent.';

describe('ForgotPasswordPage', () => {
  function setup(response: () => Response | Promise<Response> = () => ok({})) {
    guestSession();
    const bodies: unknown[] = [];
    server.use(
      http.post(`${API}/auth/forgot-password`, async ({ request }) => {
        bodies.push(await request.json());
        return response();
      })
    );
    return { ...renderWithProviders(<ForgotPasswordPage />, { path: '/forgot-password', route: '/forgot-password', extraRoutes: loginRoute }), bodies };
  }

  it('[TC-FE-AUTH-040] submitting an email posts it and shows the same generic confirmation (no account enumeration)', async () => {
    const { user, bodies } = setup();
    await user.type(screen.getByLabelText('Email Address'), 'someone@qa.example.com');
    await user.click(screen.getByRole('button', { name: 'Send Reset Instructions' }));
    expect(await screen.findByRole('status')).toHaveTextContent(GENERIC);
    expect(bodies).toEqual([{ email: 'someone@qa.example.com' }]);
    // The form is replaced, so the request cannot be resent by accident.
    expect(screen.queryByLabelText('Email Address')).not.toBeInTheDocument();
  });

  it('[TC-FE-AUTH-041] an unknown email gets the identical confirmation as a known one', async () => {
    const { user } = setup(() => ok({}, 200));
    await user.type(screen.getByLabelText('Email Address'), 'not-registered@qa.example.com');
    await user.click(screen.getByRole('button', { name: 'Send Reset Instructions' }));
    expect(await screen.findByRole('status')).toHaveTextContent(GENERIC);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('[TC-FE-AUTH-042] a 429 shows the server rate-limit message and keeps the form', async () => {
    const { user } = setup(() =>
      fail(429, 'Too many password reset requests. Please try again in 1 hour.', 'RATE_LIMITED', { retryAfterSeconds: 3600 })
    );
    await user.type(screen.getByLabelText('Email Address'), 'someone@qa.example.com');
    await user.click(screen.getByRole('button', { name: 'Send Reset Instructions' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many password reset requests. Please try again in 1 hour.');
    expect(screen.getByLabelText('Email Address')).toHaveValue('someone@qa.example.com');
  });

  it('[TC-FE-AUTH-043] a network failure shows a fallback error message', async () => {
    const { user } = setup(() => HttpResponse.error());
    await user.type(screen.getByLabelText('Email Address'), 'someone@qa.example.com');
    await user.click(screen.getByRole('button', { name: 'Send Reset Instructions' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong. Please try again.');
  });

  it('[TC-FE-AUTH-044] the button shows "Sending..." and is disabled while the request runs; empty and malformed emails are blocked', async () => {
    const release = deferred();
    const { user, bodies } = setup(async () => {
      await release.promise;
      return ok({});
    });
    const email = screen.getByLabelText('Email Address');
    await user.click(screen.getByRole('button', { name: 'Send Reset Instructions' }));
    expect(email).toBeInvalid();
    await user.type(email, 'bad-email');
    await user.click(screen.getByRole('button', { name: 'Send Reset Instructions' }));
    expect(email).toBeInvalid();
    expect(bodies).toHaveLength(0);
    await user.clear(email);
    await user.type(email, 'someone@qa.example.com');
    await user.click(screen.getByRole('button', { name: 'Send Reset Instructions' }));
    expect(await screen.findByRole('button', { name: 'Sending...' })).toBeDisabled();
    release.resolve();
    expect(await screen.findByRole('status')).toHaveTextContent(GENERIC);
  });

  it('[TC-FE-AUTH-045] "Back to sign in" goes to /login', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('link', { name: 'Back to sign in' }));
    expect(currentLocation()).toBe('/login');
  });
});

describe('ResetPasswordPage', () => {
  function setup(token = 'reset-token-123', response: () => Response | Promise<Response> = () => ok({ wasFirstActivation: false })) {
    guestSession();
    const calls: { token: string; body: unknown }[] = [];
    server.use(
      http.put(`${API}/auth/reset-password/:token`, async ({ request, params }) => {
        calls.push({ token: String(params.token), body: await request.json() });
        return response();
      })
    );
    return {
      ...renderWithProviders(<ResetPasswordPage />, { path: `/reset-password/${token}`, route: '/reset-password/:token', extraRoutes: loginRoute }),
      calls,
    };
  }
  const newPassword = () => screen.getByLabelText('New Password');
  const confirm = () => screen.getByLabelText('Confirm New Password');
  const resetButton = () => screen.getByRole('button', { name: /reset password|resetting/i });

  it('[TC-FE-AUTH-050] resets with the token from the URL, confirms success and redirects to /login after 2.5 s without auto sign-in', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { user, calls } = setup('tok-abc');
    await user.type(newPassword(), 'NewPassword1');
    await user.type(confirm(), 'NewPassword1');
    await user.click(resetButton());
    expect(await screen.findByRole('status')).toHaveTextContent('Your password has been reset successfully. Redirecting you to sign in...');
    expect(calls).toEqual([{ token: 'tok-abc', body: { password: 'NewPassword1' } }]);
    expect(screen.getByRole('heading', { name: 'Reset your password' })).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(currentLocation()).toBe('/reset-password/tok-abc');
    act(() => {
      vi.advanceTimersByTime(600);
    });
    await waitFor(() => expect(currentLocation()).toBe('/login'));
    expect(localStorage.getItem('authToken')).toBeNull();
  });

  it('[TC-FE-AUTH-051] a first-time account activation (wasFirstActivation) shows the activation wording', async () => {
    const { user } = setup('tok-activate', () => ok({ wasFirstActivation: true }));
    await user.type(newPassword(), 'NewPassword1');
    await user.type(confirm(), 'NewPassword1');
    await user.click(resetButton());
    expect(await screen.findByRole('status')).toHaveTextContent('Your account is now active. Redirecting you to sign in...');
    expect(screen.getByRole('heading', { name: 'Activate your account' })).toBeInTheDocument();
  });

  it('[TC-FE-AUTH-052] a password shorter than 8 characters is rejected locally (7 rejected, 8 accepted)', async () => {
    const { user, calls } = setup();
    await user.type(newPassword(), 'Short12');
    await user.type(confirm(), 'Short12');
    await user.click(resetButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('Password must be at least 8 characters');
    expect(calls).toHaveLength(0);
    await user.type(newPassword(), '3');
    await user.type(confirm(), '3');
    await user.click(resetButton());
    expect(await screen.findByRole('status')).toBeInTheDocument();
    expect(calls).toHaveLength(1);
  });

  it('[TC-FE-AUTH-053] mismatched passwords are rejected locally', async () => {
    const { user, calls } = setup();
    await user.type(newPassword(), 'NewPassword1');
    await user.type(confirm(), 'NewPassword2');
    await user.click(resetButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('Passwords do not match');
    expect(calls).toHaveLength(0);
  });

  it('[TC-FE-AUTH-054] an invalid or expired token shows the server message and does not redirect', async () => {
    const { user } = setup('tok-expired', () => fail(400, 'Invalid or expired reset token', 'PASSWORD_RESET_INVALID'));
    await user.type(newPassword(), 'NewPassword1');
    await user.type(confirm(), 'NewPassword1');
    await user.click(resetButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid or expired reset token');
    expect(currentLocation()).toBe('/reset-password/tok-expired');
    expect(resetButton()).toBeEnabled();
  });

  it('[TC-FE-AUTH-055] a failure without a server message falls back to "invalid or has expired" guidance', async () => {
    const { user } = setup('tok-x', () => HttpResponse.error());
    await user.type(newPassword(), 'NewPassword1');
    await user.type(confirm(), 'NewPassword1');
    await user.click(resetButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This reset link is invalid or has expired. Please request a new one.'
    );
  });

  it('[TC-FE-AUTH-056] the button shows "Resetting..." and is disabled while the request runs', async () => {
    const release = deferred();
    const { user } = setup('tok-slow', async () => {
      await release.promise;
      return ok({ wasFirstActivation: false });
    });
    await user.type(newPassword(), 'NewPassword1');
    await user.type(confirm(), 'NewPassword1');
    await user.click(resetButton());
    expect(await screen.findByRole('button', { name: 'Resetting...' })).toBeDisabled();
    release.resolve();
    expect(await screen.findByRole('status')).toBeInTheDocument();
  });
});
