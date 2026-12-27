/**
 * OrganizationsAdminPage (Super Admin B2B provisioning) — list/filter/search/
 * pagination, create organization, the Manage panel (Owner and access,
 * Restrictive actions, Financial administration), owner invitation resend/
 * revoke, owner transfer, suspend/reactivate, contracts lifecycle and manual
 * payments.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import OrganizationsAdminPage from '../../pages/OrganizationsAdminPage';
import { renderApp, renderWithProviders, currentLocation } from '../../test/render';
import { API, SESSIONS, fail, ok, server } from '../../test/fakeBackend';
import { unhandledApiCalls } from '../../test/server';
import { deferred, recorder, type Captured } from './helpers';
import { stubDialogs } from './adminFixtures';

type Status = 'active' | 'suspended' | 'archived';

const orgRow = (i: number, overrides: Record<string, unknown> = {}) => ({
  id: `org-${i}`,
  name: `Org ${i}`,
  slug: `org-${i}`,
  type: i % 2 ? 'institute' : 'company',
  status: 'active' as Status,
  owner: { id: `owner-${i}`, name: `Owner ${i}`, email: `owner${i}@qa.example.com` },
  createdAt: '2026-12-01T12:00:00.000Z',
  ...overrides,
});

const orgDetail = (i: number, overrides: Record<string, unknown> = {}) => ({
  ...orgRow(i),
  ownerInvitation: { id: `inv-${i}`, status: 'pending', email: `owner${i}@qa.example.com`, expiresAt: '2026-12-30T12:00:00.000Z' },
  subscription: { planCode: 'INSTITUTE_STARTER', status: 'active' },
  ...overrides,
});

const contract = (i: number, overrides: Record<string, unknown> = {}) => ({
  id: `c-${i}`,
  organizationId: 'org-1',
  contractCode: `CTR-${i}`,
  status: 'draft',
  startDate: '2027-01-01T00:00:00.000Z',
  billingModel: 'annual',
  contractValueInrPaise: 12000000,
  createdAt: '2026-12-01T12:00:00.000Z',
  ...overrides,
});

interface Backend {
  orgs: ReturnType<typeof orgRow>[];
  detail: Record<string, ReturnType<typeof orgDetail> | 'error'>;
  contracts: ReturnType<typeof contract>[];
  payments: Array<Record<string, unknown>>;
}

/** Stateful fake for the admin organization endpoints; records every request. */
function orgBackend(partial: Partial<Backend> = {}) {
  const state: Backend = {
    orgs: partial.orgs ?? [orgRow(1), orgRow(2)],
    detail: partial.detail ?? { 'org-1': orgDetail(1), 'org-2': orgDetail(2) },
    contracts: partial.contracts ?? [],
    payments: partial.payments ?? [],
  };
  const { calls, record } = recorder();
  server.use(
    http.get(`${API}/admin/organizations`, async ({ request }) => {
      const c = await record(request);
      const page = Number(c.search.get('page'));
      const limit = Number(c.search.get('limit'));
      return ok({
        organizations: state.orgs.slice((page - 1) * limit, page * limit),
        pagination: { page, limit, total: state.orgs.length, pages: Math.ceil(state.orgs.length / limit) },
      });
    }),
    http.get(`${API}/admin/organizations/:id`, async ({ request, params }) => {
      await record(request);
      const d = state.detail[String(params.id)];
      if (!d) return fail(404, 'Organization not found');
      if (d === 'error') return fail(500, 'Detail service unavailable');
      return ok(d);
    }),
    http.get(`${API}/admin/organizations/:id/contracts`, async ({ request }) => {
      await record(request);
      return ok({ contracts: state.contracts, total: state.contracts.length });
    }),
    http.get(`${API}/admin/organizations/:id/manual-payments`, async ({ request }) => {
      await record(request);
      return ok({ payments: state.payments, total: state.payments.length });
    }),
    http.post(`${API}/admin/organizations*`, async ({ request }) => {
      await record(request);
      return ok({}, 201);
    })
  );
  return { state, calls };
}

const posts = (calls: Captured[]) => calls.filter((c) => c.method === 'POST');
const renderOrgs = () => renderWithProviders(<OrganizationsAdminPage />, { path: '/admin/organizations' });
const panel = () => screen.getByRole('region', { name: 'Organization management' });

const openManage = async (user: ReturnType<typeof renderOrgs>['user'], name = 'Org 1') => {
  const cell = await screen.findByText(name, { selector: 'td' });
  await user.click(within(cell.closest('tr') as HTMLElement).getByRole('button', { name: 'Manage' }));
  await within(panel()).findByText('Owner and access');
  return panel();
};

beforeEach(() => {
  SESSIONS.SUPER_ADMIN();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OrganizationsAdminPage — list', () => {
  it('[TC-FE-ADM-037] lists organizations with type, status badge and owner; requests page 1, limit 10 with no filters', async () => {
    const { calls } = orgBackend({
      orgs: [orgRow(1), orgRow(2, { status: 'suspended', owner: { id: 'owner-2' } })],
    });
    renderOrgs();
    const row1 = (await screen.findByText('Org 1', { selector: 'td' })).closest('tr') as HTMLElement;
    expect(within(row1).getByText('Institute')).toBeInTheDocument();
    expect(within(row1).getByText('active')).toHaveClass('badge-success');
    expect(within(row1).getByText('Owner 1')).toBeInTheDocument();
    const row2 = screen.getByText('Org 2', { selector: 'td' }).closest('tr') as HTMLElement;
    expect(within(row2).getByText('Employer')).toBeInTheDocument();
    expect(within(row2).getByText('suspended')).toHaveClass('badge-warning');
    // Owner falls back to the id when neither name nor email is known.
    expect(within(row2).getByText('owner-2')).toBeInTheDocument();
    expect(screen.getByText('Total: 2')).toBeInTheDocument();
    expect(calls[0].search.get('page')).toBe('1');
    expect(calls[0].search.get('limit')).toBe('10');
    expect(['type', 'status', 'search'].some((k) => calls[0].search.has(k))).toBe(false);
    expect(unhandledApiCalls()).toEqual([]);
  });

  it('[TC-FE-ADM-038] search, type and status filters are sent as query params and each resets to page 1', async () => {
    const { calls } = orgBackend({ orgs: Array.from({ length: 12 }, (_, i) => orgRow(i + 1)) });
    const { user } = renderOrgs();
    await screen.findByText('Org 1', { selector: 'td' });
    await user.click(screen.getByRole('button', { name: /Next/ }));
    await screen.findByText('Org 11', { selector: 'td' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter by type' }), 'company');
    await waitFor(() => expect(calls.at(-1)?.search.get('type')).toBe('company'));
    expect(calls.at(-1)?.search.get('page')).toBe('1');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter by status' }), 'suspended');
    await waitFor(() => expect(calls.at(-1)?.search.get('status')).toBe('suspended'));
    await user.type(screen.getByRole('textbox', { name: 'Search organizations by name' }), 'Acme & Co');
    await waitFor(() => expect(calls.at(-1)?.search.get('search')).toBe('Acme & Co'));
    expect(calls.at(-1)?.search.get('type')).toBe('company');
    expect(calls.at(-1)?.search.get('page')).toBe('1');
  });

  it('[TC-FE-ADM-039] paginates: Previous disabled on page 1, Next loads page 2 and is disabled on the last page', async () => {
    orgBackend({ orgs: Array.from({ length: 11 }, (_, i) => orgRow(i + 1)) });
    const { user } = renderOrgs();
    await screen.findByText('Org 1', { selector: 'td' });
    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Previous/ })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /Next/ }));
    expect(await screen.findByText('Org 11', { selector: 'td' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Next/ })).toBeDisabled();
  });

  it('[TC-FE-ADM-040] empty results show "No organizations found."; a load failure shows the error alert', async () => {
    orgBackend({ orgs: [] });
    const { unmount } = renderOrgs();
    expect(await screen.findByText('No organizations found.')).toBeInTheDocument();
    expect(screen.getByText('Page 1 of 1')).toBeInTheDocument();
    unmount();
    server.use(http.get(`${API}/admin/organizations`, () => fail(500, 'Organization index unavailable')));
    renderOrgs();
    expect(await screen.findByRole('alert')).toHaveTextContent('Organization index unavailable');
  });

  it('[TC-FE-ADM-041] "Admin Dashboard" navigates back to /admin', async () => {
    orgBackend();
    const { user } = renderOrgs();
    await user.click(await screen.findByRole('button', { name: 'Admin Dashboard' }));
    expect(currentLocation()).toBe('/admin');
  });
});

describe('OrganizationsAdminPage — create organization', () => {
  it('[TC-FE-ADM-042] the create form toggles open/closed and requires name and owner email (whitespace-only rejected)', async () => {
    const { calls } = orgBackend();
    const { user } = renderOrgs();
    await user.click(await screen.findByRole('button', { name: 'New Organization' }));
    expect(screen.getByLabelText('Organization Name')).toBeRequired();
    expect(screen.getByLabelText('Owner Email')).toHaveAttribute('type', 'email');
    fireEvent.change(screen.getByLabelText('Organization Name'), { target: { value: '   ' } });
    fireEvent.change(screen.getByLabelText('Owner Email'), { target: { value: '  ' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Create Organization' }).closest('form') as HTMLFormElement);
    expect(await screen.findByRole('alert')).toHaveTextContent('Name and owner email are required.');
    expect(posts(calls)).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Organization Name')).not.toBeInTheDocument();
  });

  it('[TC-FE-ADM-043] creating sends trimmed name, type, owner email, optional owner name and an idempotency key, then closes and reloads', async () => {
    const { calls } = orgBackend();
    const { user } = renderOrgs();
    await user.click(await screen.findByRole('button', { name: 'New Organization' }));
    await user.type(screen.getByLabelText('Organization Name'), '  Acme Hiring  ');
    await user.selectOptions(screen.getByLabelText('Type'), 'company');
    await user.type(screen.getByLabelText('Owner Email'), ' owner@acme.qa.example.com ');
    await user.click(screen.getByRole('button', { name: 'Create Organization' }));
    await waitFor(() => expect(screen.queryByLabelText('Organization Name')).not.toBeInTheDocument());
    const create = posts(calls).find((c) => c.path === '/admin/organizations');
    const body = create?.body as Record<string, unknown>;
    expect(body).toMatchObject({ name: 'Acme Hiring', type: 'company', ownerEmail: 'owner@acme.qa.example.com' });
    expect(body).not.toHaveProperty('ownerName');
    expect(typeof body.idempotencyKey).toBe('string');
    expect(calls.filter((c) => c.method === 'GET' && c.path === '/admin/organizations')).toHaveLength(2);
  });

  it('[TC-FE-ADM-044] the owner name (new accounts) is sent when given; a server rejection keeps the form open with the message', async () => {
    orgBackend();
    const create = recorder();
    server.use(
      http.post(`${API}/admin/organizations`, async ({ request }) => {
        await create.record(request);
        return fail(409, 'An organization with this name already exists', 'DUPLICATE_RECORD');
      })
    );
    const { user } = renderOrgs();
    await user.click(await screen.findByRole('button', { name: 'New Organization' }));
    await user.type(screen.getByLabelText('Organization Name'), 'Sunrise Institute');
    await user.type(screen.getByLabelText('Owner Email'), 'ines@sunrise.qa.example.com');
    await user.type(screen.getByLabelText('Owner Name (new accounts only)'), 'Ines Owner');
    await user.click(screen.getByRole('button', { name: 'Create Organization' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('An organization with this name already exists');
    expect(screen.getByLabelText('Organization Name')).toHaveValue('Sunrise Institute');
    expect(create.calls[0].body).toMatchObject({ type: 'institute', ownerName: 'Ines Owner' });
  });

  it('[TC-FE-ADM-045] the create button is disabled and reads "Creating..." while the request is pending', async () => {
    orgBackend();
    const gate = deferred();
    const create = recorder();
    server.use(
      http.post(`${API}/admin/organizations`, async ({ request }) => {
        await create.record(request);
        await gate.promise;
        return ok({}, 201);
      })
    );
    const { user } = renderOrgs();
    await user.click(await screen.findByRole('button', { name: 'New Organization' }));
    await user.type(screen.getByLabelText('Organization Name'), 'Acme');
    await user.type(screen.getByLabelText('Owner Email'), 'o@acme.qa.example.com');
    await user.click(screen.getByRole('button', { name: 'Create Organization' }));
    const busy = screen.getByRole('button', { name: 'Creating...' });
    expect(busy).toBeDisabled();
    await user.click(busy);
    gate.resolve();
    await waitFor(() => expect(screen.queryByLabelText('Organization Name')).not.toBeInTheDocument());
    expect(create.calls).toHaveLength(1);
  });
});

describe('OrganizationsAdminPage — Manage panel', () => {
  it('[TC-FE-ADM-046] Manage loads detail, contracts and payments and shows status, slug, owner, plan and the invitation', async () => {
    const { calls } = orgBackend();
    const { user } = renderOrgs();
    const p = await openManage(user);
    expect(within(p).getByRole('heading', { name: 'Org 1' })).toBeInTheDocument();
    expect(within(p).getByText('Slug').nextElementSibling).toHaveTextContent('org-1');
    expect(within(p).getByText('Owner', { selector: 'dt' }).nextElementSibling).toHaveTextContent('Owner 1 (owner1@qa.example.com)');
    // QA-BL-238 (approved): no planName in this detail -> a readable label, never the raw code.
    expect(within(p).getByText('Plan').nextElementSibling).toHaveTextContent('Institute Starter (active)');
    expect(within(p).getByText('Owner invitation').nextElementSibling).toHaveTextContent(/^pending — expires /);
    const paths = calls.map((c) => `${c.method} ${c.path}`);
    expect(paths).toEqual(
      expect.arrayContaining([
        'GET /admin/organizations/org-1',
        'GET /admin/organizations/org-1/contracts',
        'GET /admin/organizations/org-1/manual-payments',
      ])
    );
    expect(within(p).getByText('No contracts yet.')).toBeInTheDocument();
    expect(within(p).getByText('No manual payments recorded yet.')).toBeInTheDocument();
  });

  it('[TC-FE-ADM-047] groups actions: "Owner and access", a "Restrictive actions" box with danger-outline buttons, and "Financial administration" with financial buttons', async () => {
    orgBackend();
    const { user } = renderOrgs();
    const p = await openManage(user);
    const restrictive = within(p).getByText('Restrictive actions').parentElement as HTMLElement;
    const revoke = within(restrictive).getByRole('button', { name: 'Revoke Owner Invite' });
    const suspend = within(restrictive).getByRole('button', { name: 'Suspend' });
    expect(revoke).toHaveClass('btn-danger-outline');
    expect(suspend).toHaveClass('btn-danger-outline');
    expect(within(restrictive).queryByRole('button', { name: 'Resend Owner Invite' })).not.toBeInTheDocument();
    expect(within(p).getByRole('button', { name: 'Resend Owner Invite' })).toHaveClass('btn-secondary');
    expect(within(p).getByText('Financial administration')).toBeInTheDocument();
    expect(within(p).getByRole('button', { name: 'New Contract' })).toHaveClass('btn-financial');
    expect(within(p).getByRole('button', { name: 'Record Payment' })).toHaveClass('btn-financial');
    // An active organization cannot be "reactivated".
    expect(within(p).queryByRole('button', { name: 'Reactivate' })).not.toBeInTheDocument();
  });

  it('[TC-FE-ADM-048] a suspended organization offers Reactivate (no Suspend); an archived one has Suspend disabled', async () => {
    orgBackend({
      orgs: [orgRow(1, { status: 'suspended' }), orgRow(2, { status: 'archived' })],
      detail: { 'org-1': orgDetail(1, { status: 'suspended' }), 'org-2': orgDetail(2, { status: 'archived' }) },
    });
    const { user } = renderOrgs();
    let p = await openManage(user, 'Org 1');
    expect(within(p).getByRole('button', { name: 'Reactivate' })).toBeEnabled();
    expect(within(p).queryByRole('button', { name: 'Suspend' })).not.toBeInTheDocument();
    await user.click(within(p).getByRole('button', { name: 'Close organization panel' }));
    expect(screen.queryByRole('region', { name: 'Organization management' })).not.toBeInTheDocument();
    p = await openManage(user, 'Org 2');
    expect(within(p).getByRole('button', { name: 'Suspend' })).toBeDisabled();
    expect(within(p).queryByRole('button', { name: 'Reactivate' })).not.toBeInTheDocument();
  });

  it('[TC-FE-ADM-049] Suspend requires confirmation; confirmed it POSTs suspend and refreshes detail and list', async () => {
    const { state, calls } = orgBackend();
    const dialogs = stubDialogs({ confirm: false });
    const { user } = renderOrgs();
    const p = await openManage(user);
    await user.click(within(p).getByRole('button', { name: 'Suspend' }));
    expect(dialogs.confirm).toHaveBeenCalledWith(expect.stringContaining('Suspend this organization?'));
    expect(posts(calls)).toHaveLength(0);
    dialogs.confirm.mockReturnValue(true);
    state.detail['org-1'] = orgDetail(1, { status: 'suspended' });
    await user.click(within(p).getByRole('button', { name: 'Suspend' }));
    expect(await within(panel()).findByRole('button', { name: 'Reactivate' })).toBeInTheDocument();
    expect(posts(calls).map((c) => c.path)).toEqual(['/admin/organizations/org-1/suspend']);
  });

  it('[TC-FE-ADM-050] Reactivate POSTs reactivate without a confirmation prompt', async () => {
    const { calls } = orgBackend({ orgs: [orgRow(1, { status: 'suspended' })], detail: { 'org-1': orgDetail(1, { status: 'suspended' }) } });
    const dialogs = stubDialogs();
    const { user } = renderOrgs();
    const p = await openManage(user);
    await user.click(within(p).getByRole('button', { name: 'Reactivate' }));
    await waitFor(() => expect(posts(calls).map((c) => c.path)).toEqual(['/admin/organizations/org-1/reactivate']));
    expect(dialogs.confirm).not.toHaveBeenCalled();
  });

  it('[TC-FE-ADM-051] Resend Owner Invite POSTs resend; Revoke asks for confirmation first and cancel sends nothing', async () => {
    const { calls } = orgBackend();
    const dialogs = stubDialogs({ confirm: false });
    const { user } = renderOrgs();
    const p = await openManage(user);
    await user.click(within(p).getByRole('button', { name: 'Resend Owner Invite' }));
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    await user.click(within(p).getByRole('button', { name: 'Revoke Owner Invite' }));
    expect(dialogs.confirm).toHaveBeenCalledWith(expect.stringContaining('Revoke the pending owner invitation?'));
    dialogs.confirm.mockReturnValue(true);
    await user.click(within(panel()).getByRole('button', { name: 'Revoke Owner Invite' }));
    await waitFor(() => expect(posts(calls)).toHaveLength(2));
    expect(posts(calls).map((c) => c.path)).toEqual([
      '/admin/organizations/org-1/owner-invitation/resend',
      '/admin/organizations/org-1/owner-invitation/revoke',
    ]);
  });

  it('[TC-FE-ADM-052] a failed owner action shows the server message in the panel and re-enables the buttons', async () => {
    orgBackend();
    server.use(
      http.post(`${API}/admin/organizations/:id/owner-invitation/resend`, () =>
        fail(429, 'Invitation was resent recently. Try again in 5 minutes.', 'RATE_LIMITED', { retryAfterSeconds: 300 })
      )
    );
    const { user } = renderOrgs();
    const p = await openManage(user);
    await user.click(within(p).getByRole('button', { name: 'Resend Owner Invite' }));
    expect(await within(panel()).findByRole('alert')).toHaveTextContent('Invitation was resent recently. Try again in 5 minutes.');
    expect(within(panel()).getByRole('button', { name: 'Resend Owner Invite' })).toBeEnabled();
  });

  it('[TC-FE-ADM-053] Change Owner opens a form; Transfer confirms with the trimmed email, POSTs it and closes the form', async () => {
    const { calls } = orgBackend();
    const dialogs = stubDialogs({ confirm: true });
    const { user } = renderOrgs();
    const p = await openManage(user);
    await user.click(within(p).getByRole('button', { name: 'Change Owner' }));
    const email = within(p).getByRole('textbox', { name: 'New owner email' });
    expect(email).toBeRequired();
    await user.type(email, '  new.owner@qa.example.com ');
    await user.click(within(p).getByRole('button', { name: 'Transfer' }));
    expect(dialogs.confirm).toHaveBeenCalledWith(
      'Transfer ownership to new.owner@qa.example.com? The previous owner keeps admin-level access.'
    );
    await waitFor(() => expect(within(panel()).queryByRole('textbox', { name: 'New owner email' })).not.toBeInTheDocument());
    const change = posts(calls).find((c) => c.path === '/admin/organizations/org-1/change-owner');
    expect(change?.body).toEqual({ email: 'new.owner@qa.example.com' });
  });

  it('[TC-FE-ADM-054] declining the transfer confirmation, or an empty email, sends no request; a server rejection is shown', async () => {
    const { calls } = orgBackend();
    const dialogs = stubDialogs({ confirm: false });
    const { user } = renderOrgs();
    const p = await openManage(user);
    await user.click(within(p).getByRole('button', { name: 'Change Owner' }));
    const form = within(p).getByRole('textbox', { name: 'New owner email' }).closest('form') as HTMLFormElement;
    fireEvent.change(within(p).getByRole('textbox', { name: 'New owner email' }), { target: { value: '   ' } });
    fireEvent.submit(form);
    expect(dialogs.confirm).not.toHaveBeenCalled();
    fireEvent.change(within(p).getByRole('textbox', { name: 'New owner email' }), { target: { value: 'x@qa.example.com' } });
    fireEvent.submit(form);
    expect(dialogs.confirm).toHaveBeenCalledTimes(1);
    expect(posts(calls)).toHaveLength(0);
    server.use(http.post(`${API}/admin/organizations/:id/change-owner`, () => fail(409, 'Cannot change the owner of a suspended organization')));
    dialogs.confirm.mockReturnValue(true);
    fireEvent.submit(form);
    expect(await within(panel()).findByRole('alert')).toHaveTextContent('Cannot change the owner of a suspended organization');
  });

  it('[TC-FE-ADM-055] an organization with no subscription or invitation shows "None assigned" and "None"', async () => {
    orgBackend({ detail: { 'org-1': orgDetail(1, { subscription: null, ownerInvitation: null }) } });
    const { user } = renderOrgs();
    const p = await openManage(user);
    expect(within(p).getByText('Plan').nextElementSibling).toHaveTextContent('None assigned');
    expect(within(p).getByText('Owner invitation').nextElementSibling).toHaveTextContent('None');
  });
});

describe('OrganizationsAdminPage — contracts', () => {
  it('[TC-FE-ADM-056] lists contracts with code, status badge, billing model, ₹ value and term; actions depend on status', async () => {
    orgBackend({
      contracts: [
        contract(1),
        contract(2, { status: 'active', endDate: '2027-12-31T00:00:00.000Z' }),
        contract(3, { status: 'expired', contractValueInrPaise: undefined }),
        contract(4, { status: 'cancelled' }),
      ],
    });
    const { user } = renderOrgs();
    const p = await openManage(user);
    const row = (code: string) => within(p).getByText(code).closest('tr') as HTMLElement;
    expect(within(row('CTR-1')).getByText('draft')).toHaveClass('badge-neutral');
    expect(within(row('CTR-1')).getByText('₹120000.00')).toBeInTheDocument();
    expect(within(row('CTR-1')).getByRole('button', { name: 'Activate' })).toHaveClass('btn-financial');
    expect(within(row('CTR-1')).queryByRole('button', { name: 'Expire' })).not.toBeInTheDocument();
    expect(within(row('CTR-2')).getByText('active')).toHaveClass('badge-success');
    expect(within(row('CTR-2')).getByRole('button', { name: 'Expire' })).toHaveClass('btn-danger-outline');
    expect(within(row('CTR-2')).getByRole('button', { name: 'Cancel' })).toHaveClass('btn-danger-outline');
    expect(within(row('CTR-2')).queryByRole('button', { name: 'Activate' })).not.toBeInTheDocument();
    expect(within(row('CTR-3')).getByText('—')).toBeInTheDocument();
    expect(within(row('CTR-3')).queryAllByRole('button')).toHaveLength(0);
    expect(within(row('CTR-4')).getByText('cancelled')).toHaveClass('badge-danger');
    expect(within(row('CTR-4')).queryAllByRole('button')).toHaveLength(0);
  });

  it('[TC-FE-ADM-057] Activate POSTs immediately and refreshes contracts and detail; Expire/Cancel confirm first', async () => {
    const { state, calls } = orgBackend({ contracts: [contract(1), contract(2, { status: 'active' })] });
    const dialogs = stubDialogs({ confirm: false });
    const { user } = renderOrgs();
    const p = await openManage(user);
    const row = (code: string) => within(panel()).getByText(code).closest('tr') as HTMLElement;
    await user.click(within(row('CTR-2')).getByRole('button', { name: 'Expire' }));
    expect(dialogs.confirm).toHaveBeenCalledWith('Mark this contract as expired?');
    await user.click(within(row('CTR-2')).getByRole('button', { name: 'Cancel' }));
    expect(dialogs.confirm).toHaveBeenCalledWith('Cancel this contract?');
    expect(posts(calls)).toHaveLength(0);
    state.contracts = [contract(1, { status: 'active' }), contract(2, { status: 'active' })];
    const before = calls.filter((c) => c.path === '/admin/organizations/org-1').length;
    await user.click(within(row('CTR-1')).getByRole('button', { name: 'Activate' }));
    await waitFor(() => expect(within(row('CTR-1')).getByText('active')).toBeInTheDocument());
    expect(posts(calls).map((c) => c.path)).toEqual(['/admin/organizations/org-1/contracts/c-1/activate']);
    expect(calls.filter((c) => c.path === '/admin/organizations/org-1').length).toBe(before + 1);
    dialogs.confirm.mockReturnValue(true);
    await user.click(within(row('CTR-2')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(posts(calls)).toHaveLength(2));
    expect(posts(calls)[1].path).toBe('/admin/organizations/org-1/contracts/c-2/cancel');
    expect(p).toBeInTheDocument();
  });

  it('[TC-FE-ADM-058] a rejected lifecycle action shows the server error in the contracts area', async () => {
    orgBackend({ contracts: [contract(1)] });
    server.use(
      http.post(`${API}/admin/organizations/:id/contracts/:cid/activate`, () =>
        fail(400, 'Unknown plan code INSTITUTE_GOLD', 'VALIDATION_ERROR')
      )
    );
    const { user } = renderOrgs();
    const p = await openManage(user);
    await user.click(within(p).getByRole('button', { name: 'Activate' }));
    expect(await within(panel()).findByRole('alert')).toHaveTextContent('Unknown plan code INSTITUTE_GOLD');
  });

  it('[TC-FE-ADM-059] New Contract requires a start date (no request without it)', async () => {
    const { calls } = orgBackend();
    const { user } = renderOrgs();
    const p = await openManage(user);
    await user.click(within(p).getByRole('button', { name: 'New Contract' }));
    expect(within(p).getByLabelText('Start Date')).toBeRequired();
    fireEvent.submit(within(p).getByRole('button', { name: 'Create Contract (draft)' }).closest('form') as HTMLFormElement);
    expect(await within(panel()).findByRole('alert')).toHaveTextContent('Start date is required.');
    expect(posts(calls)).toHaveLength(0);
  });

  it('[TC-FE-ADM-060] creating a contract converts rupees to paise, numbers credits, omits blank optionals, closes the form and reloads', async () => {
    const { state, calls } = orgBackend();
    const { user } = renderOrgs();
    const p = await openManage(user);
    await user.click(within(p).getByRole('button', { name: 'New Contract' }));
    fireEvent.change(within(p).getByLabelText('Start Date'), { target: { value: '2027-01-01' } });
    fireEvent.change(within(p).getByLabelText('End Date (optional)'), { target: { value: '2027-12-31' } });
    await user.selectOptions(within(p).getByLabelText('Billing Model'), 'annual');
    await user.type(within(p).getByLabelText('Plan Code (optional)'), ' INSTITUTE_STARTER ');
    // Whole rupees: the field has no step, so a browser rejects paise (QA-BL-153, see defects/ws3-contract-value-paise).
    await user.type(within(p).getByLabelText('Contract Value (₹, optional)'), '125000');
    await user.type(within(p).getByLabelText('Credit Allowance (optional)'), '300');
    state.contracts = [contract(9, { contractCode: 'CTR-NEW' })];
    await user.click(within(p).getByRole('button', { name: 'Create Contract (draft)' }));
    expect(await within(panel()).findByText('CTR-NEW')).toBeInTheDocument();
    expect(within(panel()).queryByLabelText('Start Date')).not.toBeInTheDocument();
    const body = posts(calls)[0].body;
    expect(posts(calls)[0].path).toBe('/admin/organizations/org-1/contracts');
    expect(body).toEqual({
      startDate: '2027-01-01',
      endDate: '2027-12-31',
      billingModel: 'annual',
      planCode: 'INSTITUTE_STARTER',
      contractValueInrPaise: 12500000,
      creditAllowance: 300,
    });
  });

  it('[TC-FE-ADM-061] a contract rejected by the server keeps the form open and shows the message', async () => {
    orgBackend();
    server.use(
      http.post(`${API}/admin/organizations/:id/contracts`, () => fail(400, 'endDate must be after startDate', 'VALIDATION_ERROR'))
    );
    const { user } = renderOrgs();
    const p = await openManage(user);
    await user.click(within(p).getByRole('button', { name: 'New Contract' }));
    fireEvent.change(within(p).getByLabelText('Start Date'), { target: { value: '2027-06-01' } });
    fireEvent.change(within(p).getByLabelText('End Date (optional)'), { target: { value: '2027-01-01' } });
    await user.click(within(p).getByRole('button', { name: 'Create Contract (draft)' }));
    expect(await within(panel()).findByRole('alert')).toHaveTextContent('endDate must be after startDate');
    expect(within(panel()).getByLabelText('Start Date')).toHaveValue('2027-06-01');
  });
});

describe('OrganizationsAdminPage — manual payments', () => {
  const openPaymentForm = async (user: ReturnType<typeof renderOrgs>['user']) => {
    const p = await openManage(user);
    await user.click(within(p).getByRole('button', { name: 'Record Payment' }));
    const form = within(p).getByLabelText('Amount (₹)').closest('form') as HTMLFormElement;
    return { p, form };
  };

  it('[TC-FE-ADM-062] lists manual payments with humanised method, amount, reference and date', async () => {
    orgBackend({
      payments: [
        { id: 'mp-1', organizationId: 'org-1', method: 'bank_transfer', amountPaise: 2500050, currency: 'INR', referenceNote: 'UTR 998877', paymentDate: '2026-12-10T00:00:00.000Z', source: 'admin', createdAt: '2026-12-10T00:00:00.000Z' },
        { id: 'mp-2', organizationId: 'org-1', method: 'offline', amountPaise: 100, currency: 'INR', paymentDate: '2026-12-11T00:00:00.000Z', source: 'admin', createdAt: '2026-12-11T00:00:00.000Z' },
      ],
    });
    const { user } = renderOrgs();
    const p = await openManage(user);
    const first = within(p).getByText('UTR 998877').closest('tr') as HTMLElement;
    expect(within(first).getByText('bank transfer')).toBeInTheDocument();
    expect(within(first).getByText('25000.50 INR')).toBeInTheDocument();
    const second = within(p).getByText('1.00 INR').closest('tr') as HTMLElement;
    expect(within(second).getByText('—')).toBeInTheDocument();
  });

  it('[TC-FE-ADM-063] a zero or negative amount is rejected with "A positive payment amount is required." and no request', async () => {
    const { calls } = orgBackend();
    const { user } = renderOrgs();
    const { form } = await openPaymentForm(user);
    for (const amount of ['0', '-10', '0.001']) {
      fireEvent.change(within(form).getByLabelText('Amount (₹)'), { target: { value: amount } });
      fireEvent.change(within(form).getByLabelText('Payment Date'), { target: { value: '2026-12-15' } });
      fireEvent.submit(form);
      expect(await within(panel()).findByRole('alert')).toHaveTextContent('A positive payment amount is required.');
    }
    expect(posts(calls)).toHaveLength(0);
  });

  it('[TC-FE-ADM-064] a missing payment date is rejected with "Payment date is required."', async () => {
    const { calls } = orgBackend();
    const { user } = renderOrgs();
    const { form } = await openPaymentForm(user);
    fireEvent.change(within(form).getByLabelText('Amount (₹)'), { target: { value: '100' } });
    fireEvent.submit(form);
    expect(await within(panel()).findByRole('alert')).toHaveTextContent('Payment date is required.');
    expect(posts(calls)).toHaveLength(0);
  });

  it('[TC-FE-ADM-065] recording a payment sends method, paise amount, date, linked contract and trimmed notes, then reloads', async () => {
    const { state, calls } = orgBackend({ contracts: [contract(1, { status: 'active' })] });
    const { user } = renderOrgs();
    const { form } = await openPaymentForm(user);
    await user.selectOptions(within(form).getByLabelText('Method'), 'invoice');
    await user.type(within(form).getByLabelText('Amount (₹)'), '49999.99');
    fireEvent.change(within(form).getByLabelText('Payment Date'), { target: { value: '2026-12-15' } });
    await user.selectOptions(within(form).getByLabelText('Contract (optional)'), 'CTR-1');
    await user.type(within(form).getByLabelText('Reference Note (optional)'), ' INV-2026-77 ');
    state.payments = [
      { id: 'mp-9', organizationId: 'org-1', method: 'invoice', amountPaise: 4999999, currency: 'INR', referenceNote: 'INV-2026-77', paymentDate: '2026-12-15T00:00:00.000Z', source: 'admin', createdAt: '2026-12-15T00:00:00.000Z' },
    ];
    await user.click(within(form).getByRole('button', { name: 'Record Payment' }));
    expect(await within(panel()).findByText('49999.99 INR')).toBeInTheDocument();
    const rec = posts(calls).find((c) => c.path === '/admin/organizations/org-1/manual-payments');
    expect(rec?.body).toEqual({
      method: 'invoice',
      amountPaise: 4999999,
      referenceNote: 'INV-2026-77',
      paymentDate: '2026-12-15',
      contractId: 'c-1',
    });
  });

  it('[TC-FE-ADM-066] a payment rejected by the server (e.g. another organization\'s contract) shows the message', async () => {
    orgBackend();
    server.use(
      http.post(`${API}/admin/organizations/:id/manual-payments`, () => fail(400, 'Contract does not belong to this organization'))
    );
    const { user } = renderOrgs();
    const { form } = await openPaymentForm(user);
    fireEvent.change(within(form).getByLabelText('Amount (₹)'), { target: { value: '10' } });
    fireEvent.change(within(form).getByLabelText('Payment Date'), { target: { value: '2026-12-15' } });
    fireEvent.submit(form);
    expect(await within(panel()).findByRole('alert')).toHaveTextContent('Contract does not belong to this organization');
  });
});

describe('OrganizationsAdminPage — access control', () => {
  it('[TC-FE-ADM-067] non-admins (individual, company owner, institute owner) opening /admin/organizations go to /setup with no admin request', async () => {
    for (const role of ['INDIVIDUAL_USER', 'COMPANY_OWNER', 'INSTITUTE_OWNER'] as const) {
      SESSIONS[role]();
      const adminCalls = recorder();
      server.use(
        http.all(`${API}/admin/*`, async ({ request }) => {
          await adminCalls.record(request);
          return fail(403, 'Admin access required');
        })
      );
      const { unmount } = renderApp('/admin/organizations');
      await waitFor(() => expect(window.location.pathname).toBe('/setup'));
      expect(screen.queryByRole('button', { name: 'New Organization' })).not.toBeInTheDocument();
      expect(adminCalls.calls).toHaveLength(0);
      unmount();
    }
  });
});
