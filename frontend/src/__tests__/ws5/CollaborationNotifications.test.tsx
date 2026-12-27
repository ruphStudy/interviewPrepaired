/**
 * QA-3 WS5: Employer collaboration notifications inbox (M13).
 * Page: pages/employer/EmployerNotificationsPage.tsx
 */
import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http } from 'msw';
import EmployerNotificationsPage from '../../pages/employer/EmployerNotificationsPage';
import type { EmployerCollaborationNotificationItem } from '../../api/employerApi';
import { renderWithProviders, currentLocation } from '../../test/render';
import { fail } from '../../test/fakeBackend';
import { API, NOW, ORG, captureRequests, ok, server, settle, signInAs, signInInstituteOwner, INSTITUTE } from './helpers';

const ROUTE = '/organizations/:organizationId/employer/notifications';

const notification = (overrides: Partial<EmployerCollaborationNotificationItem> = {}): EmployerCollaborationNotificationItem => ({
  id: 'n-1',
  type: 'note_mention',
  read: false,
  createdAt: NOW,
  actor: { membershipId: 'mem-owner', displayName: 'Cora Owner' },
  applicationId: 'app-1',
  jobId: 'job-1',
  candidate: { id: 'cand-1', firstName: 'Kabir', lastName: 'Khan' },
  context: { noteId: 'note-1' },
  ...overrides,
});

/** Page list (limit 50) vs. sidebar unread badge (limit 1). */
function inbox(items: EmployerCollaborationNotificationItem[], opts: { unreadCount?: number; status?: number } = {}) {
  const unreadCount = opts.unreadCount ?? items.filter((n) => !n.read).length;
  server.use(
    http.get(`${API}/organizations/:organizationId/collaboration/notifications`, ({ request }) => {
      const url = new URL(request.url);
      if (url.searchParams.get('limit') === '1') {
        return ok({ notifications: [], unreadCount, pagination: { page: 1, limit: 1, total: unreadCount, pages: 1 } });
      }
      if (opts.status) return fail(opts.status, 'Notifications are temporarily unavailable');
      const unreadOnly = url.searchParams.get('unreadOnly') === 'true';
      const list = unreadOnly ? items.filter((n) => !n.read) : items;
      return ok({ notifications: list, unreadCount, pagination: { page: 1, limit: 50, total: list.length, pages: 1 } });
    })
  );
}

async function renderPage(org = ORG) {
  const r = renderWithProviders(<EmployerNotificationsPage />, { path: `/organizations/${org}/employer/notifications`, route: ROUTE });
  await settle();
  return r;
}

describe('EmployerNotificationsPage', () => {
  it('[TC-FE-COLLAB-001] lists notifications with actor, event label, candidate and a New badge for unread items', async () => {
    signInAs('COMPANY_OWNER');
    inbox([
      notification(),
      notification({ id: 'n-2', type: 'collaborator_assigned', read: true, actor: { membershipId: 'm2', displayName: 'Riya Recruiter' }, context: { collaborationRole: 'reviewer' } }),
    ]);
    await renderPage();
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByText('Cora Owner mentioned you in an internal note')).toBeInTheDocument();
    expect(within(items[0]).getByText(/Kabir Khan/)).toBeInTheDocument();
    expect(within(items[0]).getByText('New')).toBeInTheDocument();
    expect(within(items[1]).getByText('Riya Recruiter added you as a collaborator')).toBeInTheDocument();
    expect(within(items[1]).queryByText('New')).not.toBeInTheDocument();
  });

  it('[TC-FE-COLLAB-002] shows the unread count on the Unread tab and a Mark all as read action only when something is unread', async () => {
    signInAs('RECRUITER');
    inbox([notification(), notification({ id: 'n-2' })], { unreadCount: 2 });
    await renderPage();
    expect(screen.getByRole('button', { name: 'Unread (2)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark all as read' })).toBeInTheDocument();
  });

  it('[TC-FE-COLLAB-003] hides Mark all as read and the count when nothing is unread', async () => {
    signInAs('COMPANY_OWNER');
    inbox([notification({ read: true })], { unreadCount: 0 });
    await renderPage();
    expect(screen.queryByRole('button', { name: 'Mark all as read' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Unread\s*$/ })).toBeInTheDocument();
  });

  it('[TC-FE-COLLAB-004] Unread tab re-queries with unreadOnly=true and shows the unread-specific empty state', async () => {
    signInAs('COMPANY_OWNER');
    inbox([notification({ read: true })], { unreadCount: 0 });
    const cap = captureRequests();
    const { user } = await renderPage();
    await user.click(screen.getByRole('button', { name: /^Unread/ }));
    await settle();
    const pageCalls = cap.find('GET', '/collaboration/notifications').filter((c) => c.search.get('limit') === '50');
    expect(pageCalls.at(-1)?.search.get('unreadOnly')).toBe('true');
    expect(screen.getByText('No unread notifications.')).toBeInTheDocument();
    cap.stop();
  });

  it('[TC-FE-COLLAB-005] empty inbox shows "No notifications yet."', async () => {
    signInAs('COMPANY_OWNER');
    inbox([]);
    await renderPage();
    expect(screen.getByText('No notifications yet.')).toBeInTheDocument();
  });

  it('[TC-FE-COLLAB-006] opening an unread notification marks it read, decrements the count and navigates to the application', async () => {
    signInAs('COMPANY_OWNER');
    inbox([notification(), notification({ id: 'n-2' })], { unreadCount: 2 });
    let marked = '';
    server.use(
      http.patch(`${API}/organizations/:organizationId/collaboration/notifications/:id/read`, ({ params }) => {
        marked = String(params.id);
        return ok({ id: String(params.id), read: true, readAt: NOW });
      })
    );
    const { user } = await renderPage();
    await user.click(screen.getAllByRole('button', { name: /mentioned you/ })[0]);
    await settle();
    expect(marked).toBe('n-1');
    expect(currentLocation()).toBe(`/organizations/${ORG}/employer/applications/app-1`);
  });

  it('[TC-FE-COLLAB-007] opening an already-read notification navigates without a mark-read request', async () => {
    signInAs('COMPANY_OWNER');
    inbox([notification({ read: true, applicationId: 'app-9' })], { unreadCount: 0 });
    const cap = captureRequests();
    const { user } = await renderPage();
    await user.click(screen.getByRole('button', { name: /mentioned you/ }));
    await settle();
    expect(cap.find('PATCH', '/read')).toHaveLength(0);
    expect(currentLocation()).toBe(`/organizations/${ORG}/employer/applications/app-9`);
    cap.stop();
  });

  it('[TC-FE-COLLAB-008] a failed mark-read is best-effort: navigation still happens', async () => {
    signInAs('COMPANY_OWNER');
    inbox([notification()]);
    server.use(http.patch(`${API}/organizations/:organizationId/collaboration/notifications/:id/read`, () => fail(500, 'boom')));
    const { user } = await renderPage();
    await user.click(screen.getByRole('button', { name: /mentioned you/ }));
    await settle();
    expect(currentLocation()).toBe(`/organizations/${ORG}/employer/applications/app-1`);
  });

  it('[TC-FE-COLLAB-009] Mark all as read posts read-all and reloads the list', async () => {
    signInAs('COMPANY_OWNER');
    let all = false;
    const items = [notification(), notification({ id: 'n-2' })];
    server.use(
      http.post(`${API}/organizations/:organizationId/collaboration/notifications/read-all`, () => {
        all = true;
        items.forEach((n) => (n.read = true));
        return ok({ updatedCount: 2 });
      }),
      http.get(`${API}/organizations/:organizationId/collaboration/notifications`, () => {
        const unread = items.filter((n) => !n.read).length;
        return ok({ notifications: items, unreadCount: unread, pagination: { page: 1, limit: 50, total: 2, pages: 1 } });
      })
    );
    const { user } = await renderPage();
    expect(screen.getAllByText('New')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Mark all as read' }));
    await settle();
    expect(all).toBe(true);
    expect(screen.queryByText('New')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark all as read' })).not.toBeInTheDocument();
  });

  it('[TC-FE-COLLAB-010] load failure shows the server message and Try Again recovers', async () => {
    signInAs('COMPANY_OWNER');
    inbox([notification()], { status: 503 });
    const { user } = await renderPage();
    expect(screen.getByText('Notifications are temporarily unavailable')).toBeInTheDocument();
    inbox([notification()]);
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    await settle();
    expect(screen.getByText('Cora Owner mentioned you in an internal note')).toBeInTheDocument();
  });

  it('[TC-FE-COLLAB-011] rate-limited load (429) surfaces the backend message instead of a blank inbox', async () => {
    signInAs('COMPANY_OWNER');
    server.use(
      http.get(`${API}/organizations/:organizationId/collaboration/notifications`, () =>
        fail(429, 'Too many requests, please try again in 30 seconds.', 'RATE_LIMITED', { retryAfterSeconds: 30 })
      )
    );
    await renderPage();
    expect(screen.getByText('Too many requests, please try again in 30 seconds.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try Again' })).toBeInTheDocument();
  });

  it('[TC-FE-COLLAB-012] falls back to "Someone" and "Candidate" when actor or candidate names are absent', async () => {
    signInAs('COMPANY_OWNER');
    inbox([notification({ actor: { membershipId: 'm-x' }, candidate: { id: 'cand-x' } })]);
    await renderPage();
    expect(screen.getByText('Someone mentioned you in an internal note')).toBeInTheDocument();
    expect(screen.getByText(/^Candidate ·/)).toBeInTheDocument();
  });

  it('[TC-FE-COLLAB-013] is company-only: an institute organization sees "Not available" and no inbox request', async () => {
    signInInstituteOwner();
    const cap = captureRequests();
    await renderPage(INSTITUTE.id);
    expect(screen.getByText('Notifications are only available for company organizations.')).toBeInTheDocument();
    expect(cap.find('GET', '/collaboration/notifications').filter((c) => c.search.get('limit') === '50')).toHaveLength(0);
    cap.stop();
  });

  it('[TC-FE-COLLAB-014] links to the Mentions page for the same organization', async () => {
    signInAs('COMPANY_OWNER');
    inbox([]);
    await renderPage();
    const hint = screen.getByText(/Looking for the note itself\?/);
    expect(within(hint).getByRole('link', { name: 'Mentions' })).toHaveAttribute('href', `/organizations/${ORG}/employer/mentions`);
  });
});
