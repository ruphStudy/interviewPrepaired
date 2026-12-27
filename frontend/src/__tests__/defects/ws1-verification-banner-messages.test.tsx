// QA-BL-146 — UnverifiedEmailBanner says "Verification email sent — check
// your inbox." when the server answers status 'already_verified' (no email is
// sent: the address was verified meanwhile, e.g. in another tab), and keeps
// showing the "please verify" banner instead of refreshing the user.
// QA-BL-147 — A rate-limited (429) resend or code check shows the generic
// "please try again" text and drops the backend message with the wait time,
// so the user retries straight into the limit again (the QA-BL-020 pattern).
import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { http } from 'msw';
import UnverifiedEmailBanner from '../../components/UnverifiedEmailBanner';
import { API, bearerOf, fail, makeUser, ok, server, signedInSession } from '../../test/fakeBackend';
import { renderWithProviders } from '../../test/render';

const UNVERIFIED = makeUser({ id: 'u-unverified', name: 'Una Verified', email: 'una@qa.example.com', isVerified: false });

function unverifiedSession() {
  const state = { verified: false };
  const { token } = signedInSession({ user: UNVERIFIED });
  server.use(http.get(`${API}/auth/me`, ({ request }) => (bearerOf(request) === token ? ok({ ...UNVERIFIED, isVerified: state.verified }) : fail(401, 'no'))));
  return state;
}

describe('QA-BL-146 / QA-BL-147 verification banner messages', () => {
  it('[TC-FE-UI-055] (QA-BL-146) an "already_verified" resend result does not claim an email was sent and clears the banner', async () => {
    const state = unverifiedSession();
    server.use(
      http.post(`${API}/auth/resend-verification`, () => {
        state.verified = true;
        return ok({ status: 'already_verified' });
      })
    );
    const { user } = renderWithProviders(<UnverifiedEmailBanner />);
    await screen.findByText(/please verify your email/i);
    await user.click(screen.getByRole('button', { name: 'Resend verification email' }));
    await waitFor(() => expect(screen.queryByText(/please verify your email/i)).not.toBeInTheDocument());
    expect(screen.queryByText('Verification email sent — check your inbox.')).not.toBeInTheDocument();
  });

  it('[TC-FE-UI-056] (QA-BL-147) a 429 on resend shows the backend wait time', async () => {
    unverifiedSession();
    server.use(
      http.post(`${API}/auth/resend-verification`, () =>
        fail(429, 'Too many verification email requests. Please try again in 14 minutes.', 'RATE_LIMITED', { retryAfterSeconds: 840 })
      )
    );
    const { user } = renderWithProviders(<UnverifiedEmailBanner />);
    await screen.findByText(/please verify your email/i);
    await user.click(screen.getByRole('button', { name: 'Resend verification email' }));
    expect(await screen.findByText(/try again in 14 minutes/i)).toBeInTheDocument();
  });

  it('[TC-FE-UI-057] (QA-BL-147) a rate-limited code check (429 RATE_LIMITED) shows the backend wait time', async () => {
    unverifiedSession();
    server.use(
      http.post(`${API}/auth/verify-email-code`, () =>
        fail(429, 'Too many verification attempts. Please try again in 15 minutes.', 'RATE_LIMITED', { retryAfterSeconds: 900 })
      )
    );
    const { user } = renderWithProviders(<UnverifiedEmailBanner />);
    await screen.findByText(/please verify your email/i);
    await user.click(screen.getByRole('button', { name: 'Enter code instead' }));
    await user.type(screen.getByRole('textbox', { name: '6-digit verification code' }), '123456');
    await user.click(screen.getByRole('button', { name: 'Verify code' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/try again in 15 minutes/i);
  });
});
