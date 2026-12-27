import { describe, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { http } from 'msw';
import InstituteBranchesPage from '../../pages/institute/InstituteBranchesPage';
import { renderWithProviders } from '../../test/render';
import { API, COMPANY, SESSIONS, fail, ok, server } from '../../test/fakeBackend';
import type { InstituteBranch } from '../../api/instituteApi';
import {
  ARCHIVED_INSTITUTE,
  INST,
  field,
  instPath,
  instituteSession,
  makeBranch,
  page,
  pagination,
  recorder,
  settle,
  trackNetwork,
  type InstituteRole,
} from './helpers';

trackNetwork();

const ROUTE = '/organizations/:organizationId/institute/branches';

function setup(opts: { role?: InstituteRole; branches?: InstituteBranch[]; total?: number; archived?: boolean } = {}) {
  instituteSession(opts.role ?? 'owner', opts.archived ? { organization: ARCHIVED_INSTITUTE } : {});
  const rec = recorder();
  let rows = opts.branches ?? [makeBranch()];
  server.use(
    http.get(`${API}/organizations/:id/branches`, async ({ request }) => {
      await rec.record(request);
      return ok({ branches: rows, pagination: pagination(opts.total ?? rows.length) });
    }),
    http.post(`${API}/organizations/:id/branches`, async ({ request }) => {
      const c = await rec.record(request);
      const created = makeBranch({ id: 'br-new', ...(c.body as Partial<InstituteBranch>) });
      rows = [...rows, created];
      return ok({ branch: created }, 201);
    }),
    http.put(`${API}/organizations/:id/branches/:branchId`, async ({ request }) => {
      await rec.record(request);
      return ok({ branch: makeBranch() });
    }),
    http.delete(`${API}/organizations/:id/branches/:branchId`, async ({ request, params }) => {
      await rec.record(request);
      rows = rows.map((b) => (b.id === params.branchId ? { ...b, status: 'inactive' } : b));
      return ok({});
    })
  );
  const view = renderWithProviders(<InstituteBranchesPage />, { path: instPath('/institute/branches'), route: ROUTE });
  return { ...view, rec, listCalls: () => rec.find('GET', `/organizations/${INST}/branches`) };
}

describe('InstituteBranchesPage (M07)', () => {
  it('[TC-FE-INST-001] lists branches with code, location, contact, status and pagination totals', async () => {
    const { listCalls } = setup({
      branches: [makeBranch(), makeBranch({ id: 'br-2', name: 'Nagpur Centre', code: undefined, city: undefined, state: undefined, contactEmail: undefined, contactPhone: '+91 98200 00000', status: 'inactive' })],
    });
    await settle();
    const p = page();
    expect(p.getByText('Pune Campus')).toBeInTheDocument();
    expect(p.getByText('PUN')).toBeInTheDocument();
    expect(p.getByText('Pune, Maharashtra')).toBeInTheDocument();
    expect(p.getByText('pune@sunrise.qa.example.com')).toBeInTheDocument();
    expect(p.getByText('+91 98200 00000')).toBeInTheDocument();
    expect(p.getByText('inactive')).toBeInTheDocument();
    expect(p.getByText(/Page 1 of 1/)).toHaveTextContent('Page 1 of 1 · 2 total');
    expect(listCalls().at(-1)?.query).toEqual({ page: '1', limit: '20' });
  });

  it('[TC-FE-INST-002] shows the empty state and no pagination when there are no branches', async () => {
    setup({ branches: [] });
    await settle();
    expect(page().getByText('No branches match these filters.')).toBeInTheDocument();
    expect(page().queryByText(/Page 1 of/)).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-003] shows the load error with the server message and recovers on Try Again', async () => {
    const { user } = setup();
    let failNext = true;
    server.use(
      http.get(`${API}/organizations/:id/branches`, () => {
        if (failNext) return fail(500, 'Branch store unavailable');
        return ok({ branches: [makeBranch()], pagination: pagination(1) });
      })
    );
    await settle();
    expect(page().getByText("Couldn't load branches")).toBeInTheDocument();
    expect(page().getByText('Branch store unavailable')).toBeInTheDocument();
    failNext = false;
    await user.click(page().getByRole('button', { name: 'Try Again' }));
    expect(await page().findByText('Pune Campus')).toBeInTheDocument();
  });

  it('[TC-FE-INST-004] the status filter requests only inactive branches and returns to page 1', async () => {
    const { user, listCalls } = setup({ total: 45 });
    await settle();
    await user.click(page().getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(listCalls().at(-1)?.query.page).toBe('2'));
    await user.selectOptions(page().getByDisplayValue('All statuses'), 'inactive');
    await waitFor(() => expect(listCalls().at(-1)?.query).toEqual({ page: '1', limit: '20', status: 'inactive' }));
  });

  it('[TC-FE-INST-005] paginates 45 branches over 3 pages with previous/next disabled at the edges', async () => {
    const { user, listCalls } = setup({ total: 45 });
    await settle();
    const prev = page().getByRole('button', { name: 'Previous page' });
    const next = page().getByRole('button', { name: 'Next page' });
    expect(page().getByText(/Page 1 of 3/)).toBeInTheDocument();
    expect(prev).toBeDisabled();
    await user.click(next);
    expect(await page().findByText(/Page 2 of 3/)).toBeInTheDocument();
    await user.click(page().getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(listCalls().at(-1)?.query.page).toBe('3'));
    expect(await page().findByText(/Page 3 of 3/)).toBeInTheDocument();
    expect(page().getByRole('button', { name: 'Next page' })).toBeDisabled();
    expect(page().getByRole('button', { name: 'Previous page' })).toBeEnabled();
  });

  it('[TC-FE-INST-006] rejects a blank or whitespace-only branch name without calling the API', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Add Branch/ }));
    await user.click(page().getByRole('button', { name: 'Create Branch' }));
    expect(page().getByRole('alert')).toHaveTextContent('Name is required');
    await user.type(field('Name'), '   ');
    await user.click(page().getByRole('button', { name: 'Create Branch' }));
    expect(page().getByRole('alert')).toHaveTextContent('Name is required');
    expect(rec.find('POST', `/organizations/${INST}/branches`)).toHaveLength(0);
  });

  it('[TC-FE-INST-007] creates a branch with every entered field, closes the form and reloads the list', async () => {
    const { user, rec, listCalls } = setup();
    await settle();
    const before = listCalls().length;
    await user.click(page().getByRole('button', { name: /Add Branch/ }));
    await user.type(field('Name'), 'Mumbai Hub');
    await user.type(field('Code (optional)'), 'MUM');
    await user.type(field('City'), 'Mumbai');
    await user.type(field('State'), 'Maharashtra');
    await user.type(field('Contact Email'), 'mumbai@sunrise.qa.example.com');
    await user.click(page().getByRole('button', { name: 'Create Branch' }));
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/branches`)).toHaveLength(1));
    expect(rec.find('POST', `/organizations/${INST}/branches`)[0].body).toMatchObject({
      name: 'Mumbai Hub',
      code: 'MUM',
      city: 'Mumbai',
      state: 'Maharashtra',
      contactEmail: 'mumbai@sunrise.qa.example.com',
    });
    expect(await page().findByText('Mumbai Hub')).toBeInTheDocument();
    expect(page().queryByRole('button', { name: 'Create Branch' })).not.toBeInTheDocument();
    expect(listCalls().length).toBeGreaterThan(before);
  });

  it('[TC-FE-INST-008] keeps the form open with the entered values and shows a duplicate-name 409 from the server', async () => {
    const { user } = setup();
    server.use(http.post(`${API}/organizations/:id/branches`, () => fail(409, 'A branch with this name already exists')));
    await settle();
    await user.click(page().getByRole('button', { name: /Add Branch/ }));
    await user.type(field('Name'), 'Pune Campus');
    await user.click(page().getByRole('button', { name: 'Create Branch' }));
    expect(await page().findByText('A branch with this name already exists')).toBeInTheDocument();
    expect(field('Name')).toHaveValue('Pune Campus');
    expect(page().getByRole('button', { name: 'Create Branch' })).toBeEnabled();
  });

  it('[TC-FE-INST-009] surfaces a 429 rate-limit message on create without closing the form', async () => {
    const { user } = setup();
    server.use(
      http.post(`${API}/organizations/:id/branches`, () =>
        fail(429, 'Too many requests, please try again in 30 seconds.', 'RATE_LIMITED', { retryAfterSeconds: 30 })
      )
    );
    await settle();
    await user.click(page().getByRole('button', { name: /Add Branch/ }));
    await user.type(field('Name'), 'Thane');
    await user.click(page().getByRole('button', { name: 'Create Branch' }));
    expect(await page().findByText('Too many requests, please try again in 30 seconds.')).toBeInTheDocument();
    expect(field('Name')).toHaveValue('Thane');
  });

  it('[TC-FE-INST-010] limits the branch name to 150 characters (boundary) in what is sent', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Add Branch/ }));
    await user.type(field('Name'), 'x'.repeat(155));
    await user.click(page().getByRole('button', { name: 'Create Branch' }));
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/branches`)).toHaveLength(1));
    expect((rec.find('POST', `/organizations/${INST}/branches`)[0].body as { name: string }).name).toHaveLength(150);
  });

  it('[TC-FE-INST-011] edit pre-fills the branch and saves it with PUT to that branch', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: 'Edit branch' }));
    expect(field('Name')).toHaveValue('Pune Campus');
    expect(field('City')).toHaveValue('Pune');
    await user.clear(field('Name'));
    await user.type(field('Name'), 'Pune Main Campus');
    await user.click(page().getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(rec.find('PUT', `/organizations/${INST}/branches/br-1`)).toHaveLength(1));
    expect(rec.find('PUT', `/organizations/${INST}/branches/br-1`)[0].body).toMatchObject({ name: 'Pune Main Campus', city: 'Pune' });
  });

  it('[TC-FE-INST-012] deactivation asks for confirmation; cancelling sends nothing, confirming deactivates and hides the action', async () => {
    const { user, rec } = setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    await settle();
    await user.click(page().getByRole('button', { name: 'Deactivate branch' }));
    expect(confirm).toHaveBeenLastCalledWith('Deactivate branch "Pune Campus"?');
    expect(rec.find('DELETE', `/organizations/${INST}/branches/br-1`)).toHaveLength(0);
    await user.click(page().getByRole('button', { name: 'Deactivate branch' }));
    await waitFor(() => expect(rec.find('DELETE', `/organizations/${INST}/branches/br-1`)).toHaveLength(1));
    expect(await page().findByText('inactive')).toBeInTheDocument();
    expect(page().queryByRole('button', { name: 'Deactivate branch' })).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-013] shows the server message when deactivation fails', async () => {
    const { user } = setup();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    server.use(http.delete(`${API}/organizations/:id/branches/:branchId`, () => fail(409, 'Branch still has active courses')));
    await settle();
    await user.click(page().getByRole('button', { name: 'Deactivate branch' }));
    expect(await page().findByRole('alert')).toHaveTextContent('Branch still has active courses');
  });

  it.each([
    ['TC-FE-INST-014', 'trainer'],
    ['TC-FE-INST-015', 'member'],
  ] as const)('[%s] an institute %s (no organization:update) sees the list but no create, edit or deactivate controls', async (_id, role) => {
    setup({ role });
    await settle();
    expect(page().getByText('Pune Campus')).toBeInTheDocument();
    expect(page().queryByRole('button', { name: /Add Branch/ })).not.toBeInTheDocument();
    expect(page().queryByRole('button', { name: 'Edit branch' })).not.toBeInTheDocument();
    expect(page().queryByRole('button', { name: 'Deactivate branch' })).not.toBeInTheDocument();
    expect(page().queryByText('Actions')).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-016] an institute admin can create branches', async () => {
    const { user, rec } = setup({ role: 'admin' });
    await settle();
    await user.click(page().getByRole('button', { name: /Add Branch/ }));
    await user.type(field('Name'), 'Admin Branch');
    await user.click(page().getByRole('button', { name: 'Create Branch' }));
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/branches`)).toHaveLength(1));
  });

  it('[TC-FE-INST-017] an archived institute is read-only for its owner', async () => {
    setup({ archived: true });
    await settle();
    expect(page().getByText('Pune Campus')).toBeInTheDocument();
    expect(page().queryByRole('button', { name: /Add Branch/ })).not.toBeInTheDocument();
    expect(page().queryByRole('button', { name: 'Edit branch' })).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-018] a company owner sees "Not available" and no branch request is made', async () => {
    SESSIONS.COMPANY_OWNER();
    const rec = recorder();
    server.use(http.get(`${API}/organizations/:id/branches`, async ({ request }) => {
      await rec.record(request);
      return ok({ branches: [], pagination: pagination(0) });
    }));
    renderWithProviders(<InstituteBranchesPage />, { path: `/organizations/${COMPANY.id}/institute/branches`, route: ROUTE });
    await settle();
    expect(page().getByRole('heading', { name: 'Not available' })).toBeInTheDocument();
    expect(page().getByText('Branches are only available for institute organizations.')).toBeInTheDocument();
    expect(rec.calls).toHaveLength(0);
  });
});
