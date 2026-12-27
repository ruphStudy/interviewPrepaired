// QA-BL-167: opening an organization-scoped employer page for an organization the user cannot access
// (removed, wrong link, deleted org) shows "Loading organization..." forever. The page's
// "Couldn't load organization" branch is unreachable because activeOrganizationId never equals the URL id.
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import EmployerNotificationsPage from '../../pages/employer/EmployerNotificationsPage';
import EmployerKnowledgeBasesPage from '../../pages/employer/EmployerKnowledgeBasesPage';
import EmployerApplicationDetailPage from '../../pages/employer/EmployerApplicationDetailPage';
import { renderWithProviders, currentLocation } from '../../test/render';
import { server, settle, sidebarNotificationsHandler, signInAs } from '../ws5/helpers';

describe('QA-BL-167 inaccessible organization in the URL', () => {
  it('[TC-FE-COLLAB-015] Notifications for an inaccessible organization shows "Couldn\'t load organization" with a way back', async () => {
    signInAs('COMPANY_OWNER');
    server.use(sidebarNotificationsHandler());
    const { user } = renderWithProviders(<EmployerNotificationsPage />, {
      path: '/organizations/org-other/employer/notifications',
      route: '/organizations/:organizationId/employer/notifications',
    });
    await settle();
    expect(screen.queryByText('Loading organization...')).not.toBeInTheDocument();
    expect(screen.getByText("Couldn't load organization")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back to Dashboard' }));
    expect(currentLocation()).toBe('/dashboard');
  });

  it('[TC-FE-KB-030] Knowledge Base list for an inaccessible organization does not spin forever', async () => {
    signInAs('COMPANY_OWNER');
    server.use(sidebarNotificationsHandler());
    renderWithProviders(<EmployerKnowledgeBasesPage />, {
      path: '/organizations/org-other/employer/knowledge-base',
      route: '/organizations/:organizationId/employer/knowledge-base',
    });
    await settle();
    expect(screen.queryByText('Loading organization...')).not.toBeInTheDocument();
    expect(screen.getByText("Couldn't load organization")).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-090] Application detail for an inaccessible organization does not spin forever', async () => {
    signInAs('RECRUITER');
    server.use(sidebarNotificationsHandler());
    renderWithProviders(<EmployerApplicationDetailPage />, {
      path: '/organizations/org-other/employer/applications/app-1',
      route: '/organizations/:organizationId/employer/applications/:applicationId',
    });
    await settle();
    expect(screen.queryByText('Loading organization...')).not.toBeInTheDocument();
    expect(screen.getByText("Couldn't load organization")).toBeInTheDocument();
  });
});
