// QA-BL-156: in Organizations > Manage, if the newly selected organization's detail request fails,
// the panel keeps showing the PREVIOUS organization's name, status, owner and action buttons, while
// every action (Suspend, Change Owner, Revoke invite...) is sent for the newly selected organization id.
import { describe, expect, it, vi, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import OrganizationsAdminPage from '../../pages/OrganizationsAdminPage';
import { renderWithProviders } from '../../test/render';
import { API, SESSIONS, fail, ok, server } from '../../test/fakeBackend';

const org = (i: number) => ({
  id: `org-${i}`,
  name: `Org ${i}`,
  slug: `org-${i}`,
  type: 'institute',
  status: 'active',
  owner: { id: `o${i}`, name: `Owner ${i}`, email: `owner${i}@qa.example.com` },
  createdAt: '2026-12-01T00:00:00.000Z',
});

afterEach(() => vi.unstubAllGlobals());

describe('QA-BL-156 stale organization in the Manage panel', () => {
  it('[TC-FE-ADM-074] when Org 2 fails to load, the panel does not show Org 1 or offer actions for it', async () => {
    SESSIONS.SUPER_ADMIN();
    server.use(
      http.get(`${API}/admin/organizations`, () => ok({ organizations: [org(1), org(2)], pagination: { page: 1, limit: 10, total: 2, pages: 1 } })),
      http.get(`${API}/admin/organizations/:id`, ({ params }) =>
        params.id === 'org-1' ? ok({ ...org(1), ownerInvitation: null, subscription: null }) : fail(500, 'Detail service unavailable')
      ),
      http.get(`${API}/admin/organizations/:id/contracts`, () => ok({ contracts: [], total: 0 })),
      http.get(`${API}/admin/organizations/:id/manual-payments`, () => ok({ payments: [], total: 0 }))
    );
    const { user } = renderWithProviders(<OrganizationsAdminPage />, { path: '/admin/organizations' });
    const row = (name: string) => screen.getByText(name, { selector: 'td' }).closest('tr') as HTMLElement;
    await screen.findByText('Org 1', { selector: 'td' });
    await user.click(within(row('Org 1')).getByRole('button', { name: 'Manage' }));
    const panel = await screen.findByRole('region', { name: 'Organization management' });
    await within(panel).findByRole('heading', { name: 'Org 1' });
    await user.click(within(row('Org 2')).getByRole('button', { name: 'Manage' }));
    await within(panel).findByText('Detail service unavailable');
    await waitFor(() => expect(within(panel).queryByText('Loading details...')).not.toBeInTheDocument());
    expect(within(panel).queryByRole('heading', { name: 'Org 1' })).not.toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: 'Suspend' })).not.toBeInTheDocument();
  });
});
