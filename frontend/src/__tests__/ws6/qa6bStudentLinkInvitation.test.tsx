import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import InstituteStudentDetailPage from '../../pages/institute/InstituteStudentDetailPage';
import StudentLinkInvitationPage from '../../pages/StudentLinkInvitationPage';
import { renderWithProviders } from '../../test/render';
import { API, SESSIONS, fail, ok, server } from '../../test/fakeBackend';
import type { StudentLinkInvitation } from '../../api/instituteApi';
import {
  instPath,
  instituteSession,
  makeBatch,
  makeBranch,
  makeCourse,
  makeStudent,
  pagination,
  recorder,
  settle,
  trackNetwork,
  type InstituteRole,
} from './helpers';

trackNetwork();

const ROUTE = '/organizations/:organizationId/institute/students/:studentId';
const TOKEN = 'link-token-abc';

const invitation = (o: Partial<StudentLinkInvitation> = {}): StudentLinkInvitation => ({
  id: 'inv-1',
  studentId: 'st-1',
  email: 'asha@qa.example.com',
  status: 'pending',
  expiresAt: '2026-12-30T10:00:00.000Z',
  lastSentAt: '2026-12-23T10:00:00.000Z',
  sendCount: 1,
  ...o,
});

function setupDetail(opts: { role?: InstituteRole; initial?: StudentLinkInvitation | null } = {}) {
  instituteSession(opts.role ?? 'owner');
  const rec = recorder();
  let current: StudentLinkInvitation | null = opts.initial === undefined ? null : opts.initial;
  const student = makeStudent({ email: 'asha@qa.example.com' });
  server.use(
    http.get(`${API}/organizations/:id/courses`, () => ok({ courses: [makeCourse()], pagination: pagination(1, 1, 100) })),
    http.get(`${API}/organizations/:id/branches`, () => ok({ branches: [makeBranch()], pagination: pagination(1, 1, 100) })),
    http.get(`${API}/organizations/:id/batches`, () => ok({ batches: [makeBatch()], pagination: pagination(1, 1, 100) })),
    http.get(`${API}/organizations/:id/students/:studentId`, () => ok({ student })),
    http.get(`${API}/organizations/:id/students/:studentId/link-invitation`, () => ok({ invitation: current })),
    http.post(`${API}/organizations/:id/students/:studentId/link-invitation`, async ({ request }) => {
      await rec.record(request);
      current = invitation();
      return HttpResponse.json({ success: true, message: 'Link invitation sent', data: { invitation: current } });
    }),
    http.post(`${API}/organizations/:id/students/:studentId/link-invitation/resend`, async ({ request }) => {
      await rec.record(request);
      current = invitation({ sendCount: 2 });
      return HttpResponse.json({ success: true, message: 'Link invitation sent again', data: { invitation: current } });
    }),
    http.post(`${API}/organizations/:id/students/:studentId/link-invitation/revoke`, async ({ request }) => {
      await rec.record(request);
      current = invitation({ status: 'revoked', revokedAt: '2026-12-24T10:00:00.000Z' });
      return HttpResponse.json({ success: true, message: 'Link invitation revoked', data: { invitation: current } });
    })
  );
  const view = renderWithProviders(<InstituteStudentDetailPage />, { path: instPath('/institute/students/st-1'), route: ROUTE });
  return { ...view, rec };
}

const renderPublic = () =>
  renderWithProviders(<StudentLinkInvitationPage />, { path: `/student-link/${TOKEN}`, route: '/student-link/:token' });

function previewOk() {
  server.use(
    http.get(`${API}/student-link-invitations/:token`, () =>
      ok({ institute: { name: 'Bright Institute' }, email: 'a***@qa.example.com', expiresAt: '2026-12-30T10:00:00.000Z' })
    )
  );
}

describe('Student link invitation — institute student detail (QA-6B)', () => {
  it('[TC-QA6B-STU-030] with no invitation the owner sees "No link invitation has been sent", sends one and sees it pending with the server message', async () => {
    const { user, rec } = setupDetail();
    await settle();
    const panel = await screen.findByTestId('student-link-invitation');
    expect(panel).toHaveTextContent('No link invitation has been sent.');
    await user.click(screen.getByRole('button', { name: 'Send Link Invitation' }));
    expect(await screen.findByText('Link invitation sent')).toBeInTheDocument();
    expect(rec.calls).toHaveLength(1);
    expect(rec.calls[0].path).toMatch(/\/students\/st-1\/link-invitation$/);
    expect(panel).toHaveTextContent(/pending/i);
    expect(panel).toHaveTextContent('Sent to asha@qa.example.com');
    expect(screen.getByRole('button', { name: 'Resend Invitation' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revoke Invitation' })).toBeInTheDocument();
  });

  it('[TC-QA6B-STU-031] a pending invitation can be resent and revoked (after confirmation); a server refusal is shown in an alert', async () => {
    const { user, rec } = setupDetail({ initial: invitation() });
    await settle();
    await user.click(await screen.findByRole('button', { name: 'Resend Invitation' }));
    expect(await screen.findByText('Link invitation sent again')).toBeInTheDocument();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await user.click(screen.getByRole('button', { name: 'Revoke Invitation' }));
    expect(await screen.findByText('Link invitation revoked')).toBeInTheDocument();
    expect(confirm).toHaveBeenCalled();
    confirm.mockRestore();
    expect(screen.getByTestId('student-link-invitation')).toHaveTextContent(/revoked/i);
    expect(rec.calls.map((c) => c.path.split('/').slice(-1)[0])).toEqual(['resend', 'revoke']);

    server.use(
      http.post(`${API}/organizations/:id/students/:studentId/link-invitation`, () =>
        fail(409, 'This student is already linked to an account', 'STUDENT_ALREADY_LINKED')
      )
    );
    await user.click(screen.getByRole('button', { name: 'Send Link Invitation' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This student is already linked to an account');
  });

  it('[TC-QA6B-STU-032] a role without organization:update sees the invitation status but no Send, Resend or Revoke actions', async () => {
    setupDetail({ role: 'trainer', initial: invitation({ status: 'declined', declinedAt: '2026-12-24T10:00:00.000Z' }) });
    await settle();
    const panel = await screen.findByTestId('student-link-invitation');
    await waitFor(() => expect(panel).toHaveTextContent(/declined/i));
    expect(screen.queryByRole('button', { name: /Send Link Invitation|Resend Invitation|Revoke Invitation/ })).not.toBeInTheDocument();
  });
});

describe('Student link invitation — public accept page (QA-6B)', () => {
  it('[TC-QA6B-STU-033] a signed-out visitor sees the institute, masked email and expiry and is asked to log in; no accept or decline is offered', async () => {
    SESSIONS.GUEST();
    previewOk();
    renderPublic();
    expect(await screen.findByText('Link your account')).toBeInTheDocument();
    expect(screen.getByText('Bright Institute')).toBeInTheDocument();
    expect(screen.getByText(/Invited email: a\*\*\*@qa\.example\.com/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '/login');
    expect(screen.queryByRole('button', { name: /Accept|Decline/ })).not.toBeInTheDocument();
  });

  it('[TC-QA6B-STU-034] a signed-in account holder accepts and sees "Account linked" with a link to the student portal', async () => {
    SESSIONS.INDIVIDUAL_USER();
    previewOk();
    const rec = recorder();
    server.use(
      http.post(`${API}/student-link-invitations/:token/accept`, async ({ request }) => {
        await rec.record(request);
        return ok({ status: 'accepted', institute: { id: 'inst-1', name: 'Bright Institute' } });
      })
    );
    const { user } = renderPublic();
    await user.click(await screen.findByRole('button', { name: 'Accept and Link Account' }));
    expect(await screen.findByText('Account linked')).toBeInTheDocument();
    expect(rec.calls[0].path).toBe(`/student-link-invitations/${TOKEN}/accept`);
    expect(screen.getByRole('link', { name: 'Go to Student Portal' })).toHaveAttribute('href', '/student');
  });

  it('[TC-QA6B-STU-035] a mismatched account sees the server message and a switch-account action; an unverified account sees the verify hint', async () => {
    SESSIONS.INDIVIDUAL_USER();
    previewOk();
    server.use(
      http.post(`${API}/student-link-invitations/:token/accept`, () =>
        fail(403, 'This invitation was sent to a different email address. Sign in with the invited email address to respond.', 'STUDENT_LINK_EMAIL_MISMATCH')
      )
    );
    const { user } = renderPublic();
    await user.click(await screen.findByRole('button', { name: 'Accept and Link Account' }));
    expect(await screen.findByText(/sent to a different email address/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Log out and switch account' })).toBeInTheDocument();

    server.use(http.post(`${API}/student-link-invitations/:token/accept`, () => fail(403, 'Please verify your email to continue', 'EMAIL_NOT_VERIFIED')));
    await user.click(screen.getByRole('button', { name: 'Accept and Link Account' }));
    expect(await screen.findByText(/Verify your email address first/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Log out and switch account' })).not.toBeInTheDocument();
  });

  it('[TC-QA6B-STU-036] declining (after confirmation) shows "Invitation declined"; an unusable token shows the server reason', async () => {
    SESSIONS.INDIVIDUAL_USER();
    previewOk();
    server.use(http.post(`${API}/student-link-invitations/:token/decline`, () => ok({ status: 'declined' })));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { user, unmount } = renderPublic();
    await user.click(await screen.findByRole('button', { name: 'Decline' }));
    expect(await screen.findByText('Invitation declined')).toBeInTheDocument();
    confirm.mockRestore();
    unmount();

    server.use(
      http.get(`${API}/student-link-invitations/:token`, () =>
        fail(410, 'This invitation can no longer be used. Ask your institute to send a new one.', 'STUDENT_LINK_INVITATION_NOT_USABLE')
      )
    );
    renderPublic();
    expect(await screen.findByText('Invitation unavailable')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Ask your institute to send a new one.');
  });
});
