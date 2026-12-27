// QA-BL-150: Super Admin "Search users" (Users tab) and "Template code" (Email tab) inputs live inside the
// tab body that AdminDashboard replaces with a "Loading..." spinner on every keystroke. The input unmounts
// after the first character and loses focus, so typing "react" searches only for "r".
import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import AdminDashboard from '../../pages/AdminDashboard';
import { renderWithProviders } from '../../test/render';
import { SESSIONS } from '../../test/fakeBackend';
import { DASHBOARD, adminDelivery, adminUser, pagedList } from '../ws3/adminFixtures';
import { getOk } from '../ws3/helpers';

describe('QA-BL-150 admin filters lose typed characters', () => {
  it('[TC-FE-ADM-068] typing a multi-character user search keeps every character and searches for the whole text', async () => {
    SESSIONS.SUPER_ADMIN();
    getOk('/admin/dashboard', DASHBOARD);
    const calls = pagedList('/admin/users', 'users', [adminUser(1)], 'pagination');
    const { user } = renderWithProviders(<AdminDashboard />, { path: '/admin' });
    await screen.findByText('Total Users');
    await user.click(screen.getByRole('tab', { name: 'Users' }));
    await user.click(await screen.findByRole('textbox', { name: 'Search users' }));
    await user.keyboard('react');
    await waitFor(() => expect(calls.at(-1)?.search.get('search')).toBe('react'));
    expect(screen.getByRole('textbox', { name: 'Search users' })).toHaveValue('react');
    expect(screen.getByRole('textbox', { name: 'Search users' })).toHaveFocus();
  });

  it('[TC-FE-ADM-069] typing a multi-character email template code keeps every character', async () => {
    SESSIONS.SUPER_ADMIN();
    getOk('/admin/dashboard', DASHBOARD);
    const calls = pagedList('/admin/email-deliveries', 'deliveries', [adminDelivery(1)]);
    const { user } = renderWithProviders(<AdminDashboard />, { path: '/admin' });
    await screen.findByText('Total Users');
    await user.click(screen.getByRole('tab', { name: 'Email' }));
    await user.click(await screen.findByRole('textbox', { name: 'Filter by template code' }));
    await user.keyboard('auth');
    await waitFor(() => expect(calls.at(-1)?.search.get('templateCode')).toBe('auth'));
    expect(screen.getByRole('textbox', { name: 'Filter by template code' })).toHaveValue('auth');
  });
});
