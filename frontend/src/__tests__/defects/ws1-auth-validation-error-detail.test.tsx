// QA-BL-143 — Register, forgot-password and reset-password show only the
// bare backend envelope message "Validation Error" for a server-side field
// rejection; the field reason in `errors[]` (e.g. "Password must be between 8
// and 128 characters", "Please provide a valid email") is never shown, so the
// user cannot tell what to fix. Inputs that pass the browser checks but fail
// the backend (an email without a dot in the domain, a 129+ character
// password) reach this path.
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { http } from 'msw';
import RegisterPage from '../../pages/RegisterPage';
import ForgotPasswordPage from '../../pages/ForgotPasswordPage';
import ResetPasswordPage from '../../pages/ResetPasswordPage';
import { API, fail, guestSession, ok, server } from '../../test/fakeBackend';
import { renderWithProviders } from '../../test/render';

/** The exact 400 body the backend's validate middleware + errorHandler produce. */
const validationError = (field: string, message: string) =>
  fail(400, 'Validation Error', undefined, { errors: [{ field, message }] });

describe('QA-BL-143 server-side field validation reasons on auth forms', () => {
  it('[TC-FE-AUTH-032] registering with a 129-character password shows the backend reason, not just "Validation Error"', async () => {
    guestSession();
    server.use(
      http.get(`${API}/privacy/policy-config`, () => ok({ termsUrl: null, privacyPolicyUrl: null })),
      http.post(`${API}/auth/register`, () => validationError('password', 'Password must be between 8 and 128 characters'))
    );
    const { user } = renderWithProviders(<RegisterPage />, { path: '/register', route: '/register' });
    const long = 'P'.repeat(129);
    await user.type(screen.getByLabelText('Full Name'), 'Long Password');
    await user.type(screen.getByLabelText('Email Address'), 'long@qa.example.com');
    await user.click(screen.getByLabelText('Password'));
    await user.paste(long);
    await user.click(screen.getByLabelText('Confirm Password'));
    await user.paste(long);
    await user.click(screen.getByRole('checkbox', { name: /terms of service/i }));
    await user.click(screen.getByRole('checkbox', { name: /privacy policy/i }));
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Password must be between 8 and 128 characters');
  });

  it('[TC-FE-AUTH-046] a forgot-password email the backend rejects ("a@b" passes the browser check) shows the reason', async () => {
    guestSession();
    server.use(http.post(`${API}/auth/forgot-password`, () => validationError('email', 'Please provide a valid email')));
    const { user } = renderWithProviders(<ForgotPasswordPage />, { path: '/forgot-password', route: '/forgot-password' });
    await user.type(screen.getByLabelText('Email Address'), 'a@b');
    await user.click(screen.getByRole('button', { name: 'Send Reset Instructions' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Please provide a valid email');
  });

  it('[TC-FE-AUTH-057] a reset password the backend rejects (over 128 characters) shows the reason', async () => {
    guestSession();
    server.use(http.put(`${API}/auth/reset-password/:token`, () => validationError('password', 'Password must be between 8 and 128 characters')));
    const { user } = renderWithProviders(<ResetPasswordPage />, { path: '/reset-password/tok', route: '/reset-password/:token' });
    const long = 'P'.repeat(129);
    await user.click(screen.getByLabelText('New Password'));
    await user.paste(long);
    await user.click(screen.getByLabelText('Confirm New Password'));
    await user.paste(long);
    await user.click(screen.getByRole('button', { name: 'Reset Password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Password must be between 8 and 128 characters');
  });
});
