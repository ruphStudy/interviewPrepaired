import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { Route } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import VerifyEmailPage from '../../pages/VerifyEmailPage';
import { API, fail, guestSession, ok, server, signedInSession, USERS } from '../../test/fakeBackend';
import { currentLocation, renderWithProviders } from '../../test/render';
import { deferred } from './helpers';

const extraRoutes = (
  <>
    <Route path="/login" element={<p>Login landing</p>} />
    <Route path="/dashboard" element={<p>Dashboard landing</p>} />
  </>
);

function setup(token: string, response: () => Response | Promise<Response>) {
  const tokens: string[] = [];
  server.use(
    http.get(`${API}/auth/verify-email/:token`, ({ params }) => {
      tokens.push(String(params.token));
      return response();
    })
  );
  return { ...renderWithProviders(<VerifyEmailPage />, { path: `/verify-email/${token}`, route: '/verify-email/:token', extraRoutes }), tokens };
}

describe('VerifyEmailPage', () => {
  it('[TC-FE-AUTH-060] shows "Verifying your email..." while the link is checked, then "Email verified!" with a Sign In link for a guest', async () => {
    guestSession();
    const release = deferred();
    const { user, tokens } = setup('verify-tok-1', async () => {
      await release.promise;
      return ok({ status: 'verified' });
    });
    expect(screen.getByRole('heading', { name: 'Verifying your email...' })).toBeInTheDocument();
    release.resolve();
    expect(await screen.findByRole('heading', { name: 'Email verified!' })).toBeInTheDocument();
    expect(tokens).toEqual(['verify-tok-1']);
    await user.click(screen.getByRole('link', { name: 'Sign In' }));
    expect(currentLocation()).toBe('/login');
  });

  it('[TC-FE-AUTH-061] an already-verified link shows "Already verified"', async () => {
    guestSession();
    setup('tok-again', () => ok({ status: 'already_verified' }));
    expect(await screen.findByRole('heading', { name: 'Already verified' })).toBeInTheDocument();
    expect(screen.getByText('This email address is already verified.')).toBeInTheDocument();
  });

  it('[TC-FE-AUTH-062] an expired link (EMAIL_VERIFICATION_EXPIRED) explains how to get a new one', async () => {
    guestSession();
    setup('tok-old', () => fail(400, 'This verification link has expired.', 'EMAIL_VERIFICATION_EXPIRED'));
    expect(await screen.findByRole('heading', { name: 'Link expired' })).toBeInTheDocument();
    expect(screen.getByText(/request a new one from your account/i)).toBeInTheDocument();
  });

  it('[TC-FE-AUTH-063] an invalid or used link (EMAIL_VERIFICATION_INVALID) shows "Invalid link"', async () => {
    guestSession();
    setup('tok-bad', () => fail(400, 'This verification link is invalid or has already been used', 'EMAIL_VERIFICATION_INVALID'));
    expect(await screen.findByRole('heading', { name: 'Invalid link' })).toBeInTheDocument();
  });

  it('[TC-FE-AUTH-064] a server or network failure shows "Something went wrong" (not "invalid link")', async () => {
    guestSession();
    setup('tok-500', () => fail(500, 'Internal error'));
    expect(await screen.findByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
  });

  it('[TC-FE-AUTH-065] a rate-limited (429) or offline verification is not reported as an invalid link', async () => {
    guestSession();
    const first = setup('tok-429', () =>
      fail(429, 'Too many requests. Please try again in 1 minute.', 'RATE_LIMITED', { retryAfterSeconds: 60 })
    );
    expect(await screen.findByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Invalid link' })).not.toBeInTheDocument();
    first.unmount();
    setup('tok-offline', () => HttpResponse.error());
    expect(await screen.findByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Invalid link' })).not.toBeInTheDocument();
  });

  it('[TC-FE-AUTH-066] a signed-in user gets "Go to Dashboard" instead of Sign In, and it navigates to /dashboard', async () => {
    signedInSession({ user: { ...USERS.individual, isVerified: false } });
    const { user } = setup('tok-signed-in', () => ok({ status: 'verified' }));
    expect(await screen.findByRole('heading', { name: 'Email verified!' })).toBeInTheDocument();
    const go = await screen.findByRole('button', { name: 'Go to Dashboard' });
    expect(screen.queryByRole('link', { name: 'Sign In' })).not.toBeInTheDocument();
    await user.click(go);
    await waitFor(() => expect(currentLocation()).toBe('/dashboard'));
  });
});
