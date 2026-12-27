/**
 * AdminDashboard (Super Admin) — every tab: Dashboard, Users, Interviews,
 * Analytics, Payments (reconcile/refund), Jobs (retry), Privacy audit, Email
 * deliveries and Storage diagnostics; inline dismissible action notices
 * (UI-7 QA-BL-027), URL-encoded user search (UI-7 QA-BL-023), destructive
 * button styling (UI-6), and the adminOnly route guard.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { vi } from 'vitest';
import AdminDashboard from '../../pages/AdminDashboard';
import { renderApp, renderWithProviders, currentLocation } from '../../test/render';
import { API, SESSIONS, fail, ok, server } from '../../test/fakeBackend';
import { unhandledApiCalls } from '../../test/server';
import { deferred, getOk, recorder } from './helpers';
import {
  DASHBOARD,
  adminDelivery,
  adminInterview,
  adminJob,
  adminOrder,
  adminUser,
  pagedList,
  stubDialogs,
} from './adminFixtures';

const renderAdmin = () => renderWithProviders(<AdminDashboard />, { path: '/admin' });

const openTab = async (user: ReturnType<typeof renderAdmin>['user'], name: string) => {
  await screen.findByText('Total Users');
  await user.click(screen.getByRole('tab', { name }));
};

const rowWith = (text: string) => {
  const row = screen.getByText(text).closest('tr');
  if (!row) throw new Error(`No row for ${text}`);
  return row;
};

beforeEach(() => {
  SESSIONS.SUPER_ADMIN();
  getOk('/admin/dashboard', DASHBOARD);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AdminDashboard — dashboard tab and navigation', () => {
  it('[TC-FE-ADM-001] shows the six stat cards with API values (average score to 2 decimals), each with an icon', async () => {
    renderAdmin();
    const expectations: Array<[string, string]> = [
      ['Total Users', '120'],
      ['Active Users', '95'],
      ['Total Interviews', '640'],
      ['Completed', '500'],
      ['Evaluated', '480'],
      ['Avg Score', '6.79'],
    ];
    for (const [title, value] of expectations) {
      const label = await screen.findByText(title, { selector: 'p' });
      expect(label.nextElementSibling).toHaveTextContent(value);
      const card = label.closest('.card-flat') as HTMLElement;
      expect(card.querySelector('svg.lucide')).not.toBeNull();
    }
    expect(unhandledApiCalls()).toEqual([]);
  });

  it('[TC-FE-ADM-002] lists popular topics with counts and recent interviews with a status badge', async () => {
    renderAdmin();
    expect(await screen.findByText('React')).toBeInTheDocument();
    expect(screen.getByText('42 interviews')).toBeInTheDocument();
    expect(screen.getByText('17 interviews')).toBeInTheDocument();
    const recent = rowWith('Topic 1');
    expect(within(recent).getByText('User 1')).toBeInTheDocument();
    expect(within(recent).getByText('in-progress')).toHaveClass('badge', 'badge-warning');
  });

  it('[TC-FE-ADM-003] empty topics and recent interviews show "No interviews yet." placeholders', async () => {
    getOk('/admin/dashboard', { ...DASHBOARD, topicStats: [], recentInterviews: [] });
    renderAdmin();
    await screen.findByText('Total Users');
    expect(screen.getAllByText('No interviews yet.')).toHaveLength(2);
  });

  it('[TC-FE-ADM-004] a dashboard load failure (403) shows the server message in a role=alert banner and no stats', async () => {
    server.use(http.get(`${API}/admin/dashboard`, () => fail(403, 'Admin access required')));
    renderAdmin();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Admin access required');
    expect(alert).toHaveClass('alert-danger');
    expect(screen.queryByText('Total Users')).not.toBeInTheDocument();
  });

  it('[TC-FE-ADM-005] has nine tabs; selecting one updates aria-selected; the Organizations button opens /admin/organizations', async () => {
    getOk('/admin/analytics', { interviewTrend: [], scoresByDifficulty: [] });
    const { user } = renderAdmin();
    await screen.findByText('Total Users');
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Dashboard', 'Users', 'Interviews', 'Analytics', 'Payments', 'Jobs', 'Privacy', 'Email', 'Storage']);
    expect(screen.getByRole('tab', { name: 'Dashboard' })).toHaveAttribute('aria-selected', 'true');
    await user.click(screen.getByRole('tab', { name: 'Analytics' }));
    expect(screen.getByRole('tab', { name: 'Analytics' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Dashboard' })).toHaveAttribute('aria-selected', 'false');
    await user.click(screen.getByRole('button', { name: /Organizations/ }));
    expect(currentLocation()).toBe('/admin/organizations');
  });
});

describe('AdminDashboard — users tab', () => {
  it('[TC-FE-ADM-006] lists users with role and status badges and the total; requests page 1, limit 10', async () => {
    const calls = pagedList('/admin/users', 'users', [adminUser(1), adminUser(2, { role: 'admin', isActive: false })], 'pagination');
    const { user } = renderAdmin();
    await openTab(user, 'Users');
    const first = await screen.findByText('user1@qa.example.com');
    expect(within(first.closest('tr') as HTMLElement).getByText('Active')).toHaveClass('badge-success');
    const second = rowWith('user2@qa.example.com');
    expect(within(second).getByText('Inactive')).toHaveClass('badge-danger');
    expect(within(second).getByText('admin')).toHaveClass('badge-info');
    expect(screen.getByText('Total: 2 users')).toBeInTheDocument();
    expect(calls[0].search.get('page')).toBe('1');
    expect(calls[0].search.get('limit')).toBe('10');
    expect(calls[0].search.has('search')).toBe(false);
  });

  it('[TC-FE-ADM-007] search text is URL-encoded, so "&", "+" and "=" reach the server verbatim (UI-7 QA-BL-023)', async () => {
    const calls = pagedList('/admin/users', 'users', [adminUser(1)], 'pagination');
    const { user } = renderAdmin();
    await openTab(user, 'Users');
    const input = await screen.findByRole('textbox', { name: 'Search users' });
    fireEvent.change(input, { target: { value: 'C++ & role=admin' } });
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].search.get('search')).toBe('C++ & role=admin');
    expect(calls[1].search.get('role')).toBeNull();
    expect(calls[1].search.getAll('page')).toEqual(['1']);
  });

  it('[TC-FE-ADM-008] an empty result shows "No users match this search." and a disabled pager at Page 1 of 1', async () => {
    pagedList('/admin/users', 'users', [], 'pagination');
    const { user } = renderAdmin();
    await openTab(user, 'Users');
    expect(await screen.findByText('No users match this search.')).toBeInTheDocument();
    expect(screen.getByText('Page 1 of 1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Previous/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Next/ })).toBeDisabled();
  });

  it('[TC-FE-ADM-009] paginates 10 per page: Next requests page 2 and is disabled on the last page', async () => {
    const calls = pagedList('/admin/users', 'users', Array.from({ length: 15 }, (_, i) => adminUser(i + 1)), 'pagination');
    const { user } = renderAdmin();
    await openTab(user, 'Users');
    await screen.findByText('user1@qa.example.com');
    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Next/ }));
    expect(await screen.findByText('user11@qa.example.com')).toBeInTheDocument();
    expect(screen.getByText('Page 2 of 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Next/ })).toBeDisabled();
    expect(calls.map((c) => c.search.get('page'))).toEqual(['1', '2']);
  });

  it('[TC-FE-ADM-010] Deactivate (danger-outline) sends isActive:false and Activate (secondary) sends isActive:true, each followed by a reload', async () => {
    const calls = pagedList('/admin/users', 'users', [adminUser(1), adminUser(2, { isActive: false })], 'pagination');
    const puts = recorder();
    server.use(
      http.put(`${API}/admin/users/:id`, async ({ request }) => {
        await puts.record(request);
        return ok({});
      })
    );
    const { user } = renderAdmin();
    await openTab(user, 'Users');
    await screen.findByText('user1@qa.example.com');
    const deactivate = within(rowWith('user1@qa.example.com')).getByRole('button', { name: 'Deactivate' });
    const activate = within(rowWith('user2@qa.example.com')).getByRole('button', { name: 'Activate' });
    expect(deactivate).toHaveClass('btn-danger-outline');
    expect(activate).toHaveClass('btn-secondary');
    expect(activate).not.toHaveClass('btn-danger-outline');
    await user.click(deactivate);
    await waitFor(() => expect(calls).toHaveLength(2));
    await screen.findByText('user2@qa.example.com');
    await user.click(within(rowWith('user2@qa.example.com')).getByRole('button', { name: 'Activate' }));
    await waitFor(() => expect(puts.calls).toHaveLength(2));
    expect(puts.calls.map((c) => [c.path, c.body])).toEqual([
      ['/admin/users/u1', { isActive: false }],
      ['/admin/users/u2', { isActive: true }],
    ]);
  });

  it('[TC-FE-ADM-011] Delete asks for confirmation; cancelling sends nothing, confirming sends DELETE and reloads', async () => {
    const calls = pagedList('/admin/users', 'users', [adminUser(1)], 'pagination');
    const deletes = recorder();
    server.use(
      http.delete(`${API}/admin/users/:id`, async ({ request }) => {
        await deletes.record(request);
        return ok({});
      })
    );
    const dialogs = stubDialogs({ confirm: false });
    const { user } = renderAdmin();
    await openTab(user, 'Users');
    await screen.findByText('user1@qa.example.com');
    const del = within(rowWith('user1@qa.example.com')).getByRole('button', { name: 'Delete' });
    expect(del).toHaveClass('btn-danger-outline');
    await user.click(del);
    expect(dialogs.confirm).toHaveBeenCalledWith(expect.stringContaining('This cannot be undone.'));
    expect(deletes.calls).toHaveLength(0);
    dialogs.confirm.mockReturnValue(true);
    await user.click(within(rowWith('user1@qa.example.com')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deletes.calls).toHaveLength(1));
    expect(deletes.calls[0].path).toBe('/admin/users/u1');
    await waitFor(() => expect(calls).toHaveLength(2));
  });

  it('[TC-FE-ADM-012] a failed row action shows an inline, dismissible alert (never window.alert) (UI-7 QA-BL-027)', async () => {
    pagedList('/admin/users', 'users', [adminUser(1)], 'pagination');
    server.use(http.put(`${API}/admin/users/:id`, () => fail(400, 'You cannot deactivate your own account')));
    const dialogs = stubDialogs();
    const { user } = renderAdmin();
    await openTab(user, 'Users');
    await screen.findByText('user1@qa.example.com');
    await user.click(screen.getByRole('button', { name: 'Deactivate' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('You cannot deactivate your own account');
    expect(dialogs.alert).not.toHaveBeenCalled();
    await user.click(within(alert).getByRole('button', { name: 'Dismiss message' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('[TC-FE-ADM-013] an action error notice is cleared when switching tabs', async () => {
    pagedList('/admin/users', 'users', [adminUser(1)], 'pagination');
    pagedList('/admin/interviews', 'interviews', [], 'pagination');
    server.use(http.delete(`${API}/admin/users/:id`, () => fail(500, 'Deletion queue unavailable')));
    stubDialogs({ confirm: true });
    const { user } = renderAdmin();
    await openTab(user, 'Users');
    await screen.findByText('user1@qa.example.com');
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Deletion queue unavailable')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Interviews' }));
    await screen.findByText('Total: 0 interviews');
    expect(screen.queryByText('Deletion queue unavailable')).not.toBeInTheDocument();
  });

  it('[TC-QA5C-DEL-010] QA-BL-370: deleting the sole owner of an organization shows the server message and the blocking organizations', async () => {
    pagedList('/admin/users', 'users', [adminUser(1)], 'pagination');
    server.use(
      http.delete(`${API}/admin/users/:id`, () =>
        fail(409, 'This user is the only owner of 1 organization (Acme Hiring). Transfer ownership before deleting this account.', 'SOLE_OWNER_ORGANIZATIONS', {
          errors: { organizations: [{ id: 'o1', name: 'Acme Hiring', type: 'company', status: 'active' }] },
        })
      )
    );
    stubDialogs({ confirm: true });
    const { user } = renderAdmin();
    await openTab(user, 'Users');
    await screen.findByText('user1@qa.example.com');
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('This user is the only owner of 1 organization');
    expect(alert).toHaveTextContent('Organizations owned: Acme Hiring (company, active).');
  });

  it('[TC-FE-ADM-014] a user-list load failure shows the server message in the error banner', async () => {
    server.use(http.get(`${API}/admin/users`, () => fail(500, 'User directory unavailable')));
    const { user } = renderAdmin();
    await openTab(user, 'Users');
    expect(await screen.findByRole('alert')).toHaveTextContent('User directory unavailable');
  });
});

describe('AdminDashboard — interviews and analytics tabs', () => {
  it('[TC-FE-ADM-015] lists interviews with capitalised difficulty, status badge and score (2 decimals, N/A when missing); View opens the report', async () => {
    pagedList('/admin/interviews', 'interviews', [adminInterview(1), adminInterview(2, { overallScore: 0, status: 'in_progress' })], 'pagination');
    const { user } = renderAdmin();
    await openTab(user, 'Interviews');
    await screen.findByText('Total: 2 interviews');
    const first = rowWith('Topic 1');
    expect(within(first).getByText('7.46')).toBeInTheDocument();
    expect(within(first).getByText('evaluated')).toHaveClass('badge-success');
    expect(within(first).getByText('medium')).toHaveClass('capitalize');
    expect(within(rowWith('Topic 2')).getByText('N/A')).toBeInTheDocument();
    expect(within(first).getByRole('button', { name: 'Delete' })).toHaveClass('btn-danger-outline');
    await user.click(within(first).getByRole('button', { name: 'View' }));
    expect(currentLocation()).toBe('/report/int-1');
  });

  it('[TC-FE-ADM-016] deleting an interview requires confirmation and reloads; a failure is reported inline', async () => {
    const calls = pagedList('/admin/interviews', 'interviews', [adminInterview(1)], 'pagination');
    let failDelete = false;
    const deletes = recorder();
    server.use(
      http.delete(`${API}/admin/interviews/:id`, async ({ request }) => {
        await deletes.record(request);
        return failDelete ? fail(404, 'Interview not found') : ok({});
      })
    );
    const dialogs = stubDialogs({ confirm: false });
    const { user } = renderAdmin();
    await openTab(user, 'Interviews');
    await screen.findByText('Topic 1');
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(dialogs.confirm).toHaveBeenCalledWith('Are you sure you want to delete this interview?');
    expect(deletes.calls).toHaveLength(0);
    dialogs.confirm.mockReturnValue(true);
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(deletes.calls[0].path).toBe('/admin/interviews/int-1');
    failDelete = true;
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Interview not found');
  });

  it('[TC-FE-ADM-017] analytics with no data shows both empty-state messages', async () => {
    getOk('/admin/analytics', { interviewTrend: [], scoresByDifficulty: [] });
    const { user } = renderAdmin();
    await openTab(user, 'Analytics');
    expect(await screen.findByText('No interviews in the last 30 days.')).toBeInTheDocument();
    expect(screen.getByText('No scored interviews yet.')).toBeInTheDocument();
  });

  it('[TC-FE-ADM-018] analytics with data renders chart containers instead of empty states; a load error shows the banner', async () => {
    getOk('/admin/analytics', {
      interviewTrend: [{ _id: '2026-12-01', count: 4 }],
      scoresByDifficulty: [{ _id: 'easy', averageScore: 7.2 }],
    });
    const { user, container, unmount } = renderAdmin();
    await openTab(user, 'Analytics');
    await screen.findByText('Interview Trend (Last 30 Days)');
    expect(screen.queryByText('No interviews in the last 30 days.')).not.toBeInTheDocument();
    expect(container.querySelectorAll('.recharts-responsive-container')).toHaveLength(2);
    unmount();

    server.use(http.get(`${API}/admin/analytics`, () => fail(500, 'Analytics pipeline failed')));
    const second = renderAdmin();
    await openTab(second.user, 'Analytics');
    expect(await screen.findByRole('alert')).toHaveTextContent('Analytics pipeline failed');
  });
});

describe('AdminDashboard — payments tab', () => {
  it('[TC-FE-ADM-019] lists orders with amount (2 decimals + currency), plan/pack label, email or user id, and Refund only for paid orders (btn-financial)', async () => {
    pagedList('/admin/payment-orders', 'orders', [
      adminOrder(1),
      adminOrder(2, { status: 'failed', planCode: undefined, creditPackCode: 'PACK_5', userEmail: undefined, amountPaise: 19950 }),
    ]);
    const { user } = renderAdmin();
    await openTab(user, 'Payments');
    await screen.findByText('Total: 2 orders');
    const paid = rowWith('user1@qa.example.com');
    expect(within(paid).getByText('499.00 INR')).toBeInTheDocument();
    // QA-5 (QA-BL-284): plan / pack codes are shown as names (readable fallback when the server sends none).
    expect(within(paid).getByText('Pro')).toBeInTheDocument();
    expect(within(paid).getByRole('button', { name: 'Refund' })).toHaveClass('btn-financial');
    const failed = rowWith('u2');
    expect(within(failed).getByText('Pack 5')).toBeInTheDocument();
    expect(within(failed).getByText('199.50 INR')).toBeInTheDocument();
    expect(within(failed).getByText('failed')).toHaveClass('badge-danger');
    expect(within(failed).queryByRole('button', { name: 'Refund' })).not.toBeInTheDocument();
    expect(within(failed).getByRole('button', { name: 'Reconcile' })).toBeInTheDocument();
  });

  it('[TC-QA5A-EMP-074] QA-BL-284: the payments table shows the catalog plan / pack names the backend returns, never the codes', async () => {
    pagedList('/admin/payment-orders', 'orders', [
      adminOrder(1, { planCode: 'PREMIUM', planName: 'Premium' }),
      adminOrder(2, { planCode: undefined, creditPackCode: 'MEDIUM', creditPackName: 'Value Pack', userEmail: undefined }),
    ]);
    const { user } = renderAdmin();
    await openTab(user, 'Payments');
    await screen.findByText('Total: 2 orders');
    expect(within(rowWith('user1@qa.example.com')).getByText('Premium')).toBeInTheDocument();
    expect(within(rowWith('u2')).getByText('Value Pack')).toBeInTheDocument();
    expect(screen.queryByText('PREMIUM')).not.toBeInTheDocument();
    expect(screen.queryByText('MEDIUM')).not.toBeInTheDocument();
  });

  it('[TC-FE-ADM-020] the status filter sends status=<value>, resets to page 1, and shows the filtered empty state', async () => {
    const calls = pagedList('/admin/payment-orders', 'orders', Array.from({ length: 12 }, (_, i) => adminOrder(i + 1)));
    const { user } = renderAdmin();
    await openTab(user, 'Payments');
    await screen.findByText('user1@qa.example.com');
    await user.click(screen.getByRole('button', { name: /Next/ }));
    await screen.findByText('user11@qa.example.com');
    const filtered = recorder();
    server.use(
      http.get(`${API}/admin/payment-orders`, async ({ request }) => {
        await filtered.record(request);
        return ok({ orders: [], page: 1, limit: 10, total: 0 });
      })
    );
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter by payment status' }), 'refunded');
    expect(await screen.findByText('No payment orders match this filter.')).toBeInTheDocument();
    expect(calls.map((c) => c.search.get('page'))).toEqual(['1', '2']);
    expect(filtered.calls.at(-1)?.search.get('status')).toBe('refunded');
    expect(filtered.calls.at(-1)?.search.get('page')).toBe('1');
  });

  it('[TC-FE-ADM-021] Reconcile shows the result inline as a status notice with the JSON detail, never window.alert (UI-7 QA-BL-027)', async () => {
    pagedList('/admin/payment-orders', 'orders', [adminOrder(1, { status: 'payment_pending' })]);
    const rec = recorder();
    server.use(
      http.get(`${API}/admin/payment-orders/:id/reconcile`, async ({ request }) => {
        await rec.record(request);
        return ok({ localStatus: 'payment_pending', providerStatus: 'captured', action: 'settled' });
      })
    );
    const dialogs = stubDialogs();
    const { user } = renderAdmin();
    await openTab(user, 'Payments');
    await user.click(await screen.findByRole('button', { name: 'Reconcile' }));
    const notice = await screen.findByRole('status');
    expect(notice).toHaveClass('alert-info');
    expect(notice).toHaveTextContent('Reconciliation result for order po-1');
    const detail = notice.querySelector('pre');
    expect(JSON.parse(detail?.textContent ?? '{}')).toEqual({ localStatus: 'payment_pending', providerStatus: 'captured', action: 'settled' });
    expect(rec.calls[0].path).toBe('/admin/payment-orders/po-1/reconcile');
    expect(dialogs.alert).not.toHaveBeenCalled();
    await user.click(within(notice).getByRole('button', { name: 'Dismiss message' }));
    expect(screen.queryByText('Reconciliation result for order po-1')).not.toBeInTheDocument();
  });

  it('[TC-FE-ADM-022] a reconcile failure (provider 502) shows an inline danger alert with the server message', async () => {
    pagedList('/admin/payment-orders', 'orders', [adminOrder(1)]);
    server.use(
      http.get(`${API}/admin/payment-orders/:id/reconcile`, () => fail(502, 'Payment provider unavailable', 'PAYMENT_PROVIDER_ERROR'))
    );
    const dialogs = stubDialogs();
    const { user } = renderAdmin();
    await openTab(user, 'Payments');
    await user.click(await screen.findByRole('button', { name: 'Reconcile' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Payment provider unavailable');
    expect(alert).toHaveClass('alert-danger');
    expect(dialogs.alert).not.toHaveBeenCalled();
  });

  it('[TC-FE-ADM-023] Refund prompts for a reason naming the order and rupee amount, POSTs the reason and reloads', async () => {
    const calls = pagedList('/admin/payment-orders', 'orders', [adminOrder(1)]);
    const refunds = recorder();
    server.use(
      http.post(`${API}/admin/payment-orders/:id/refund`, async ({ request }) => {
        await refunds.record(request);
        return ok({ status: 'refunded' });
      })
    );
    const dialogs = stubDialogs({ prompt: 'Duplicate purchase' });
    const { user } = renderAdmin();
    await openTab(user, 'Payments');
    await user.click(await screen.findByRole('button', { name: 'Refund' }));
    await waitFor(() => expect(refunds.calls).toHaveLength(1));
    expect(dialogs.prompt).toHaveBeenCalledWith('Refund reason for order po-1 (₹499.00):');
    expect(refunds.calls[0].path).toBe('/admin/payment-orders/po-1/refund');
    expect(refunds.calls[0].body).toEqual({ reason: 'Duplicate purchase' });
    await waitFor(() => expect(calls).toHaveLength(2));
  });

  it('[TC-FE-ADM-024] cancelling the refund prompt, or leaving the reason empty, sends no refund request', async () => {
    pagedList('/admin/payment-orders', 'orders', [adminOrder(1)]);
    const refunds = recorder();
    server.use(
      http.post(`${API}/admin/payment-orders/:id/refund`, async ({ request }) => {
        await refunds.record(request);
        return ok({});
      })
    );
    const dialogs = stubDialogs({ prompt: null });
    const { user } = renderAdmin();
    await openTab(user, 'Payments');
    await user.click(await screen.findByRole('button', { name: 'Refund' }));
    dialogs.prompt.mockReturnValue('');
    await user.click(screen.getByRole('button', { name: 'Refund' }));
    expect(dialogs.prompt).toHaveBeenCalledTimes(2);
    expect(refunds.calls).toHaveLength(0);
  });

  it('[TC-FE-ADM-025] a refund rejected by the server is reported inline', async () => {
    pagedList('/admin/payment-orders', 'orders', [adminOrder(1)]);
    server.use(http.post(`${API}/admin/payment-orders/:id/refund`, () => fail(409, 'Order already refunded')));
    stubDialogs({ prompt: 'Customer request' });
    const { user } = renderAdmin();
    await openTab(user, 'Payments');
    await user.click(await screen.findByRole('button', { name: 'Refund' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Order already refunded');
  });
});

describe('AdminDashboard — jobs, privacy, email and storage tabs', () => {
  it('[TC-FE-ADM-026] lists jobs with attempts and failure code; Retry only for dead_letter/pending, confirmed before POST', async () => {
    const calls = pagedList('/admin/operational-jobs', 'jobs', [
      adminJob(1),
      adminJob(2, { jobType: 'report.generate', status: 'completed', failureCode: undefined, attemptCount: 1 }),
      adminJob(3, { jobType: 'webhook.deliver', status: 'pending', attemptCount: 0 }),
    ]);
    const retries = recorder();
    server.use(
      http.post(`${API}/admin/operational-jobs/:id/retry`, async ({ request }) => {
        await retries.record(request);
        return ok({});
      })
    );
    const dialogs = stubDialogs({ confirm: false });
    const { user } = renderAdmin();
    await openTab(user, 'Jobs');
    await screen.findByText('email.send');
    const dead = rowWith('email.send');
    expect(within(dead).getByText('5/5')).toBeInTheDocument();
    expect(within(dead).getByText('PROVIDER_TIMEOUT')).toBeInTheDocument();
    expect(within(dead).getByText('dead_letter')).toHaveClass('badge-danger');
    expect(within(rowWith('report.generate')).queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(within(rowWith('report.generate')).getByText('—')).toBeInTheDocument();
    expect(within(rowWith('webhook.deliver')).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    await user.click(within(dead).getByRole('button', { name: 'Retry' }));
    expect(dialogs.confirm).toHaveBeenCalledWith('Retry this job now?');
    expect(retries.calls).toHaveLength(0);
    dialogs.confirm.mockReturnValue(true);
    await user.click(within(rowWith('email.send')).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(retries.calls).toHaveLength(1));
    expect(retries.calls[0].path).toBe('/admin/operational-jobs/job-1/retry');
    await waitFor(() => expect(calls).toHaveLength(2));
  });

  it('[TC-FE-ADM-027] a failed retry is shown inline; the job status filter sends status and resets to page 1', async () => {
    const calls = pagedList('/admin/operational-jobs', 'jobs', [adminJob(1)]);
    server.use(http.post(`${API}/admin/operational-jobs/:id/retry`, () => fail(409, 'Job is not retryable')));
    stubDialogs({ confirm: true });
    const { user } = renderAdmin();
    await openTab(user, 'Jobs');
    await user.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Job is not retryable');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter by job status' }), 'dead_letter');
    await waitFor(() => expect(calls.at(-1)?.search.get('status')).toBe('dead_letter'));
    expect(calls.at(-1)?.search.get('page')).toBe('1');
  });

  it('[TC-FE-ADM-028] the privacy audit lists action, actor, subject, status and dates with dashes for missing values; empty state', async () => {
    pagedList('/admin/privacy-audit', 'entries', [
      { action: 'account_deletion', actorUserId: 'u-admin', subjectUserId: 'u9', status: 'completed', requestedAt: '2026-12-01T12:00:00.000Z', completedAt: '2026-12-01T12:05:00.000Z' },
      { action: 'data_export', status: 'pending', requestedAt: '2026-12-02T12:00:00.000Z' },
    ]);
    const { user, unmount } = renderAdmin();
    await openTab(user, 'Privacy');
    await screen.findByText('Total: 2 entries');
    const deletion = rowWith('account_deletion');
    expect(within(deletion).getByText('u-admin')).toBeInTheDocument();
    expect(within(deletion).getByText('u9')).toBeInTheDocument();
    expect(within(deletion).getByText('completed')).toHaveClass('badge-success');
    expect(within(rowWith('data_export')).getAllByText('—')).toHaveLength(3);
    unmount();
    pagedList('/admin/privacy-audit', 'entries', []);
    const second = renderAdmin();
    await openTab(second.user, 'Privacy');
    expect(await screen.findByText('No privacy audit entries yet.')).toBeInTheDocument();
  });

  it('[TC-FE-ADM-029] email deliveries show the masked recipient only; status filter sends status and resets to page 1', async () => {
    const calls = pagedList('/admin/email-deliveries', 'deliveries', [adminDelivery(1)]);
    const { user } = renderAdmin();
    await openTab(user, 'Email');
    await screen.findByText('u***1@qa.example.com');
    const row = rowWith('u***1@qa.example.com');
    expect(within(row).getByText('auth.verify_email')).toBeInTheDocument();
    expect(within(row).getByText('2/5')).toBeInTheDocument();
    expect(within(row).getByText('failed')).toHaveClass('badge-danger');
    expect(screen.queryByText('user1@qa.example.com')).not.toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter by delivery status' }), 'bounced');
    await waitFor(() => expect(calls.at(-1)?.search.get('status')).toBe('bounced'));
    expect(calls.at(-1)?.search.get('page')).toBe('1');
  });

  it('[TC-FE-ADM-030] View expands the delivery detail (aria-expanded) with subject, related entity and failure; Hide collapses it', async () => {
    pagedList('/admin/email-deliveries', 'deliveries', [adminDelivery(1), adminDelivery(2, { status: 'delivered', failureCode: undefined, failureMessage: undefined })]);
    const { user } = renderAdmin();
    await openTab(user, 'Email');
    await screen.findByText('u***1@qa.example.com');
    const view = within(rowWith('u***1@qa.example.com')).getByRole('button', { name: 'View' });
    expect(view).toHaveAttribute('aria-expanded', 'false');
    await user.click(view);
    const hide = within(rowWith('u***1@qa.example.com')).getByRole('button', { name: 'Hide' });
    expect(hide).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Verify your email 1')).toBeInTheDocument();
    expect(screen.getByText('user (u1)')).toBeInTheDocument();
    expect(screen.getByText('Mailbox does not exist')).toBeInTheDocument();
    expect(screen.queryByText('Verify your email 2')).not.toBeInTheDocument();
    await user.click(hide);
    expect(screen.queryByText('Verify your email 1')).not.toBeInTheDocument();
  });

  it('[TC-FE-ADM-031] an email template-code filter is sent as templateCode and the empty state shows "No email deliveries found."', async () => {
    const calls = pagedList('/admin/email-deliveries', 'deliveries', []);
    const { user } = renderAdmin();
    await openTab(user, 'Email');
    expect(await screen.findByText('No email deliveries found.')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter by template code' }), { target: { value: 'org.invitation' } });
    await waitFor(() => expect(calls.at(-1)?.search.get('templateCode')).toBe('org.invitation'));
  });

  it('[TC-FE-ADM-032] storage diagnostics run on opening the tab: provider status, sampled counts and orphan rows', async () => {
    const scans = recorder();
    server.use(
      http.get(`${API}/admin/storage/orphan-scan`, async ({ request }) => {
        await scans.record(request);
        return ok({
          providerAvailable: true,
          sampledResumes: 25,
          sampledKnowledgeDocuments: 8,
          orphanedMetadata: [{ collection: 'resumes', id: 'res-1', objectKey: 'resumes/org-1/res-1.pdf' }],
        });
      })
    );
    const { user } = renderAdmin();
    await openTab(user, 'Storage');
    expect(await screen.findByText('Available')).toBeInTheDocument();
    expect(screen.getByText('Sampled Resumes').nextElementSibling).toHaveTextContent('25');
    expect(screen.getByText('Sampled Knowledge Docs').nextElementSibling).toHaveTextContent('8');
    expect(within(rowWith('res-1')).getByText('resumes/org-1/res-1.pdf')).toBeInTheDocument();
    expect(scans.calls).toHaveLength(1);
  });

  it('[TC-FE-ADM-033] "Re-run Scan" is disabled while scanning, re-requests, and shows "Not configured" and the no-orphans state', async () => {
    let n = 0;
    const gate = deferred();
    server.use(
      http.get(`${API}/admin/storage/orphan-scan`, async () => {
        n += 1;
        if (n === 2) await gate.promise;
        return ok({ providerAvailable: false, sampledResumes: 0, sampledKnowledgeDocuments: 0, orphanedMetadata: [] });
      })
    );
    const { user } = renderAdmin();
    await openTab(user, 'Storage');
    expect(await screen.findByText('Not configured')).toBeInTheDocument();
    expect(screen.getByText('No orphaned metadata found in the sampled rows.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Re-run Scan' }));
    const scanning = screen.getByRole('button', { name: 'Scanning...' });
    expect(scanning).toBeDisabled();
    gate.resolve();
    expect(await screen.findByRole('button', { name: 'Re-run Scan' })).toBeEnabled();
    expect(n).toBe(2);
  });

  it('[TC-FE-ADM-034] a storage scan failure shows its own alert', async () => {
    server.use(http.get(`${API}/admin/storage/orphan-scan`, () => fail(503, 'Object storage is not configured')));
    const { user } = renderAdmin();
    await openTab(user, 'Storage');
    expect(await screen.findByRole('alert')).toHaveTextContent('Object storage is not configured');
  });
});

describe('AdminDashboard — access control', () => {
  it('[TC-FE-ADM-035] non-admin roles opening /admin are redirected to /setup and never see admin data or actions', async () => {
    for (const role of ['INDIVIDUAL_USER', 'COMPANY_OWNER', 'INSTITUTE_OWNER', 'RECRUITER', 'STUDENT'] as const) {
      SESSIONS[role]();
      const adminCalls = recorder();
      server.use(
        http.get(`${API}/admin/*`, async ({ request }) => {
          await adminCalls.record(request);
          return fail(403, 'Admin access required');
        })
      );
      const { unmount } = renderApp('/admin');
      await waitFor(() => expect(window.location.pathname).toBe('/setup'));
      expect(screen.queryByRole('tab', { name: 'Payments' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Refund' })).not.toBeInTheDocument();
      expect(adminCalls.calls).toHaveLength(0);
      unmount();
    }
  });

  it('[TC-FE-ADM-036] a guest opening /admin is sent to /login; a Super Admin reaches the dashboard through the real router', async () => {
    SESSIONS.GUEST();
    const guest = renderApp('/admin');
    await waitFor(() => expect(window.location.pathname).toBe('/login'));
    guest.unmount();
    SESSIONS.SUPER_ADMIN();
    getOk('/admin/dashboard', DASHBOARD);
    renderApp('/admin');
    expect(await screen.findByText('Platform users, interviews, payments and operational diagnostics.')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/admin');
  });
});
