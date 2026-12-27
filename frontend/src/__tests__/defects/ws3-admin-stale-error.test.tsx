// QA-BL-152: AdminDashboard never clears its page-level load error. After one tab fails to load,
// the red "Failed to load ..." banner stays on every other tab even after they load successfully.
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { http } from 'msw';
import AdminDashboard from '../../pages/AdminDashboard';
import { renderWithProviders } from '../../test/render';
import { API, SESSIONS, fail, server } from '../../test/fakeBackend';
import { DASHBOARD, adminInterview, pagedList } from '../ws3/adminFixtures';
import { getOk } from '../ws3/helpers';

describe('QA-BL-152 stale admin load error', () => {
  it('[TC-FE-ADM-070] a load error from one tab is gone once another tab loads successfully', async () => {
    SESSIONS.SUPER_ADMIN();
    getOk('/admin/dashboard', DASHBOARD);
    server.use(http.get(`${API}/admin/users`, () => fail(500, 'User directory unavailable')));
    pagedList('/admin/interviews', 'interviews', [adminInterview(1)], 'pagination');
    const { user } = renderWithProviders(<AdminDashboard />, { path: '/admin' });
    await screen.findByText('Total Users');
    await user.click(screen.getByRole('tab', { name: 'Users' }));
    expect(await screen.findByText('User directory unavailable')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Interviews' }));
    expect(await screen.findByText('Topic 1')).toBeInTheDocument();
    expect(screen.queryByText('User directory unavailable')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
