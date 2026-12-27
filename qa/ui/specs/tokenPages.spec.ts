/**
 * QA Phase 4: public token pages — password reset and email verification (M01), organization invitation
 * acceptance (M06) and the public candidate interview invitation (M15): each valid, invalid, loading and
 * step state, as a signed-out visitor (and a signed-in invitee where the page differs).
 */
import type { Page } from '@playwright/test';
import { http } from '../support/msw';
import { screenSuite } from '../support/screens';
import { API, expect, fail, ok, type App } from '../support/test';
import { CONSENT, acceptInviteHandlers, hang, interviewInviteHandlers } from '../support/fixtures/organization';

const use = (...handlers: Parameters<App['api']['use']>) => (app: App) => void app.api.use(...handlers);
const heading = (name: string | RegExp) => (page: Page) => expect(page.getByRole('heading', { name }).first()).toBeVisible();

// ---------------------------------------------------------------------------
// Reset password and verify email (AuthLayout)
// ---------------------------------------------------------------------------

screenSuite('Password reset and email verification', [
  {
    id: 'TC-UI-TOK-001',
    title: 'Reset password form',
    path: '/reset-password/qa-reset-token',
    role: 'GUEST',
    ready: async (page) => {
      await heading('Reset your password')(page);
      await expect(page.getByLabel('New Password', { exact: true })).toBeVisible();
    },
  },
  {
    id: 'TC-UI-TOK-002',
    title: 'Reset password invalid token',
    path: '/reset-password/qa-expired-token',
    role: 'GUEST',
    setup: use(http.put(`${API}/auth/reset-password/:token`, () => fail(400, 'This reset link is invalid or has expired. Please request a new one.'))),
    ready: async (page) => {
      await heading('Reset your password')(page);
      await page.getByLabel('New Password', { exact: true }).fill('Sup3r-secret-pass');
      await page.getByLabel('Confirm New Password').fill('Sup3r-secret-pass');
      await page.getByRole('button', { name: 'Reset Password' }).click();
      await expect(page.getByRole('alert')).toContainText('invalid or has expired');
    },
  },
  {
    id: 'TC-UI-TOK-003',
    title: 'Reset password mismatch validation',
    path: '/reset-password/qa-reset-token',
    role: 'GUEST',
    ready: async (page) => {
      await heading('Reset your password')(page);
      await page.getByLabel('New Password', { exact: true }).fill('Sup3r-secret-pass');
      await page.getByLabel('Confirm New Password').fill('Different-pass-1');
      await page.getByRole('button', { name: 'Reset Password' }).click();
      await expect(page.getByRole('alert')).toContainText('Passwords do not match');
    },
  },
  {
    id: 'TC-UI-TOK-004',
    title: 'Verify email success',
    path: '/verify-email/qa-verify-token',
    role: 'GUEST',
    setup: use(http.get(`${API}/auth/verify-email/:token`, () => ok({ status: 'verified' }))),
    ready: heading('Email verified!'),
  },
  {
    id: 'TC-UI-TOK-005',
    title: 'Verify email invalid link',
    path: '/verify-email/qa-bad-token',
    role: 'GUEST',
    setup: use(http.get(`${API}/auth/verify-email/:token`, () => fail(400, 'This verification link is invalid or has already been used', 'EMAIL_VERIFICATION_INVALID'))),
    ready: heading('Invalid link'),
  },
  {
    id: 'TC-UI-TOK-006',
    title: 'Verify email expired link',
    path: '/verify-email/qa-old-token',
    role: 'GUEST',
    setup: use(http.get(`${API}/auth/verify-email/:token`, () => fail(400, 'This verification link has expired.', 'EMAIL_VERIFICATION_EXPIRED'))),
    ready: heading('Link expired'),
  },
  {
    id: 'TC-UI-TOK-007',
    title: 'Verify email verifying',
    path: '/verify-email/qa-slow-token',
    role: 'GUEST',
    settle: false,
    setup: use(hang('get', '/auth/verify-email/:token')),
    ready: heading('Verifying your email...'),
  },
  {
    id: 'TC-UI-TOK-008',
    title: 'Verify email success signed in',
    path: '/verify-email/qa-verify-token',
    role: 'INDIVIDUAL_USER',
    setup: use(http.get(`${API}/auth/verify-email/:token`, () => ok({ status: 'verified' }))),
    ready: async (page) => {
      await heading('Email verified!')(page);
      await expect(page.getByRole('button', { name: 'Go to Dashboard' })).toBeVisible();
    },
  },
]);

// ---------------------------------------------------------------------------
// Organization invitation acceptance
// ---------------------------------------------------------------------------

screenSuite('Accept organization invitation', [
  {
    id: 'TC-UI-TOK-009',
    title: 'Accept invitation guest activation',
    path: '/accept-invite/qa-invite-token',
    role: 'GUEST',
    visual: true,
    setup: use(...acceptInviteHandlers()),
    ready: async (page) => {
      await heading("You've been invited")(page);
      await expect(page.getByRole('button', { name: 'Set Password & Activate' })).toBeVisible();
    },
  },
  {
    id: 'TC-UI-TOK-010',
    title: 'Accept invitation signed in',
    path: '/accept-invite/qa-invite-token',
    role: 'INDIVIDUAL_USER',
    setup: use(...acceptInviteHandlers()),
    ready: async (page) => {
      await heading("You've been invited")(page);
      await expect(page.getByRole('button', { name: 'Accept Invitation' })).toBeVisible();
    },
  },
  {
    id: 'TC-UI-TOK-011',
    title: 'Accept invitation wrong account error',
    path: '/accept-invite/qa-invite-token',
    role: 'INDIVIDUAL_USER',
    setup: use(
      http.post(`${API}/organization-invitations/:token/accept`, () => fail(403, 'This invitation was sent to a different email address')),
      ...acceptInviteHandlers()
    ),
    ready: async (page) => {
      await heading("You've been invited")(page);
      await page.getByRole('button', { name: 'Accept Invitation' }).click();
      await expect(page.getByRole('button', { name: 'Log out and switch account' })).toBeVisible();
    },
  },
  {
    id: 'TC-UI-TOK-012',
    title: 'Accept invitation unavailable',
    path: '/accept-invite/qa-revoked-token',
    role: 'GUEST',
    setup: use(http.get(`${API}/organization-invitations/:token`, () => fail(410, 'This invitation has expired'))),
    ready: async (page) => {
      await heading('Invitation unavailable')(page);
      await expect(page.getByText('This invitation has expired')).toBeVisible();
    },
  },
  {
    id: 'TC-UI-TOK-013',
    title: 'Accept invitation loading',
    path: '/accept-invite/qa-slow-token',
    role: 'GUEST',
    settle: false,
    setup: use(hang('get', '/organization-invitations/:token')),
    ready: (page) => expect(page.getByText('Loading invitation...')).toBeVisible(),
  },
]);

// ---------------------------------------------------------------------------
// Public candidate interview invitation
// ---------------------------------------------------------------------------

const INVITE = '/candidate/interview-invite/qa-raw-invite-token';

screenSuite('Candidate interview invitation', [
  {
    id: 'TC-UI-TOK-014',
    title: 'Interview invitation details',
    path: INVITE,
    role: 'GUEST',
    setup: use(...interviewInviteHandlers()),
    ready: async (page) => {
      await heading(/you've been invited to interview/)(page);
      await expect(page.getByRole('button', { name: 'Accept Interview Invitation' })).toBeVisible();
    },
  },
  {
    id: 'TC-UI-TOK-015',
    title: 'Interview invitation consent',
    path: INVITE,
    role: 'GUEST',
    visual: true,
    setup: use(...interviewInviteHandlers({ invitation: 'accepted' })),
    ready: async (page) => {
      await heading('Before you begin')(page);
      await expect(page.getByRole('button', { name: 'I Acknowledge & Continue' })).toBeDisabled();
    },
  },
  {
    id: 'TC-UI-TOK-016',
    title: 'Interview invitation prepare interview',
    path: INVITE,
    role: 'GUEST',
    setup: use(...interviewInviteHandlers({ invitation: 'accepted', consent: { ...CONSENT, alreadyConsented: true } })),
    ready: async (page) => {
      await heading('Invitation accepted')(page);
      await expect(page.getByRole('button', { name: 'Prepare Interview' })).toBeVisible();
    },
  },
  {
    id: 'TC-UI-TOK-017',
    title: 'Interview invitation session prepared',
    path: INVITE,
    role: 'GUEST',
    setup: use(...interviewInviteHandlers({ invitation: 'accepted', consent: { ...CONSENT, alreadyConsented: true }, session: true })),
    ready: async (page) => {
      await expect(page.getByText('Interview session prepared')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Prepare Assessment Questions' })).toBeVisible();
    },
  },
  {
    id: 'TC-UI-TOK-018',
    title: 'Interview invitation unavailable',
    path: INVITE,
    role: 'GUEST',
    setup: use(...interviewInviteHandlers({ invitationResponse: () => fail(410, 'This invitation has been revoked by the employer') })),
    ready: async (page) => {
      await heading('Invitation unavailable')(page);
      await expect(page.getByText('This invitation has been revoked by the employer')).toBeVisible();
    },
  },
  {
    id: 'TC-UI-TOK-019',
    title: 'Interview invitation expired',
    path: INVITE,
    role: 'GUEST',
    setup: use(...interviewInviteHandlers({ invitationResponse: () => fail(410, 'This invitation has expired') })),
    ready: heading('Invitation expired'),
  },
  {
    id: 'TC-UI-TOK-020',
    title: 'Interview invitation loading',
    path: INVITE,
    role: 'GUEST',
    settle: false,
    setup: use(hang('get', '/public/employer-interview-invitations/:token')),
    ready: (page) => expect(page.getByText('Loading invitation...')).toBeVisible(),
  },
]);
