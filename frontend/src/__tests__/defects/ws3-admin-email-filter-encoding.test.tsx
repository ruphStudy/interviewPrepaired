// QA-BL-154: the Super Admin Email tab builds its query string by concatenating the raw "Template code"
// text (no encodeURIComponent), so "&", "=", "#" or "+" in the filter inject or corrupt query parameters.
// Same class of defect as UI-7 QA-BL-023, which was fixed only for the user search.
import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import AdminDashboard from '../../pages/AdminDashboard';
import { renderWithProviders } from '../../test/render';
import { SESSIONS } from '../../test/fakeBackend';
import { DASHBOARD, pagedList } from '../ws3/adminFixtures';
import { getOk } from '../ws3/helpers';

describe('QA-BL-154 email template filter encoding', () => {
  it('[TC-FE-ADM-072] the template code filter reaches the server verbatim and cannot inject a status filter', async () => {
    SESSIONS.SUPER_ADMIN();
    getOk('/admin/dashboard', DASHBOARD);
    const calls = pagedList('/admin/email-deliveries', 'deliveries', []);
    const { user } = renderWithProviders(<AdminDashboard />, { path: '/admin' });
    await screen.findByText('Total Users');
    await user.click(screen.getByRole('tab', { name: 'Email' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Filter by template code' }), {
      target: { value: 'org+invite&status=sent' },
    });
    await waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2));
    const last = calls.at(-1);
    expect(last?.search.get('templateCode')).toBe('org+invite&status=sent');
    expect(last?.search.get('status')).toBeNull();
  });
});
