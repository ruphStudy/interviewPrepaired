// QA-BL-145 — The remembered active organization (localStorage
// activeOrganizationId) is never restored after a reload or in a new tab.
// OrganizationProvider's effect runs first while the session check is still
// pending (isAuthenticated=false) and its signed-out branch calls clearActive(),
// which deletes the stored id before initialize() can read it, so a user with
// several organizations is always switched back to the first one.
import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { COMPANY, INSTITUTE, signedInSession, USERS } from '../../test/fakeBackend';
import { renderWithProviders } from '../../test/render';
import { OrgProbe } from '../ws1/Probes';

describe('QA-BL-145 remembered active organization', () => {
  it('[TC-FE-NAV-061] a stored activeOrganizationId that is still accessible is restored on load', async () => {
    signedInSession({
      user: USERS.companyOwner,
      memberships: [
        { organization: COMPANY, role: 'owner' },
        { organization: INSTITUTE, role: 'trainer' },
      ],
      activeOrganizationId: INSTITUTE.id,
    });
    expect(localStorage.getItem('activeOrganizationId')).toBe('org-institute');
    renderWithProviders(<OrgProbe />);
    await waitFor(() => expect(screen.getByTestId('org-count').textContent).toBe('2'));
    await waitFor(() => expect(screen.getByTestId('org-active').textContent).not.toBe('personal'));
    expect(screen.getByTestId('org-active').textContent).toBe('org-institute');
    expect(screen.getByTestId('org-role').textContent).toBe('trainer');
    expect(localStorage.getItem('activeOrganizationId')).toBe('org-institute');
  });
});
