// QA-BL-167 — Organization pages (members, dashboard, profile, settings) show
// "Loading organization..." forever for an organization the user cannot access.
// setActiveOrganization fails and clears the active organization, so
// activeOrganizationId never equals the URL id and isSyncing stays true; the
// "Couldn't load organization" branch is unreachable. Same root cause as QA-BL-167
// (employer pages); this file covers the M06 organization pages.
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import OrganizationMembersPage from '../../pages/OrganizationMembersPage';
import OrganizationSettingsPage from '../../pages/OrganizationSettingsPage';
import { renderWithProviders, currentLocation } from '../../test/render';
import { SESSIONS } from '../../test/fakeBackend';
import { settle } from '../ws4/helpers';

describe('QA-BL-167 inaccessible organization on organization pages', () => {
  it('[TC-FE-ORG-091] Members for an organization the owner does not belong to explains it and offers a way back', async () => {
    SESSIONS.COMPANY_OWNER();
    const { user } = renderWithProviders(<OrganizationMembersPage />, {
      path: '/organizations/org-foreign/members',
      route: '/organizations/:organizationId/members',
    });
    await settle(100, 3000);
    expect(screen.queryByText('Loading organization...')).not.toBeInTheDocument();
    expect(screen.getByText("Couldn't load organization")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back to Dashboard' }));
    expect(currentLocation()).toBe('/dashboard');
  });

  it('[TC-FE-ORG-092] Settings for an inaccessible organization does not spin forever', async () => {
    SESSIONS.COMPANY_OWNER();
    renderWithProviders(<OrganizationSettingsPage />, {
      path: '/organizations/org-foreign/settings',
      route: '/organizations/:organizationId/settings',
    });
    await settle(100, 3000);
    expect(screen.queryByText('Loading organization...')).not.toBeInTheDocument();
    expect(screen.getByText("Couldn't load organization")).toBeInTheDocument();
  });
});
