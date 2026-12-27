import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { http } from 'msw';
import { API, fail, guestSession, ok, server, SESSIONS } from '../../test/fakeBackend';
import { renderApp } from '../../test/render';

const POLICY = { termsUrl: '/terms', privacyPolicyUrl: '/privacy', termsVersion: '2026-11', privacyPolicyVersion: '2026-12' };

describe('Terms of Service and Privacy Policy pages', () => {
  it('[TC-FE-AUTH-070] /terms is public: a guest sees the Terms with the live version from /privacy/policy-config', async () => {
    guestSession();
    server.use(http.get(`${API}/privacy/policy-config`, () => ok(POLICY)));
    renderApp('/terms');
    expect(await screen.findByRole('heading', { level: 1, name: 'Terms of Service' })).toBeInTheDocument();
    expect(await screen.findByText('Version 2026-11')).toBeInTheDocument();
    expect(screen.getByText(/Draft placeholder\./)).toBeInTheDocument();
    expect(window.location.pathname).toBe('/terms');
  });

  it('[TC-FE-AUTH-071] /privacy is public: a guest sees the Privacy Policy with its own version', async () => {
    guestSession();
    server.use(http.get(`${API}/privacy/policy-config`, () => ok(POLICY)));
    renderApp('/privacy');
    expect(await screen.findByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeInTheDocument();
    expect(await screen.findByText('Version 2026-12')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Your Rights: Export & Deletion/ })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/privacy');
  });

  it('[TC-FE-AUTH-072] when the policy-config lookup fails both pages still render, without a version badge', async () => {
    guestSession();
    server.use(http.get(`${API}/privacy/policy-config`, () => fail(500, 'down')));
    const terms = renderApp('/terms');
    expect(await screen.findByRole('heading', { level: 1, name: 'Terms of Service' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/^Version /)).not.toBeInTheDocument());
    terms.unmount();
    renderApp('/privacy');
    expect(await screen.findByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeInTheDocument();
    expect(screen.queryByText(/^Version /)).not.toBeInTheDocument();
  });

  it('[TC-FE-AUTH-073] a signed-in user can also open /terms (not redirected) and "Back to EnterSkill" returns to the dashboard', async () => {
    SESSIONS.INDIVIDUAL_USER();
    server.use(http.get(`${API}/privacy/policy-config`, () => ok(POLICY)));
    const { user } = renderApp('/terms');
    expect(await screen.findByRole('heading', { level: 1, name: 'Terms of Service' })).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: /Back to EnterSkill/ }));
    await waitFor(() => expect(window.location.pathname).toBe('/dashboard'));
  });

  it('[TC-FE-AUTH-074] for a guest, "Back to EnterSkill" from /privacy ends on the sign-in page', async () => {
    guestSession();
    server.use(http.get(`${API}/privacy/policy-config`, () => ok(POLICY)));
    const { user } = renderApp('/privacy');
    await screen.findByRole('heading', { level: 1, name: 'Privacy Policy' });
    await user.click(screen.getByRole('link', { name: /Back to EnterSkill/ }));
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/login');
  });
});
