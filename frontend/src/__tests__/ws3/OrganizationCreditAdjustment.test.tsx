/**
 * QA-5 (QA-BL-297): Super Admin organization interview-credit adjustment from the Manage panel of
 * OrganizationsAdminPage, reusing AdminCreditAdjustmentDialog with an organization target. Runs against the MSW fake
 * backend with response shapes copied from backend BillingAdminService (adjustOrganizationCredits /
 * getOrganizationCredits, with `actor` per QA-BL-295) and the shared validation rules of admin.routes.ts (QA-BL-296).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import OrganizationsAdminPage from '../../pages/OrganizationsAdminPage';
import { renderWithProviders } from '../../test/render';
import { API, SESSIONS, fail, ok, server } from '../../test/fakeBackend';
import { deferred, recorder } from './helpers';

type Status = 'active' | 'suspended' | 'archived';

const orgRow = (i: number, status: Status = 'active') => ({
  id: `org-${i}`,
  name: `Org ${i}`,
  slug: `org-${i}`,
  type: i % 2 ? 'institute' : 'company',
  status,
  owner: { id: `owner-${i}`, name: `Owner ${i}`, email: `owner${i}@qa.example.com` },
  createdAt: '2026-12-01T12:00:00.000Z',
});

const LEDGER = {
  balance: 3,
  page: 1,
  limit: 10,
  total: 2,
  transactions: [
    {
      type: 'ADMIN_ADJUSTMENT',
      amount: 3,
      balanceAfter: 3,
      description: 'Pilot allowance',
      referenceType: 'admin',
      createdAt: '2026-12-10T10:00:00.000Z',
      actor: { id: 'a1', name: 'QA Super Admin', email: 'superadmin@qa.example.com' } as { id: string; name: string; email: string } | null,
    },
    { type: 'CONSUME', amount: -1, balanceAfter: 0, description: 'Interview', referenceType: 'interview', createdAt: '2026-12-01T10:00:00.000Z', actor: null },
  ],
};

type AdjustBody = { amount: number; reason: string; idempotencyKey: string };

/** Organization list/detail plus the two credit endpoints; returns the recorded credit calls. */
function backend(statuses: Status[] = ['active'], options: { ledgers?: Array<typeof LEDGER>; replies?: Array<(b: AdjustBody) => Response | Promise<Response>> } = {}) {
  const orgs = statuses.map((s, i) => orgRow(i + 1, s));
  const ledgers = options.ledgers ?? [LEDGER];
  const replies = options.replies ?? [(b: AdjustBody) => ok({ type: 'ADMIN_ADJUSTMENT', amount: b.amount, balanceAfter: 3 + b.amount, description: b.reason, createdAt: '2026-12-24T09:00:00.000Z' })];
  const gets = recorder();
  const posts = recorder();
  server.use(
    http.get(`${API}/admin/organizations`, () => ok({ organizations: orgs, pagination: { page: 1, limit: 10, total: orgs.length, pages: 1 } })),
    http.get(`${API}/admin/organizations/:id`, ({ params }) => {
      const org = orgs.find((o) => o.id === params.id);
      return org ? ok({ ...org, ownerInvitation: null, subscription: null }) : fail(404, 'Organization not found');
    }),
    http.get(`${API}/admin/organizations/:id/contracts`, () => ok({ contracts: [], total: 0 })),
    http.get(`${API}/admin/organizations/:id/manual-payments`, () => ok({ payments: [], total: 0 })),
    http.get(`${API}/admin/organizations/:id/interview-credits`, async ({ request }) => {
      await gets.record(request);
      return ok(ledgers[Math.min(gets.calls.length - 1, ledgers.length - 1)]);
    }),
    http.post(`${API}/admin/organizations/:id/interview-credits/adjust`, async ({ request }) => {
      const c = await posts.record(request);
      return replies[Math.min(posts.calls.length - 1, replies.length - 1)](c.body as AdjustBody);
    })
  );
  return { gets: gets.calls, posts: posts.calls };
}

const renderOrgs = () => renderWithProviders(<OrganizationsAdminPage />, { path: '/admin/organizations' });
const panel = () => screen.getByRole('region', { name: 'Organization management' });

async function openManage(user: ReturnType<typeof renderOrgs>['user'], name = 'Org 1') {
  const cell = await screen.findByText(name, { selector: 'td' });
  await user.click(within(cell.closest('tr') as HTMLElement).getByRole('button', { name: 'Manage' }));
  await within(panel()).findByText('Interview Credits');
  return panel();
}

async function openDialog(user: ReturnType<typeof renderOrgs>['user']) {
  const p = await openManage(user);
  await user.click(within(p).getByRole('button', { name: 'Adjust credits for Org 1' }));
  const dialog = await screen.findByRole('dialog', { name: 'Adjust interview credits' });
  await within(dialog).findByTestId('current-balance');
  return dialog;
}

async function fillAndReview(user: ReturnType<typeof renderOrgs>['user'], amount: string, reason: string) {
  const dialog = screen.getByRole('dialog', { name: 'Adjust interview credits' });
  await user.clear(within(dialog).getByLabelText('Amount'));
  if (amount) await user.type(within(dialog).getByLabelText('Amount'), amount);
  await user.clear(within(dialog).getByLabelText('Reason'));
  if (reason) await user.type(within(dialog).getByLabelText('Reason'), reason);
  await user.click(within(dialog).getByRole('button', { name: 'Review adjustment' }));
}

beforeEach(() => {
  SESSIONS.SUPER_ADMIN();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Super Admin organization credit adjustment (QA-BL-297)', () => {
  it('[TC-QA5A-ADM-027] the Manage panel offers a financial "Adjust credits" action that opens a labelled dialog with the organization balance from the server', async () => {
    const { gets } = backend();
    const { user } = renderOrgs();
    const p = await openManage(user);
    const button = within(p).getByRole('button', { name: 'Adjust credits for Org 1' });
    expect(button).toHaveClass('btn', 'btn-financial');
    expect(button).toHaveTextContent('Adjust credits');
    expect(gets).toHaveLength(0);
    await user.click(button);
    const dialog = await screen.findByRole('dialog', { name: 'Adjust interview credits' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleDescription('Organization: Org 1 (org-1, institute)');
    expect(await within(dialog).findByTestId('current-balance')).toHaveTextContent('3 credits');
    expect(gets).toHaveLength(1);
    expect(gets[0].path).toBe('/admin/organizations/org-1/interview-credits');
    expect(gets[0].search.get('page')).toBe('1');
    expect(gets[0].search.get('limit')).toBe('10');
    expect(gets[0].auth).toMatch(/^Bearer /);
  });

  it('[TC-QA5A-ADM-028] the history is the audit view: each adjustment names the Super Admin who made it; other rows show a dash', async () => {
    backend();
    const { user } = renderOrgs();
    const dialog = await openDialog(user);
    const table = within(dialog).getByRole('region', { name: 'Credit history for Org 1' });
    const rows = within(table).getAllByRole('row');
    expect(within(rows[0]).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Date', 'Type', 'Amount', 'Balance after', 'Reason / description', 'By']);
    expect(within(rows[1]).getByText('Admin Adjustment')).toHaveClass('badge-warning');
    expect(within(rows[1]).getByText('QA Super Admin (superadmin@qa.example.com)')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Pilot allowance')).toBeInTheDocument();
    expect(within(rows[2]).getByText('—')).toBeInTheDocument();
  });

  it.each([
    ['1000001', 'Amount', 'Valid reason', 'Enter an amount between -1,000,000 and 1,000,000 credits.'],
    ['0', 'Amount', 'Valid reason', 'Amount must not be zero.'],
    ['2.5', 'Amount', 'Valid reason', 'Enter a whole number of credits. Use a minus sign to remove credits, for example -2.'],
    ['-4', 'Amount', 'Valid reason', 'The organization has 3 credits; a removal cannot take the balance below zero.'],
    ['5', 'Reason', 'abcd', 'Reason must be at least 5 characters.'],
    ['5', 'Reason', '', 'Enter a reason for this adjustment.'],
  ])('[TC-QA5A-ADM-029] amount "%s" with an invalid %s is refused on the client with the backend rule and nothing is sent', async (amount, field, reason, message) => {
    const { posts } = backend();
    const { user } = renderOrgs();
    const dialog = await openDialog(user);
    await fillAndReview(user, amount, reason);
    expect(within(dialog).getByText(message)).toHaveClass('field-error');
    expect(within(dialog).getByLabelText(field)).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).getByLabelText(field)).toHaveFocus();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(posts).toHaveLength(0);
  });

  it('[TC-QA5A-ADM-030] confirmation restates the organization and change; a double click plus Enter sends one POST with a trimmed reason and an idempotency key; success shows the server balance and reloads the history', async () => {
    const hold = deferred();
    const after = { ...LEDGER, balance: 50, total: 3, transactions: [{ ...LEDGER.transactions[0], amount: 7, balanceAfter: 50, description: 'Contract top-up' }, ...LEDGER.transactions] };
    const { gets, posts } = backend(['active'], {
      ledgers: [LEDGER, after],
      replies: [
        async () => {
          await hold.promise;
          return ok({ type: 'ADMIN_ADJUSTMENT', amount: 7, balanceAfter: 50, description: 'Contract top-up', createdAt: '2026-12-24T09:00:00.000Z' });
        },
      ],
    });
    const { user } = renderOrgs();
    await openDialog(user);
    await fillAndReview(user, '7', '  Contract top-up  ');
    const confirm = await screen.findByRole('alertdialog', { name: 'Confirm credit adjustment' });
    expect(confirm).toHaveTextContent('OrganizationOrg 1 (org-1, institute)');
    expect(confirm).toHaveTextContent('Add 7 credits (+7)');
    expect(confirm).toHaveTextContent('Balance after10 credits');
    expect(confirm).toHaveTextContent("recorded in the organization's credit ledger and the financial audit trail");
    expect(posts).toHaveLength(0);

    const button = within(confirm).getByRole('button', { name: 'Confirm adjustment' });
    await user.dblClick(button);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(within(confirm).getByRole('button', { name: 'Applying...' })).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    hold.resolve();

    const done = await screen.findByRole('dialog', { name: 'Credits adjusted' });
    expect(within(done).getByRole('status')).toHaveTextContent('+7 applied to Org 1. New balance: 50 credits.');
    expect(await within(done).findByText('3 total')).toBeInTheDocument();
    expect(posts).toHaveLength(1);
    expect(posts[0].path).toBe('/admin/organizations/org-1/interview-credits/adjust');
    expect(posts[0].body).toEqual({ amount: 7, reason: 'Contract top-up', idempotencyKey: expect.stringMatching(/^admin-ui-credit-.+/) });
    const key = (posts[0].body as AdjustBody).idempotencyKey;
    expect(key.length).toBeGreaterThanOrEqual(8);
    expect(key.length).toBeLessThanOrEqual(200);
    expect(gets).toHaveLength(2);
    await user.click(within(done).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(within(panel()).getByRole('button', { name: 'Adjust credits for Org 1' })).toHaveFocus();
  });

  it('[TC-QA5A-ADM-031] a failed attempt is retried with the same idempotency key; going back and reviewing again starts a new key', async () => {
    const { posts } = backend(['active'], {
      replies: [() => HttpResponse.error(), () => fail(409, 'This idempotency key was already used for a different organization credit adjustment', 'IDEMPOTENCY_KEY_CONFLICT'), (b) => ok({ type: 'ADMIN_ADJUSTMENT', amount: b.amount, balanceAfter: 5, createdAt: '2026-12-24T09:00:00.000Z' })],
    });
    const { user } = renderOrgs();
    await openDialog(user);
    await fillAndReview(user, '2', 'Support ticket QA-12');
    let confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Confirm adjustment' }));
    expect(await within(confirm).findByRole('alert')).toHaveTextContent('The request did not complete.');
    await user.click(within(confirm).getByRole('button', { name: 'Retry adjustment' }));
    expect(await within(confirm).findByText('This idempotency key was already used for a different organization credit adjustment')).toBeInTheDocument();
    expect((posts[1].body as AdjustBody).idempotencyKey).toBe((posts[0].body as AdjustBody).idempotencyKey);
    expect(screen.queryByRole('dialog', { name: 'Credits adjusted' })).not.toBeInTheDocument();

    await user.click(within(confirm).getByRole('button', { name: 'Back' }));
    await screen.findByRole('dialog', { name: 'Adjust interview credits' });
    await user.click(screen.getByRole('button', { name: 'Review adjustment' }));
    confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Confirm adjustment' }));
    expect(await screen.findByRole('dialog', { name: 'Credits adjusted' })).toBeInTheDocument();
    expect((posts[2].body as AdjustBody).idempotencyKey).not.toBe((posts[0].body as AdjustBody).idempotencyKey);
  });

  it.each([
    ['organization archived since the page loaded (409)', () => fail(409, 'Organization is archived'), 'Organization is archived'],
    ['insufficient organization credits (402)', () => fail(402, 'This organization does not have enough interview credits.', 'INSUFFICIENT_INTERVIEW_CREDITS'), 'This organization does not have enough interview credits.'],
    ['validation (400 errors[])', () => fail(400, 'Validation Error', undefined, { errors: [{ field: 'reason', message: 'reason must be 5-300 characters' }] }), 'reason must be 5-300 characters'],
    ['admin access revoked (403)', () => fail(403, 'Admin access required'), 'Admin access required'],
  ])('[TC-QA5A-ADM-032] a backend refusal (%s) is shown as the server message and no success is claimed', async (_label, reply, message) => {
    backend(['active'], { replies: [reply] });
    const { user } = renderOrgs();
    await openDialog(user);
    await fillAndReview(user, '-1', 'Correction');
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Confirm adjustment' }));
    expect(await within(confirm).findByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByRole('dialog', { name: 'Credits adjusted' })).not.toBeInTheDocument();
  });

  it('[TC-QA5A-ADM-033] an archived organization is read-only: no adjust action and no credit request; a suspended organization keeps the action (the backend accepts Super Admin adjustments for it, QA-BL-316)', async () => {
    const { gets, posts } = backend(['archived', 'suspended']);
    const { user } = renderOrgs();
    let p = await openManage(user, 'Org 1');
    expect(within(p).queryByRole('button', { name: /Adjust credits/ })).not.toBeInTheDocument();
    expect(within(p).getByText('This organization is archived and read-only: its interview credits cannot be adjusted.')).toBeInTheDocument();
    await user.click(within(p).getByRole('button', { name: 'Close organization panel' }));
    p = await openManage(user, 'Org 2');
    expect(within(p).getByRole('button', { name: 'Adjust credits for Org 2' })).toHaveClass('btn-financial');
    expect(gets).toHaveLength(0);
    expect(posts).toHaveLength(0);
  });

  it('[TC-QA5A-ADM-034] keyboard: focus moves into the dialog, Tab stays inside, Escape closes it and focus returns to the panel action', async () => {
    backend();
    const { user } = renderOrgs();
    const dialog = await openDialog(user);
    expect(dialog.contains(document.activeElement)).toBe(true);
    for (let i = 0; i < 10; i++) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(within(panel()).getByRole('button', { name: 'Adjust credits for Org 1' })).toHaveFocus();
  });
});

describe('QA-5B: suspended organization adjustment (QA-BL-316) and the shared key/insufficient rules (QA-BL-315/317)', () => {
  it('[TC-QA5B-CRD-040] a suspended organization keeps the action with a suspended-specific panel note; the dialog warns that it cannot use credits until reactivated, and the warning is part of the dialog description', async () => {
    backend(['suspended']);
    const { user } = renderOrgs();
    const p = await openManage(user);
    expect(within(p).getByText(/This organization is suspended: it cannot use interview credits until it is reactivated\./)).toBeInTheDocument();
    await user.click(within(p).getByRole('button', { name: 'Adjust credits for Org 1' }));
    const dialog = await screen.findByRole('dialog', { name: 'Adjust interview credits' });
    const warning = within(dialog).getByTestId('credit-suspended-warning');
    expect(warning).toHaveClass('alert', 'alert-warning');
    expect(warning).toHaveTextContent('This organization is suspended. It cannot use interview credits until it is reactivated.');
    expect(dialog.getAttribute('aria-describedby')).toContain('credit-suspended-warning');
  });

  it('[TC-QA5B-CRD-041] suspended: the reason is still mandatory, the confirmation restates the warning, and one POST is sent only after confirmation', async () => {
    const { posts } = backend(['suspended']);
    const { user } = renderOrgs();
    await openManage(user);
    await user.click(within(panel()).getByRole('button', { name: 'Adjust credits for Org 1' }));
    const dialog = await screen.findByRole('dialog', { name: 'Adjust interview credits' });
    await within(dialog).findByTestId('current-balance');
    await fillAndReview(user, '5', '');
    expect(within(dialog).getByText('Enter a reason for this adjustment.')).toBeInTheDocument();
    expect(posts).toHaveLength(0);
    await fillAndReview(user, '5', 'Correction while suspended');
    const confirm = await screen.findByRole('alertdialog', { name: 'Confirm credit adjustment' });
    expect(within(confirm).getByTestId('credit-suspended-warning')).toHaveTextContent('cannot use interview credits until it is reactivated');
    expect(posts).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: 'Confirm adjustment' }));
    expect(await screen.findByRole('dialog', { name: 'Credits adjusted' })).toBeInTheDocument();
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toMatchObject({ amount: 5, reason: 'Correction while suspended' });
  });

  it('[TC-QA5B-CRD-042] an active organization shows no suspended warning in the dialog or the confirmation', async () => {
    backend(['active']);
    const { user } = renderOrgs();
    const dialog = await openDialog(user);
    expect(within(dialog).queryByTestId('credit-suspended-warning')).not.toBeInTheDocument();
    await fillAndReview(user, '2', 'Regular top-up');
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).queryByTestId('credit-suspended-warning')).not.toBeInTheDocument();
  });

  it('[TC-QA5B-CRD-043] a 409 IDEMPOTENCY_KEY_CONFLICT is shown as the server message; going back to edit and confirming again uses a new key', async () => {
    const { posts } = backend(['active'], {
      replies: [
        () => fail(409, 'This idempotency key was already used for a different organization credit adjustment', 'IDEMPOTENCY_KEY_CONFLICT'),
        (b: AdjustBody) => ok({ type: 'ADMIN_ADJUSTMENT', amount: b.amount, balanceAfter: 3 + b.amount, description: b.reason, createdAt: '2026-12-24T09:00:00.000Z' }),
      ],
    });
    const { user } = renderOrgs();
    await openDialog(user);
    await fillAndReview(user, '2', 'Regular top-up');
    let confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Confirm adjustment' }));
    expect(await within(confirm).findByRole('alert')).toHaveTextContent('already used for a different organization credit adjustment');
    expect(screen.queryByRole('dialog', { name: 'Credits adjusted' })).not.toBeInTheDocument();
    await user.click(within(confirm).getByRole('button', { name: 'Back' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Adjust interview credits' })).getByRole('button', { name: 'Review adjustment' }));
    confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Confirm adjustment' }));
    expect(await screen.findByRole('dialog', { name: 'Credits adjusted' })).toBeInTheDocument();
    expect((posts[1].body as AdjustBody).idempotencyKey).not.toBe((posts[0].body as AdjustBody).idempotencyKey);
  });
});
