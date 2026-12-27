// QA-BL-144 — VerifyEmailPage never refreshes the signed-in user after a
// successful verification, because its effect reads `isAuthenticated` from the
// first render (while the session check is still running, so it is false).
// The "verify your email" banner keeps showing until a full reload.
import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { http } from 'msw';
import VerifyEmailPage from '../../pages/VerifyEmailPage';
import UnverifiedEmailBanner from '../../components/UnverifiedEmailBanner';
import { API, ok, server, signedInSession, USERS } from '../../test/fakeBackend';
import { renderWithProviders } from '../../test/render';

describe('QA-BL-144 verify-email link opened while signed in', () => {
  it('[TC-FE-AUTH-067] after the link verifies the email, the signed-in user is refreshed and the unverified banner disappears', async () => {
    const user = { ...USERS.individual, isVerified: false };
    const { token } = signedInSession({ user });
    let emailVerified = false;
    let meAnswered: () => void = () => undefined;
    const meDone = new Promise<void>((r) => {
      meAnswered = r;
    });
    server.use(
      http.get(`${API}/auth/me`, ({ request }) => {
        if (request.headers.get('authorization') !== `Bearer ${token}`) return ok(null);
        const body = ok({ ...user, isVerified: emailVerified });
        meAnswered();
        return body;
      }),
      // The verification write completes after the session check has answered (realistic: a DB write vs a read).
      http.get(`${API}/auth/verify-email/:token`, async () => {
        await meDone;
        await new Promise((r) => setTimeout(r, 20));
        emailVerified = true;
        return ok({ status: 'verified' });
      })
    );
    renderWithProviders(
      <>
        <UnverifiedEmailBanner />
        <VerifyEmailPage />
      </>,
      { path: '/verify-email/tok-live', route: '/verify-email/:token' }
    );
    expect(await screen.findByText(/please verify your email/i)).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Email verified!' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/please verify your email/i)).not.toBeInTheDocument(), { timeout: 2000 });
  });
});
