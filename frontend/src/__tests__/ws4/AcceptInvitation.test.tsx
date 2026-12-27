import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { http } from 'msw';
import AcceptInvitationPage from '../../pages/AcceptInvitationPage';
import type { InvitationPreview } from '../../api/organizationApi';
import { renderApp, renderWithProviders, currentLocation } from '../../test/render';
import { API, COMPANY, SESSIONS, USERS, fail, ok, server, signedInSession } from '../../test/fakeBackend';
import { ORG, recorder, actAsOrganization } from './helpers';

const TOKEN = 'inv-token-abc';
const PREVIEW: InvitationPreview = {
  organization: { id: ORG, name: 'Acme Hiring', slug: 'acme-hiring' },
  role: 'recruiter',
  email: 'r***@qa.example.com',
  expiresAt: '2026-12-30T10:00:00.000Z',
};
const ACCEPTED = {
  organization: { id: ORG, name: 'Acme Hiring', slug: 'acme-hiring', type: 'company' as const },
  membership: { id: 'mem-new', role: 'recruiter' as const, status: 'active' as const, joinedAt: '2026-12-20T10:00:00.000Z' },
};

function previewOk() {
  const rec = recorder();
  server.use(
    http.get(`${API}/organization-invitations/:token`, async ({ request }) => {
      await rec.record(request);
      return ok(PREVIEW);
    })
  );
  return rec;
}

const renderPage = () => renderWithProviders(<AcceptInvitationPage />, { path: `/accept-invite/${TOKEN}`, route: '/accept-invite/:token' });

describe('AcceptInvitationPage (M06, public)', () => {
  it('[TC-FE-ORG-070] a signed-out visitor can open the invitation link and sees the organization, role, masked email and expiry', async () => {
    SESSIONS.GUEST();
    const rec = previewOk();
    renderApp(`/accept-invite/${TOKEN}`);
    expect(await screen.findByText("You've been invited")).toBeInTheDocument();
    expect(screen.getByText('Acme Hiring')).toBeInTheDocument();
    expect(screen.getByText('recruiter')).toBeInTheDocument();
    expect(screen.getByText(/Invited email: r\*\*\*@qa\.example\.com/)).toBeInTheDocument();
    expect(rec.calls[0].path).toBe(`/organization-invitations/${TOKEN}`);
    // no accept for a guest; activation and login are offered instead
    expect(screen.queryByRole('button', { name: 'Accept Invitation' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Set Password & Activate' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '/login');
    expect(window.location.pathname).toBe(`/accept-invite/${TOKEN}`);
  });

  it('[TC-FE-ORG-071] an invalid, expired or revoked token shows "Invitation unavailable" with the server reason', async () => {
    SESSIONS.GUEST();
    server.use(http.get(`${API}/organization-invitations/:token`, () => fail(410, 'This invitation has expired')));
    renderPage();
    expect(await screen.findByText('Invitation unavailable')).toBeInTheDocument();
    expect(screen.getByText('This invitation has expired')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to Dashboard' })).toHaveAttribute('href', '/dashboard');
    expect(screen.queryByRole('button', { name: /Activate|Accept/ })).not.toBeInTheDocument();
  });

  it('[TC-FE-ORG-072] a signed-in invitee accepts, the organization becomes active and they are taken to its dashboard', async () => {
    SESSIONS.INDIVIDUAL_USER();
    previewOk();
    const rec = recorder();
    server.use(
      http.post(`${API}/organization-invitations/:token/accept`, async ({ request }) => {
        await rec.record(request);
        return ok(ACCEPTED);
      })
    );
    actAsOrganization(COMPANY, 'recruiter');
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Accept Invitation' }));
    expect(await screen.findByText('Invitation accepted')).toBeInTheDocument();
    expect(screen.getByText('Taking you to Acme Hiring...')).toBeInTheDocument();
    expect(rec.calls[0].path).toBe(`/organization-invitations/${TOKEN}/accept`);
    await waitFor(() => expect(currentLocation()).toBe(`/organizations/${ORG}/dashboard`), { timeout: 3000 });
    expect(localStorage.getItem('activeOrganizationId')).toBe(ORG);
  });

  it('[TC-FE-ORG-073] accepting with a different account explains the mismatch and offers to log out and switch account', async () => {
    SESSIONS.INDIVIDUAL_USER();
    previewOk();
    server.use(http.post(`${API}/organization-invitations/:token/accept`, () => fail(403, 'This invitation was sent to a different email address')));
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Accept Invitation' }));
    expect(await screen.findByText('This invitation was sent to a different email address')).toBeInTheDocument();
    expect(screen.getByText(/You're signed in as individual@qa\.example\.com/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Log out and switch account' }));
    expect(await screen.findByRole('button', { name: 'Set Password & Activate' })).toBeInTheDocument();
    expect(localStorage.getItem('authToken')).toBeNull();
    expect(screen.queryByText('This invitation was sent to a different email address')).not.toBeInTheDocument();
  });

  it('[TC-FE-ORG-074] an unverified account is told to verify its email first (QA-BL-042)', async () => {
    SESSIONS.INDIVIDUAL_USER();
    previewOk();
    server.use(http.post(`${API}/organization-invitations/:token/accept`, () => fail(403, 'Please verify your email before accepting this invitation', 'EMAIL_NOT_VERIFIED')));
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Accept Invitation' }));
    expect(await screen.findByText(/enter the code we emailed to individual@qa\.example\.com/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Log out and switch account' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accept Invitation' })).toBeEnabled();
  });

  it('[TC-FE-ORG-075] account activation enforces an 8-character minimum and matching confirmation before calling the API', async () => {
    SESSIONS.GUEST();
    previewOk();
    const rec = recorder();
    server.use(
      http.post(`${API}/organization-invitations/:token/activate`, async ({ request }) => {
        await rec.record(request);
        return fail(500, 'should not be called');
      })
    );
    const { user, container } = renderPage();
    await screen.findByRole('button', { name: 'Set Password & Activate' });
    const form = container.querySelector('form') as HTMLFormElement;
    form.noValidate = true; // exercise the page's own checks, not the browser's minLength
    await user.type(screen.getByPlaceholderText('New password'), 'short7!');
    await user.type(screen.getByPlaceholderText('Confirm password'), 'short7!');
    await user.click(screen.getByRole('button', { name: 'Set Password & Activate' }));
    expect(await screen.findByText('Password must be at least 8 characters.')).toBeInTheDocument();
    await user.clear(screen.getByPlaceholderText('New password'));
    await user.type(screen.getByPlaceholderText('New password'), 'longenough1');
    await user.clear(screen.getByPlaceholderText('Confirm password'));
    await user.type(screen.getByPlaceholderText('Confirm password'), 'longenough2');
    await user.click(screen.getByRole('button', { name: 'Set Password & Activate' }));
    expect(await screen.findByText('Passwords do not match.')).toBeInTheDocument();
    expect(rec.calls).toHaveLength(0);
  });

  it('[TC-FE-ORG-076] a new invitee activates their account: signed in with the returned token and taken to the organization', async () => {
    // Session handlers that recognise the token the activation will return; start signed out.
    signedInSession({ user: USERS.recruiter, memberships: [{ organization: COMPANY, role: 'recruiter' }], token: 'qa-activated-token' });
    localStorage.removeItem('authToken');
    localStorage.removeItem('activeOrganizationId');
    previewOk();
    const rec = recorder();
    server.use(
      http.post(`${API}/organization-invitations/:token/activate`, async ({ request }) => {
        await rec.record(request);
        return ok({ token: 'qa-activated-token', user: USERS.recruiter, ...ACCEPTED });
      })
    );
    const { user } = renderPage();
    await user.type(await screen.findByPlaceholderText('New password'), 'Str0ngPass!');
    await user.type(screen.getByPlaceholderText('Confirm password'), 'Str0ngPass!');
    await user.click(screen.getByRole('button', { name: 'Set Password & Activate' }));
    expect(await screen.findByText('Invitation accepted')).toBeInTheDocument();
    expect(rec.calls[0].body).toEqual({ password: 'Str0ngPass!' });
    expect(localStorage.getItem('authToken')).toBe('qa-activated-token');
    await waitFor(() => expect(currentLocation()).toBe(`/organizations/${ORG}/dashboard`), { timeout: 3000 });
  });

  it('[TC-FE-ORG-077] activation for an existing account is refused with the server message pointing to login', async () => {
    SESSIONS.GUEST();
    previewOk();
    server.use(http.post(`${API}/organization-invitations/:token/activate`, () => fail(400, 'This account already has a password. Please log in to accept the invitation.')));
    const { user } = renderPage();
    await user.type(await screen.findByPlaceholderText('New password'), 'Str0ngPass!');
    await user.type(screen.getByPlaceholderText('Confirm password'), 'Str0ngPass!');
    await user.click(screen.getByRole('button', { name: 'Set Password & Activate' }));
    expect(await screen.findByText('This account already has a password. Please log in to accept the invitation.')).toBeInTheDocument();
    expect(localStorage.getItem('authToken')).toBeNull();
    expect(screen.getByRole('button', { name: 'Set Password & Activate' })).toBeEnabled();
  });

  it('[TC-FE-ORG-078] a server failure while accepting shows the error and allows a retry', async () => {
    SESSIONS.INDIVIDUAL_USER();
    previewOk();
    let attempts = 0;
    server.use(
      http.post(`${API}/organization-invitations/:token/accept`, () => {
        attempts += 1;
        return attempts === 1 ? fail(500, 'Internal server error') : ok(ACCEPTED);
      })
    );
    actAsOrganization(COMPANY, 'recruiter');
    const { user } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Accept Invitation' }));
    expect(await screen.findByText('Internal server error')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Accept Invitation' }));
    expect(await screen.findByText('Invitation accepted')).toBeInTheDocument();
    expect(attempts).toBe(2);
  });
});
