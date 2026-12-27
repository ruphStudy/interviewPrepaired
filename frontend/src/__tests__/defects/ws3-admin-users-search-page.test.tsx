// QA-BL-155: changing the Super Admin user search keeps the current page. Searching from page 3
// asks the server for page 3 of the filtered results, which is usually empty ("No users match this
// search.") although matching users exist on page 1. The payment, job and email filters do reset to page 1.
import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import AdminDashboard from '../../pages/AdminDashboard';
import { renderWithProviders } from '../../test/render';
import { SESSIONS } from '../../test/fakeBackend';
import { DASHBOARD, adminUser, pagedList } from '../ws3/adminFixtures';
import { getOk } from '../ws3/helpers';

describe('QA-BL-155 user search page reset', () => {
  it('[TC-FE-ADM-073] a new search from page 2 requests page 1 of the results', async () => {
    SESSIONS.SUPER_ADMIN();
    getOk('/admin/dashboard', DASHBOARD);
    const calls = pagedList('/admin/users', 'users', Array.from({ length: 15 }, (_, i) => adminUser(i + 1)), 'pagination');
    const { user } = renderWithProviders(<AdminDashboard />, { path: '/admin' });
    await screen.findByText('Total Users');
    await user.click(screen.getByRole('tab', { name: 'Users' }));
    await screen.findByText('user1@qa.example.com');
    await user.click(screen.getByRole('button', { name: /Next/ }));
    await screen.findByText('user11@qa.example.com');
    fireEvent.change(screen.getByRole('textbox', { name: 'Search users' }), { target: { value: 'user1' } });
    await waitFor(() => expect(calls.at(-1)?.search.get('search')).toBe('user1'));
    expect(calls.at(-1)?.search.get('page')).toBe('1');
  });
});
