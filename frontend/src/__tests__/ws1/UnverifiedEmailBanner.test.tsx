import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { http } from 'msw';
import UnverifiedEmailBanner from '../../components/UnverifiedEmailBanner';
import { API, bearerOf, fail, guestSession, makeUser, ok, server, signedInSession, USERS } from '../../test/fakeBackend';
import { renderWithProviders } from '../../test/render';
import { deferred, settle } from './helpers';

const UNVERIFIED = makeUser({ id: 'u-unverified', name: 'Una Verified', email: 'unaverified@qa.example.com', isVerified: false });
const BANNER_TEXT = /please verify your email to unlock all enterskill features/i;

/** Signs in the unverified user; /auth/me reflects `state.verified` so a refresh can flip it. */
function unverifiedSession() {
  const state = { verified: false };
  const { token } = signedInSession({ user: UNVERIFIED });
  server.use(http.get(`${API}/auth/me`, ({ request }) => (bearerOf(request) === token ? ok({ ...UNVERIFIED, isVerified: state.verified }) : fail(401, 'no'))));
  return { token, state };
}

const renderBanner = () => renderWithProviders(<UnverifiedEmailBanner />);
const resendButton = () => screen.getByRole('button', { name: /resend verification email|sending/i });

describe('UnverifiedEmailBanner', () => {
  it('[TC-FE-UI-040] is not shown to a verified user or to a guest', async () => {
    signedInSession({ user: USERS.individual });
    const first = renderBanner();
    await settle(60);
    expect(screen.queryByText(BANNER_TEXT)).not.toBeInTheDocument();
    first.unmount();
    guestSession();
    renderBanner();
    await settle(60);
    expect(screen.queryByText(BANNER_TEXT)).not.toBeInTheDocument();
  });

  it('[TC-FE-UI-041] is shown to an unverified user with resend and code-entry actions', async () => {
    unverifiedSession();
    renderBanner();
    expect(await screen.findByText(BANNER_TEXT)).toBeInTheDocument();
    expect(resendButton()).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Enter code instead' })).toBeInTheDocument();
  });

  it('[TC-FE-UI-042] "Resend verification email" posts with the session bearer, shows "Sending..." (disabled), then the sent confirmation', async () => {
    const { token } = unverifiedSession();
    const release = deferred();
    const bearers: (string | null)[] = [];
    server.use(
      http.post(`${API}/auth/resend-verification`, async ({ request }) => {
        bearers.push(bearerOf(request));
        await release.promise;
        return ok({ status: 'sent' });
      })
    );
    const { user } = renderBanner();
    await screen.findByText(BANNER_TEXT);
    await user.click(resendButton());
    expect(await screen.findByRole('button', { name: 'Sending...' })).toBeDisabled();
    release.resolve();
    expect(await screen.findByText('Verification email sent — check your inbox.')).toBeInTheDocument();
    expect(resendButton()).toBeEnabled();
    expect(bearers).toEqual([token]);
  });

  it('[TC-FE-UI-043] a server-side cooldown response says an email was just sent', async () => {
    unverifiedSession();
    server.use(http.post(`${API}/auth/resend-verification`, () => ok({ status: 'cooldown' })));
    const { user } = renderBanner();
    await screen.findByText(BANNER_TEXT);
    await user.click(resendButton());
    expect(await screen.findByText('A verification email was just sent.')).toBeInTheDocument();
  });

  it('[TC-FE-UI-044] a failed resend shows a retryable error and a retry can succeed', async () => {
    unverifiedSession();
    let attempt = 0;
    server.use(
      http.post(`${API}/auth/resend-verification`, () => {
        attempt += 1;
        return attempt === 1 ? fail(500, 'Email provider down') : ok({ status: 'sent' });
      })
    );
    const { user } = renderBanner();
    await screen.findByText(BANNER_TEXT);
    await user.click(resendButton());
    expect(await screen.findByText("Couldn't send right now — please try again.")).toBeInTheDocument();
    await user.click(resendButton());
    expect(await screen.findByText('Verification email sent — check your inbox.')).toBeInTheDocument();
    expect(screen.queryByText("Couldn't send right now — please try again.")).not.toBeInTheDocument();
  });

  it('[TC-FE-UI-045] "Enter code instead" reveals a focused 6-digit field with the masked email; the toggle hides it again', async () => {
    unverifiedSession();
    const { user } = renderBanner();
    await screen.findByText(BANNER_TEXT);
    await user.click(screen.getByRole('button', { name: 'Enter code instead' }));
    const input = screen.getByRole('textbox', { name: '6-digit verification code' });
    await waitFor(() => expect(input).toHaveFocus());
    expect(input).toHaveAttribute('autocomplete', 'one-time-code');
    expect(input).toHaveAttribute('inputmode', 'numeric');
    expect(screen.getByText(/Sent to un\*{9}@qa\.example\.com\./)).toBeInTheDocument();
    expect(screen.queryByText(/unaverified@qa\.example\.com/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Hide code entry' }));
    expect(screen.queryByRole('textbox', { name: '6-digit verification code' })).not.toBeInTheDocument();
  });

  it('[TC-FE-UI-046] the code field keeps digits only (max 6); "Verify code" is enabled only at exactly 6 digits', async () => {
    unverifiedSession();
    const { user } = renderBanner();
    await screen.findByText(BANNER_TEXT);
    await user.click(screen.getByRole('button', { name: 'Enter code instead' }));
    const input = screen.getByRole('textbox', { name: '6-digit verification code' });
    const verify = screen.getByRole('button', { name: 'Verify code' });
    await user.type(input, '12a-3 4');
    expect(input).toHaveValue('1234');
    expect(verify).toBeDisabled();
    await user.type(input, '56');
    expect(input).toHaveValue('123456');
    expect(verify).toBeEnabled();
    await user.type(input, '7');
    expect(input).toHaveValue('123456');
  });

  it('[TC-FE-UI-047] pasting a formatted code ("123 456") keeps the digits', async () => {
    unverifiedSession();
    const { user } = renderBanner();
    await screen.findByText(BANNER_TEXT);
    await user.click(screen.getByRole('button', { name: 'Enter code instead' }));
    const input = screen.getByRole('textbox', { name: '6-digit verification code' });
    await waitFor(() => expect(input).toHaveFocus());
    await user.paste('123 456');
    expect(input).toHaveValue('123456');
  });

  it('[TC-FE-UI-048] a correct code (Enter key) posts it, refreshes the user and the banner disappears', async () => {
    const { state } = unverifiedSession();
    const bodies: unknown[] = [];
    server.use(
      http.post(`${API}/auth/verify-email-code`, async ({ request }) => {
        bodies.push(await request.json());
        state.verified = true;
        return ok({ status: 'verified' });
      })
    );
    const { user } = renderBanner();
    await screen.findByText(BANNER_TEXT);
    await user.click(screen.getByRole('button', { name: 'Enter code instead' }));
    await user.type(screen.getByRole('textbox', { name: '6-digit verification code' }), '654321{Enter}');
    await waitFor(() => expect(screen.queryByText(BANNER_TEXT)).not.toBeInTheDocument());
    expect(bodies).toEqual([{ code: '654321' }]);
  });

  it.each([
    ['TC-FE-UI-049', 'EMAIL_VERIFICATION_CODE_INVALID', 400, 'Incorrect code. Please check and try again.'],
    ['TC-FE-UI-050', 'EMAIL_VERIFICATION_CODE_EXPIRED', 400, 'This code has expired. Request a new one.'],
    ['TC-FE-UI-051', 'EMAIL_VERIFICATION_CODE_LOCKED', 429, 'Too many incorrect attempts. Request a new code.'],
    ['TC-FE-UI-052', 'SOMETHING_ELSE', 500, "Couldn't verify that code — please try again."],
  ] as const)('[%s] a %s response shows its own message, marks the field invalid, and typing clears it', async (_id, code, status, message) => {
    unverifiedSession();
    server.use(http.post(`${API}/auth/verify-email-code`, () => fail(status, 'server text', code)));
    const { user } = renderBanner();
    await screen.findByText(BANNER_TEXT);
    await user.click(screen.getByRole('button', { name: 'Enter code instead' }));
    const input = screen.getByRole('textbox', { name: '6-digit verification code' });
    await user.type(input, '111111');
    await user.click(screen.getByRole('button', { name: 'Verify code' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-describedby', 'email-verification-code-error');
    expect(screen.getByText(BANNER_TEXT)).toBeInTheDocument();
    await user.type(input, '{Backspace}');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'false');
  });

  it('[TC-FE-UI-053] while a code is being verified the field and button are disabled ("Verifying...") so it cannot be double-submitted', async () => {
    unverifiedSession();
    const release = deferred();
    let calls = 0;
    server.use(
      http.post(`${API}/auth/verify-email-code`, async () => {
        calls += 1;
        await release.promise;
        return fail(400, 'Incorrect verification code.', 'EMAIL_VERIFICATION_CODE_INVALID');
      })
    );
    const { user } = renderBanner();
    await screen.findByText(BANNER_TEXT);
    await user.click(screen.getByRole('button', { name: 'Enter code instead' }));
    const input = screen.getByRole('textbox', { name: '6-digit verification code' });
    await user.type(input, '222222');
    await user.click(screen.getByRole('button', { name: 'Verify code' }));
    const busy = await screen.findByRole('button', { name: 'Verifying...' });
    expect(busy).toBeDisabled();
    expect(input).toBeDisabled();
    await user.click(busy);
    release.resolve();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(calls).toBe(1);
  });

  it('[TC-FE-UI-054] requesting a new email clears a half-typed code and its error (the old code is no longer valid)', async () => {
    unverifiedSession();
    server.use(
      http.post(`${API}/auth/verify-email-code`, () => fail(400, 'Incorrect', 'EMAIL_VERIFICATION_CODE_INVALID')),
      http.post(`${API}/auth/resend-verification`, () => ok({ status: 'sent' }))
    );
    const { user } = renderBanner();
    await screen.findByText(BANNER_TEXT);
    await user.click(screen.getByRole('button', { name: 'Enter code instead' }));
    const input = screen.getByRole('textbox', { name: '6-digit verification code' });
    await user.type(input, '333333');
    await user.click(screen.getByRole('button', { name: 'Verify code' }));
    await screen.findByRole('alert');
    await user.click(resendButton());
    await screen.findByText('Verification email sent — check your inbox.');
    expect(input).toHaveValue('');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
