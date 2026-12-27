/**
 * SettingsPage (appearance, account, security: verification resend, password
 * change, sign out everywhere; privacy: policy links, consent history, data
 * export and download, account deletion) and the read-only ProfilePage.
 *
 * Note: the password and delete-account inputs have visible <label>s that are
 * not associated with their inputs (QA-BL-151), so these tests locate the
 * inputs structurally; the accessible-name expectation lives in
 * src/__tests__/defects/ws3-settings-labels.test.tsx.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import SettingsPage from '../../pages/SettingsPage';
import ProfilePage from '../../pages/ProfilePage';
import { renderApp, renderWithProviders, currentLocation } from '../../test/render';
import { API, SESSIONS, USERS, fail, ok, server, signedInSession, makeUser } from '../../test/fakeBackend';
import { useSettingsStore } from '../../store';
import { deferred, recorder } from './helpers';

interface PrivacyState {
  termsUrl?: string | null;
  privacyPolicyUrl?: string | null;
  consents?: Array<{ consentType: 'terms' | 'privacy_policy'; version: string; accepted: boolean; acceptedAt?: string; source: string }>;
  requests?: Array<{ id: string; status: string; requestedAt: string; completedAt?: string; expiresAt?: string }>;
  fail?: boolean;
}

function privacyBackend(state: PrivacyState = {}) {
  const counts = { exportList: 0 };
  server.use(
    http.get(`${API}/privacy/policy-config`, () =>
      ok({ termsUrl: state.termsUrl ?? null, privacyPolicyUrl: state.privacyPolicyUrl ?? null })
    ),
    http.get(`${API}/privacy/consent`, () => (state.fail ? fail(500, 'down') : ok({ consents: state.consents ?? [] }))),
    http.get(`${API}/privacy/export`, () => {
      counts.exportList += 1;
      return ok({ requests: state.requests ?? [] });
    })
  );
  return counts;
}

const section = (title: string) => {
  const heading = screen.getByRole('heading', { name: title, level: 3 });
  const card = heading.closest('.card');
  if (!(card instanceof HTMLElement)) throw new Error(`No section ${title}`);
  return card;
};

const passwordForm = () => {
  const form = within(section('Security')).getByRole('button', { name: /Change Password|Changing/ }).closest('form');
  if (!form) throw new Error('No password form');
  const [current, next, confirm] = Array.from(form.querySelectorAll('input[type="password"]')) as HTMLInputElement[];
  return { form, current, next, confirm };
};

const blobText = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });

const renderSettings = () => renderWithProviders(<SettingsPage />, { path: '/settings' });

beforeEach(() => {
  useSettingsStore.setState({ theme: 'light' });
  document.documentElement.classList.remove('dark');
});
afterEach(() => {
  vi.useRealTimers();
});

describe('SettingsPage — appearance and account', () => {
  it('[TC-FE-ACCT-018] the theme button toggles dark mode on <html>, persists it, and toggles back', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend();
    const { user } = renderSettings();
    await user.click(await screen.findByRole('button', { name: 'Switch to Dark' }));
    expect(document.documentElement).toHaveClass('dark');
    expect(localStorage.getItem('theme')).toBe('dark');
    await user.click(screen.getByRole('button', { name: 'Switch to Light' }));
    expect(document.documentElement).not.toHaveClass('dark');
    expect(localStorage.getItem('theme')).toBe('light');
  });

  it('[TC-FE-ACCT-019] the Account section shows the signed-in name, email and role; Language links to /setup', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend();
    const { user } = renderSettings();
    await screen.findByText(USERS.individual.email);
    const account = section('Account');
    expect(within(account).getByText(USERS.individual.name)).toBeInTheDocument();
    expect(within(account).getByText('user')).toBeInTheDocument();
    // Interview preferences are an honest "coming soon" notice, not fake toggles.
    expect(within(section('Interview Preferences')).queryByRole('checkbox')).not.toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: /Go to New Interview/ }));
    expect(currentLocation()).toBe('/setup');
  });

  it('[TC-FE-ACCT-020] Logout clears the token, revokes the session server-side and goes to /login', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend();
    const { calls, record } = recorder();
    server.use(
      http.post(`${API}/auth/logout`, async ({ request }) => {
        await record(request);
        return ok({});
      })
    );
    const { user } = renderSettings();
    await screen.findByText(USERS.individual.email);
    await user.click(within(section('Account')).getByRole('button', { name: 'Logout' }));
    expect(currentLocation()).toBe('/login');
    expect(localStorage.getItem('authToken')).toBeNull();
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].auth).toBe(`Bearer qa-token-${USERS.individual.id}`);
  });
});

describe('SettingsPage — security', () => {
  it('[TC-FE-ACCT-021] a verified user sees "Verified" and no resend button', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend();
    renderSettings();
    await screen.findByText(USERS.individual.email);
    const security = section('Security');
    expect(within(security).getByText('Verified')).toBeInTheDocument();
    expect(within(security).queryByRole('button', { name: 'Resend verification email' })).not.toBeInTheDocument();
  });

  it('[TC-FE-ACCT-022] an unverified user can resend verification: sent, cooldown and error outcomes are shown', async () => {
    signedInSession({ user: makeUser({ id: 'u-unverified', isVerified: false }) });
    privacyBackend();
    const outcomes = [ok({ status: 'sent' }), ok({ status: 'cooldown' }), fail(500, 'mail down')];
    server.use(http.post(`${API}/auth/resend-verification`, () => outcomes.shift() ?? fail(500, 'x')));
    const { user } = renderSettings();
    await screen.findByText('asha@qa.example.com');
    const security = section('Security');
    expect(within(security).getByText('Not verified')).toBeInTheDocument();
    const resend = within(security).getByRole('button', { name: 'Resend verification email' });
    await user.click(resend);
    expect(await within(security).findByText('Verification email sent — check your inbox.')).toBeInTheDocument();
    await user.click(resend);
    expect(await within(security).findByText('A verification email was just sent. Please check your inbox.')).toBeInTheDocument();
    await user.click(resend);
    expect(await within(security).findByText("Couldn't send right now — please try again.")).toBeInTheDocument();
  });

  it('[TC-FE-ACCT-023] mismatched new passwords are rejected client-side with no request', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend();
    const { calls, record } = recorder();
    server.use(
      http.put(`${API}/auth/password`, async ({ request }) => {
        await record(request);
        return ok({});
      })
    );
    const { user } = renderSettings();
    await screen.findByText(USERS.individual.email);
    const f = passwordForm();
    await user.type(f.current, 'OldPassw0rd!');
    await user.type(f.next, 'NewPassw0rd!');
    await user.type(f.confirm, 'NewPassw0rd?');
    await user.click(within(f.form).getByRole('button', { name: 'Change Password' }));
    expect(await within(f.form).findByText('New passwords do not match')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('[TC-FE-ACCT-024] a new password shorter than 8 characters is rejected (7 chars) and the inputs carry minLength=8', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend();
    const { calls, record } = recorder();
    server.use(
      http.put(`${API}/auth/password`, async ({ request }) => {
        await record(request);
        return ok({});
      })
    );
    const { user } = renderSettings();
    await screen.findByText(USERS.individual.email);
    const f = passwordForm();
    expect(f.next).toHaveAttribute('minlength', '8');
    expect(f.confirm).toHaveAttribute('minlength', '8');
    await user.type(f.current, 'OldPassw0rd!');
    await user.type(f.next, 'Short7!');
    await user.type(f.confirm, 'Short7!');
    // Submit the form directly so the app's own check runs (the browser's minLength would also block it).
    f.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(await within(f.form).findByText('New password must be at least 8 characters')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('[TC-FE-ACCT-025] a valid change PUTs current/new password, clears the form, confirms, and after 2s logs out to /login', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend();
    const { calls, record } = recorder();
    server.use(
      http.put(`${API}/auth/password`, async ({ request }) => {
        await record(request);
        return ok({});
      })
    );
    const { user } = renderSettings();
    await screen.findByText(USERS.individual.email);
    const f = passwordForm();
    await user.type(f.current, 'OldPassw0rd!');
    await user.type(f.next, 'Exactly8');
    await user.type(f.confirm, 'Exactly8');
    await user.click(within(f.form).getByRole('button', { name: 'Change Password' }));
    expect(await screen.findByText('Password changed. Redirecting you to sign in...')).toBeInTheDocument();
    expect(calls[0].body).toEqual({ currentPassword: 'OldPassw0rd!', newPassword: 'Exactly8' });
    expect(calls[0].auth).toBe(`Bearer qa-token-${USERS.individual.id}`);
    expect(currentLocation()).toBe('/settings');
    await vi.advanceTimersByTimeAsync(2100);
    await waitFor(() => expect(currentLocation()).toBe('/login'));
    expect(localStorage.getItem('authToken')).toBeNull();
  });

  it('[TC-FE-ACCT-026] a wrong current password shows the server message, keeps the user signed in, and re-enables the button', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend();
    const gate = deferred();
    server.use(
      http.put(`${API}/auth/password`, async () => {
        await gate.promise;
        return fail(400, 'Current password is incorrect');
      })
    );
    const { user } = renderSettings();
    await screen.findByText(USERS.individual.email);
    const f = passwordForm();
    await user.type(f.current, 'WrongPass1');
    await user.type(f.next, 'NewPassw0rd!');
    await user.type(f.confirm, 'NewPassw0rd!');
    await user.click(within(f.form).getByRole('button', { name: 'Change Password' }));
    const busy = within(f.form).getByRole('button', { name: 'Changing...' });
    expect(busy).toBeDisabled();
    gate.resolve();
    expect(await within(f.form).findByText('Current password is incorrect')).toBeInTheDocument();
    expect(within(f.form).getByRole('button', { name: 'Change Password' })).toBeEnabled();
    expect(localStorage.getItem('authToken')).not.toBeNull();
    expect(currentLocation()).toBe('/settings');
  });

  it('[TC-FE-ACCT-027] a 429 on password change shows the rate-limit message', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend();
    server.use(
      http.put(`${API}/auth/password`, () =>
        fail(429, 'Too many attempts. Try again in 15 minutes.', 'RATE_LIMITED', { retryAfterSeconds: 900 })
      )
    );
    const { user } = renderSettings();
    await screen.findByText(USERS.individual.email);
    const f = passwordForm();
    await user.type(f.current, 'OldPassw0rd!');
    await user.type(f.next, 'NewPassw0rd!');
    await user.type(f.confirm, 'NewPassw0rd!');
    await user.click(within(f.form).getByRole('button', { name: 'Change Password' }));
    expect(await within(f.form).findByText('Too many attempts. Try again in 15 minutes.')).toBeInTheDocument();
  });

  it('[TC-FE-ACCT-028] "Sign out of all devices" posts logout-all, clears the session and goes to /login', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend();
    const { calls, record } = recorder();
    server.use(
      http.post(`${API}/auth/logout-all`, async ({ request }) => {
        await record(request);
        return ok({});
      })
    );
    const { user } = renderSettings();
    await screen.findByText(USERS.individual.email);
    await user.click(screen.getByRole('button', { name: 'Sign out of all devices' }));
    await waitFor(() => expect(currentLocation()).toBe('/login'));
    expect(calls).toHaveLength(1);
    expect(calls[0].auth).toBe(`Bearer qa-token-${USERS.individual.id}`);
    expect(localStorage.getItem('authToken')).toBeNull();
  });

  it('[TC-FE-ACCT-029] when logout-all fails the device stays signed in and an error is shown', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend();
    server.use(http.post(`${API}/auth/logout-all`, () => fail(500, 'revocation failed')));
    const { user } = renderSettings();
    await screen.findByText(USERS.individual.email);
    await user.click(screen.getByRole('button', { name: 'Sign out of all devices' }));
    expect(await screen.findByText('Failed to sign out of all devices. Please try again.')).toBeInTheDocument();
    expect(localStorage.getItem('authToken')).toBe(`qa-token-${USERS.individual.id}`);
    expect(currentLocation()).toBe('/settings');
    expect(screen.getByRole('button', { name: 'Sign out of all devices' })).toBeEnabled();
  });
});

describe('SettingsPage — privacy', () => {
  it('[TC-FE-ACCT-030] shows configured Terms/Privacy links (new tab, noopener) and the consent history with versions', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend({
      termsUrl: 'https://qa.example.com/terms',
      privacyPolicyUrl: 'https://qa.example.com/privacy',
      consents: [
        { consentType: 'terms', version: '2026-01', accepted: true, acceptedAt: '2026-11-01T12:00:00.000Z', source: 'registration' },
        { consentType: 'privacy_policy', version: '2026-02', accepted: true, source: 'registration' },
      ],
    });
    renderSettings();
    const terms = await screen.findByRole('link', { name: 'Terms of Service' });
    expect(terms).toHaveAttribute('href', 'https://qa.example.com/terms');
    expect(terms).toHaveAttribute('target', '_blank');
    expect(terms).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', 'https://qa.example.com/privacy');
    const privacy = section('Privacy');
    expect(within(privacy).getByText(/Terms of Service v2026-01 — accepted/)).toBeInTheDocument();
    expect(within(privacy).getByText('Privacy Policy v2026-02')).toBeInTheDocument();
    // AI processing is a disclosure, not a toggle (it cannot be withdrawn).
    expect(within(privacy).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(within(privacy).getByText(/processed by AI/)).toBeInTheDocument();
  });

  it('[TC-FE-ACCT-031] unconfigured policy URLs are shown as "(not yet configured)" text, not links', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend();
    renderSettings();
    expect(await screen.findByText('Terms of Service (not yet configured)')).toBeInTheDocument();
    expect(screen.getByText('Privacy Policy (not yet configured)')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Terms of Service' })).not.toBeInTheDocument();
    expect(await screen.findByText('No export requests yet.')).toBeInTheDocument();
  });

  it('[TC-FE-ACCT-032] a privacy load failure shows "Failed to load privacy information"', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend({ fail: true });
    renderSettings();
    expect(await screen.findByText('Failed to load privacy information')).toBeInTheDocument();
  });

  it('[TC-FE-ACCT-033] "Request Data Export" posts, then reloads the export list showing the new pending request', async () => {
    SESSIONS.INDIVIDUAL_USER();
    const state: PrivacyState = { requests: [] };
    const counts = privacyBackend(state);
    const { calls, record } = recorder();
    server.use(
      http.post(`${API}/privacy/export`, async ({ request }) => {
        await record(request);
        state.requests = [{ id: 'exp-1', status: 'pending', requestedAt: '2026-12-20T12:00:00.000Z' }];
        return ok({ id: 'exp-1', status: 'pending' }, 201);
      })
    );
    const { user } = renderSettings();
    await screen.findByText('No export requests yet.');
    await user.click(screen.getByRole('button', { name: 'Request Data Export' }));
    expect(await screen.findByText('pending')).toBeInTheDocument();
    expect(calls).toHaveLength(1);
    expect(calls[0].auth).toBe(`Bearer qa-token-${USERS.individual.id}`);
    expect(counts.exportList).toBe(2);
    // A pending export cannot be downloaded yet.
    expect(within(section('Privacy')).queryByRole('button', { name: 'Download' })).not.toBeInTheDocument();
  });

  it('[TC-FE-ACCT-034] an export request rejected by the server (e.g. 429 one-per-day) shows the server message', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend();
    server.use(
      http.post(`${API}/privacy/export`, () =>
        fail(429, 'You can request one export every 24 hours.', 'RATE_LIMITED', { retryAfterSeconds: 3600 })
      )
    );
    const { user } = renderSettings();
    await screen.findByText('No export requests yet.');
    await user.click(screen.getByRole('button', { name: 'Request Data Export' }));
    expect(await screen.findByText('You can request one export every 24 hours.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Request Data Export' })).toBeEnabled();
  });

  it('[TC-FE-ACCT-035] a completed export shows its expiry and "Download" fetches the file as a blob and triggers a named download', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend({
      requests: [
        { id: 'exp-9', status: 'completed', requestedAt: '2026-12-20T12:00:00.000Z', completedAt: '2026-12-20T12:05:00.000Z', expiresAt: '2026-12-27T12:00:00.000Z' },
        { id: 'exp-8', status: 'failed', requestedAt: '2026-12-10T12:00:00.000Z' },
      ],
    });
    const { calls, record } = recorder();
    server.use(
      http.get(`${API}/privacy/export/:id`, async ({ request }) => {
        await record(request);
        return HttpResponse.json({ account: { email: USERS.individual.email } });
      })
    );
    const created: Blob[] = [];
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      created.push(b as Blob);
      return 'blob:qa-export';
    });
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const clicks: Array<{ href: string; download: string | null }> = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicks.push({ href: this.getAttribute('href') ?? '', download: this.getAttribute('download') });
    });
    const { user } = renderSettings();
    expect(await screen.findByText(/\(expires /)).toBeInTheDocument();
    const downloads = within(section('Privacy')).getAllByRole('button', { name: 'Download' });
    expect(downloads).toHaveLength(1);
    await user.click(downloads[0]);
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(calls[0].path).toBe('/privacy/export/exp-9');
    expect(calls[0].auth).toBe(`Bearer qa-token-${USERS.individual.id}`);
    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(JSON.parse(await blobText(created[0]))).toEqual({ account: { email: USERS.individual.email } });
    expect(clicks).toEqual([{ href: 'blob:qa-export', download: 'privacy-export-exp-9.json' }]);
    expect(revoke).toHaveBeenCalledWith('blob:qa-export');
    expect(document.querySelector('a[download]')).toBeNull();
  });

  it('[TC-FE-ACCT-036] a failed or expired download shows "it may have expired" and creates no file', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend({ requests: [{ id: 'exp-9', status: 'completed', requestedAt: '2026-12-20T12:00:00.000Z', expiresAt: '2026-12-27T12:00:00.000Z' }] });
    server.use(http.get(`${API}/privacy/export/:id`, () => fail(410, 'Export expired')));
    const createUrl = vi.spyOn(URL, 'createObjectURL');
    const { user } = renderSettings();
    await user.click(await within(section('Privacy')).findByRole('button', { name: 'Download' }));
    expect(await screen.findByText('Failed to download this export — it may have expired.')).toBeInTheDocument();
    expect(createUrl).not.toHaveBeenCalled();
  });
});

describe('SettingsPage — delete account', () => {
  const openDeleteForm = async (user: ReturnType<typeof renderSettings>['user']) => {
    await user.click(await screen.findByRole('button', { name: 'Delete My Account' }));
    const submit = screen.getByRole('button', { name: 'Permanently Delete Account' });
    const form = submit.closest('form');
    if (!form) throw new Error('No delete form');
    const password = form.querySelector('input[type="password"]') as HTMLInputElement;
    const confirmation = within(form).getByPlaceholderText('DELETE');
    return { form, submit, password, confirmation };
  };

  it('[TC-FE-ACCT-037] the destructive form is hidden until "Delete My Account" is clicked, and Cancel hides it again', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend();
    const { user } = renderSettings();
    await screen.findByText(USERS.individual.email);
    expect(screen.queryByRole('button', { name: 'Permanently Delete Account' })).not.toBeInTheDocument();
    const f = await openDeleteForm(user);
    expect(f.submit).toHaveClass('btn-danger');
    await user.click(within(f.form).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'Permanently Delete Account' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete My Account' })).toBeInTheDocument();
  });

  it('[TC-FE-ACCT-038] the delete button stays disabled until exactly "DELETE" is typed (case-sensitive)', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend();
    const { user } = renderSettings();
    const f = await openDeleteForm(user);
    expect(f.submit).toBeDisabled();
    await user.type(f.confirmation, 'delete');
    expect(f.submit).toBeDisabled();
    await user.clear(f.confirmation);
    await user.type(f.confirmation, 'DELETE ');
    expect(f.submit).toBeDisabled();
    await user.clear(f.confirmation);
    await user.type(f.confirmation, 'DELETE');
    expect(f.submit).toBeEnabled();
  });

  it('[TC-FE-ACCT-039] submitting without the current password is rejected with no request', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend();
    const { calls, record } = recorder();
    server.use(
      http.post(`${API}/privacy/delete-account`, async ({ request }) => {
        await record(request);
        return ok({});
      })
    );
    const { user } = renderSettings();
    const f = await openDeleteForm(user);
    await user.type(f.confirmation, 'DELETE');
    f.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(await within(f.form).findByText('Current password is required')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('[TC-FE-ACCT-040] a confirmed deletion posts confirmation+password, shows progress, then signs out to /login', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend();
    const { calls, record } = recorder();
    server.use(
      http.post(`${API}/privacy/delete-account`, async ({ request }) => {
        await record(request);
        return ok({ status: 'processing' });
      })
    );
    const { user } = renderSettings();
    const f = await openDeleteForm(user);
    await user.type(f.password, 'MyPassw0rd!');
    await user.type(f.confirmation, 'DELETE');
    await user.click(f.submit);
    expect(await screen.findByText('Account deletion in progress. Signing you out...')).toBeInTheDocument();
    expect(calls[0].body).toEqual({ confirmation: 'DELETE', currentPassword: 'MyPassw0rd!' });
    expect(calls[0].auth).toBe(`Bearer qa-token-${USERS.individual.id}`);
    await vi.advanceTimersByTimeAsync(2600);
    await waitFor(() => expect(currentLocation()).toBe('/login'));
    expect(localStorage.getItem('authToken')).toBeNull();
  });

  it('[TC-FE-ACCT-041] a wrong password on deletion shows the server message and keeps the account signed in', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend();
    server.use(http.post(`${API}/privacy/delete-account`, () => fail(401, 'Current password is incorrect', 'INVALID_CREDENTIALS')));
    const { user } = renderSettings();
    const f = await openDeleteForm(user);
    await user.type(f.password, 'nope');
    await user.type(f.confirmation, 'DELETE');
    await user.click(f.submit);
    expect(await within(f.form).findByText('Current password is incorrect')).toBeInTheDocument();
    expect(screen.queryByText(/Account deletion in progress/)).not.toBeInTheDocument();
    expect(localStorage.getItem('authToken')).toBe(`qa-token-${USERS.individual.id}`);
  });

  it('[TC-QA5B-AUTH-030] QA-BL-301: a sole-owner refusal shows the message and lists the organizations owned alone; the user stays signed in', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacyBackend();
    server.use(
      http.post(`${API}/privacy/delete-account`, () =>
        fail(
          409,
          'You are the only owner of 2 organizations (Desai Talent Partners, Pune Skills Institute). Transfer ownership or archive the organizations before deleting your account.',
          'SOLE_OWNER_ORGANIZATIONS',
          { errors: { organizations: [{ id: 'o1', name: 'Desai Talent Partners', type: 'company', status: 'active' }, { id: 'o2', name: 'Pune Skills Institute', type: 'institute', status: 'active' }] } }
        )
      )
    );
    const { user } = renderSettings();
    const f = await openDeleteForm(user);
    await user.type(f.password, 'MyPassw0rd!');
    await user.type(f.confirmation, 'DELETE');
    await user.click(f.submit);
    expect(await within(f.form).findByText(/You are the only owner of 2 organizations/)).toBeInTheDocument();
    const list = within(f.form).getByRole('list', { name: 'Organizations you own alone' });
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Desai Talent Partners', 'Pune Skills Institute']);
    expect(screen.queryByText(/Account deletion in progress/)).not.toBeInTheDocument();
    expect(localStorage.getItem('authToken')).toBe(`qa-token-${USERS.individual.id}`);

    // A later refusal of another kind clears the list.
    server.use(http.post(`${API}/privacy/delete-account`, () => fail(401, 'Current password is incorrect', 'INVALID_CREDENTIALS')));
    await user.click(f.submit);
    expect(await within(f.form).findByText('Current password is incorrect')).toBeInTheDocument();
    expect(within(f.form).queryByRole('list', { name: 'Organizations you own alone' })).not.toBeInTheDocument();
  });
});

describe('ProfilePage and settings routes', () => {
  it('[TC-FE-ACCT-042] Profile shows initials, name, email and capitalised role, read-only until "Edit name" is chosen (no inputs or save control)', async () => {
    SESSIONS.INDIVIDUAL_USER();
    renderWithProviders(<ProfilePage />, { path: '/profile' });
    const name = await screen.findByRole('heading', { name: USERS.individual.name, level: 2 });
    const header = name.closest('.card') as HTMLElement;
    expect(within(header).getByText('II')).toBeInTheDocument();
    expect(within(header).getByText(USERS.individual.email)).toBeInTheDocument();
    expect(screen.getByText('Role').parentElement).toHaveTextContent('User');
    // QA-5C (QA-BL-390, approved): the "Coming soon" label is replaced by a name-only edit (qa5c-profile-name-edit.test.tsx).
    expect(screen.queryByText('Edit profile — Coming soon')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit name' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Interview Activity')).not.toBeInTheDocument();
  });

  it('[TC-FE-ACCT-043] Profile shows interview stats only when the API returns them (score to one decimal)', async () => {
    signedInSession({ user: Object.assign({}, USERS.superAdmin, { stats: { totalInterviews: 12, averageScore: 7.25 } }) });
    renderWithProviders(<ProfilePage />, { path: '/profile' });
    expect(await screen.findByText('Interview Activity')).toBeInTheDocument();
    expect(screen.getByText('Total Interviews').previousElementSibling).toHaveTextContent('12');
    expect(screen.getByText('Average Score').previousElementSibling).toHaveTextContent('7.3');
    expect(screen.getByText('Role').parentElement).toHaveTextContent('Admin');
  });

  it('[TC-FE-ACCT-044] guests opening /profile or /settings are redirected to /login', async () => {
    for (const path of ['/profile', '/settings']) {
      SESSIONS.GUEST();
      const { unmount } = renderApp(path);
      await waitFor(() => expect(window.location.pathname).toBe('/login'));
      unmount();
    }
  });

  it('[TC-FE-ACCT-045] organization roles (company owner, institute owner) use the same personal Settings page', async () => {
    for (const role of ['COMPANY_OWNER', 'INSTITUTE_OWNER'] as const) {
      SESSIONS[role]();
      privacyBackend();
      const { unmount } = renderApp('/settings');
      expect(await screen.findByText('Manage your appearance and account preferences.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Sign out of all devices' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Delete My Account' })).toBeInTheDocument();
      unmount();
    }
  });
});
