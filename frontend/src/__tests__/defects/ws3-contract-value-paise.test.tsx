// QA-BL-153: Organizations > Manage > New Contract "Contract Value (₹, optional)" is <input type="number">
// with no step, so the browser rejects any value with paise (e.g. 1250.50 → "step mismatch") and the
// form cannot be submitted, although the page converts rupees to paise (×100, rounded) and the
// sibling "Amount (₹)" payment field correctly uses step="0.01".
import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http } from 'msw';
import OrganizationsAdminPage from '../../pages/OrganizationsAdminPage';
import { renderWithProviders } from '../../test/render';
import { API, SESSIONS, ok, server } from '../../test/fakeBackend';
import { recorder } from '../ws3/helpers';

describe('QA-BL-153 contract value with paise', () => {
  it('[TC-FE-ADM-071] a contract value of ₹1250.50 is accepted and sent as 125050 paise', async () => {
    SESSIONS.SUPER_ADMIN();
    const org = { id: 'org-1', name: 'Org 1', slug: 'org-1', type: 'institute', status: 'active', owner: { id: 'o1', name: 'Owner 1' }, createdAt: '2026-12-01T00:00:00.000Z' };
    const created = recorder();
    server.use(
      http.get(`${API}/admin/organizations`, () => ok({ organizations: [org], pagination: { page: 1, limit: 10, total: 1, pages: 1 } })),
      http.get(`${API}/admin/organizations/:id`, () => ok({ ...org, ownerInvitation: null, subscription: null })),
      http.get(`${API}/admin/organizations/:id/contracts`, () => ok({ contracts: [], total: 0 })),
      http.get(`${API}/admin/organizations/:id/manual-payments`, () => ok({ payments: [], total: 0 })),
      http.post(`${API}/admin/organizations/:id/contracts`, async ({ request }) => {
        await created.record(request);
        return ok({}, 201);
      })
    );
    const { user } = renderWithProviders(<OrganizationsAdminPage />, { path: '/admin/organizations' });
    await user.click(await screen.findByRole('button', { name: 'Manage' }));
    const panel = await screen.findByRole('region', { name: 'Organization management' });
    await user.click(await within(panel).findByRole('button', { name: 'New Contract' }));
    await user.type(within(panel).getByLabelText('Start Date'), '2027-01-01');
    const value = within(panel).getByLabelText('Contract Value (₹, optional)') as HTMLInputElement;
    await user.type(value, '1250.50');
    expect(value.validity.valid).toBe(true);
    await user.click(within(panel).getByRole('button', { name: 'Create Contract (draft)' }));
    await within(panel).findByText('No contracts yet.');
    expect(created.calls).toHaveLength(1);
    expect(created.calls[0].body).toMatchObject({ contractValueInrPaise: 125050 });
  });
});
