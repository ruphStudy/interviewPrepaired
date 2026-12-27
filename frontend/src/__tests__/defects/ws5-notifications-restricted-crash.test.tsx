// QA-BL-166: the Notifications page crashes (blank screen) for a member without candidates:view
// as soon as the inbox holds an item, because the QA-BL-135 restricted payload has no `candidate` object.
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { http } from 'msw';
import EmployerNotificationsPage from '../../pages/employer/EmployerNotificationsPage';
import { renderWithProviders } from '../../test/render';
import { API, ok, server, settle, signInAs } from '../ws5/helpers';

describe('QA-BL-166 restricted notification items', () => {
  it('[TC-FE-COLLAB-024] a plain member sees their notification (actor and event) without candidate data instead of a crash', async () => {
    signInAs('ORG_MEMBER');
    // Exact backend shape for a caller without candidates:view (EmployerCollaborationNotificationService.listNotifications).
    server.use(
      http.get(`${API}/organizations/:organizationId/collaboration/notifications`, () =>
        ok({
          notifications: [
            {
              id: 'n-1',
              type: 'note_mention',
              read: false,
              createdAt: '2026-12-01T10:00:00.000Z',
              actor: { membershipId: 'mem-owner', displayName: 'Cora Owner' },
              applicationId: 'app-1',
              jobId: 'job-1',
              context: { noteId: 'note-1' },
              candidateDetailsRestricted: true,
            },
          ],
          unreadCount: 1,
          pagination: { page: 1, limit: 50, total: 1, pages: 1 },
        })
      )
    );
    renderWithProviders(<EmployerNotificationsPage />, {
      path: '/organizations/org-company/employer/notifications',
      route: '/organizations/:organizationId/employer/notifications',
    });
    await settle();
    expect(screen.getByText('Cora Owner mentioned you in an internal note')).toBeInTheDocument();
  });
});
