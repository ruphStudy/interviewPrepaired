/**
 * QA-5 (QA-BL-141): Super Admin interview-credit adjustment from the Users tab of AdminDashboard.
 * Runs against the MSW fake backend with response shapes copied from backend admin.controller
 * (adjustUserCreditsAdmin / getUserCreditsAdmin) and validation messages from admin.routes.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import AdminDashboard from '../../pages/AdminDashboard';
import { renderApp, renderWithProviders } from '../../test/render';
import { API, SESSIONS, fail, ok, server } from '../../test/fakeBackend';
import { deferred, getOk, recorder } from './helpers';
import { DASHBOARD, adminUser, pagedList } from './adminFixtures';

const renderAdmin = () => renderWithProviders(<AdminDashboard />, { path: '/admin' });

const LEDGER = {
  balance: 3,
  page: 1,
  limit: 10,
  total: 2,
  transactions: [
    {
      type: 'ADMIN_ADJUSTMENT',
      amount: -2,
      balanceAfter: 3,
      description: 'Correction for ticket QA-77',
      referenceType: 'admin',
      createdAt: '2026-12-10T10:00:00.000Z',
      actor: { id: 'a1', name: 'QA Super Admin', email: 'superadmin@qa.example.com' } as { id: string; name: string; email: string } | null,
    },
    { type: 'PLAN_GRANT', amount: 5, balanceAfter: 5, description: 'Pro plan credits', referenceType: 'subscription', createdAt: '2026-12-01T10:00:00.000Z', actor: null },
  ],
};

/** GET /admin/users/u1/credits: returns `ledgers[n]` for the n-th call (the last one repeats). */
function creditsEndpoint(...ledgers: Array<typeof LEDGER>) {
  const rec = recorder();
  server.use(
    http.get(`${API}/admin/users/:userId/credits`, async ({ request }) => {
      await rec.record(request);
      return ok(ledgers[Math.min(rec.calls.length - 1, ledgers.length - 1)]);
    })
  );
  return rec.calls;
}

type AdjustReply = (body: { amount: number; reason: string; idempotencyKey: string }) => Response | Promise<Response>;

function adjustEndpoint(...replies: AdjustReply[]) {
  const rec = recorder();
  server.use(
    http.post(`${API}/admin/users/:userId/credits/adjust`, async ({ request }) => {
      const c = await rec.record(request);
      const reply = replies[Math.min(rec.calls.length - 1, replies.length - 1)];
      return reply(c.body as { amount: number; reason: string; idempotencyKey: string });
    })
  );
  return rec.calls;
}

const applied = (amount: number, balanceAfter: number, description = 'Goodwill top-up') =>
  ok({ type: 'ADMIN_ADJUSTMENT', amount, balanceAfter, description, createdAt: '2026-12-24T09:00:00.000Z' });

async function openDialog(user: ReturnType<typeof renderAdmin>['user']) {
  await screen.findByText('Total Users');
  await user.click(screen.getByRole('tab', { name: 'Users' }));
  await user.click(await screen.findByRole('button', { name: 'Adjust credits for User 1' }));
  const dialog = await screen.findByRole('dialog', { name: 'Adjust interview credits' });
  await within(dialog).findByText('3 credits');
  return dialog;
}

async function fillAndReview(user: ReturnType<typeof renderAdmin>['user'], amount: string, reason: string) {
  const dialog = screen.getByRole('dialog', { name: 'Adjust interview credits' });
  const amountField = within(dialog).getByLabelText('Amount');
  const reasonField = within(dialog).getByLabelText('Reason');
  await user.clear(amountField);
  if (amount) await user.type(amountField, amount);
  await user.clear(reasonField);
  if (reason) await user.type(reasonField, reason);
  await user.click(within(dialog).getByRole('button', { name: 'Review adjustment' }));
}

beforeEach(() => {
  SESSIONS.SUPER_ADMIN();
  getOk('/admin/dashboard', DASHBOARD);
  pagedList('/admin/users', 'users', [adminUser(1), adminUser(2, { isActive: false })], 'pagination');
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Super Admin credit adjustment — dialog, balance and audit history', () => {
  it('[TC-QA5A-ADM-001] every user row has an "Adjust credits" financial action that opens a labelled dialog with the current balance from the server', async () => {
    const calls = creditsEndpoint(LEDGER);
    const { user } = renderAdmin();
    await screen.findByText('Total Users');
    await user.click(screen.getByRole('tab', { name: 'Users' }));
    const button = await screen.findByRole('button', { name: 'Adjust credits for User 1' });
    expect(button).toHaveClass('btn', 'btn-financial');
    expect(button).toHaveTextContent('Adjust credits');
    expect(screen.getByRole('button', { name: 'Adjust credits for User 2' })).toBeInTheDocument();
    await user.click(button);
    const dialog = await screen.findByRole('dialog', { name: 'Adjust interview credits' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveTextContent('User 1 (user1@qa.example.com)');
    expect(await within(dialog).findByTestId('current-balance')).toHaveTextContent('3 credits');
    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe('/admin/users/u1/credits');
    expect(calls[0].search.get('page')).toBe('1');
    expect(calls[0].search.get('limit')).toBe('10');
    expect(calls[0].auth).toMatch(/^Bearer /);
  });

  it('[TC-QA5A-ADM-002] the credit history (audit) lists date, type, signed amount, resulting balance and reason; admin adjustments are marked', async () => {
    creditsEndpoint(LEDGER);
    const { user } = renderAdmin();
    const dialog = await openDialog(user);
    const table = within(dialog).getByRole('region', { name: 'Credit history for User 1' });
    const rows = within(table).getAllByRole('row');
    expect(rows.map((r) => within(r).queryAllByRole('columnheader').map((h) => h.textContent))[0]).toEqual([
      'Date',
      'Type',
      'Amount',
      'Balance after',
      'Reason / description',
      'By',
    ]);
    const adjustment = rows[1];
    expect(within(adjustment).getByText('Admin Adjustment')).toHaveClass('badge-warning');
    expect(within(adjustment).getByText('-2')).toBeInTheDocument();
    expect(within(adjustment).getByText('Correction for ticket QA-77')).toBeInTheDocument();
    // QA-BL-295 (QA-5): the acting Super Admin is named; rows no administrator made show a dash.
    expect(within(adjustment).getByText('QA Super Admin (superadmin@qa.example.com)')).toBeInTheDocument();
    expect(within(rows[2]).getByText('—')).toBeInTheDocument();
    expect(adjustment).toHaveTextContent(new Date('2026-12-10T10:00:00.000Z').toLocaleString());
    expect(within(rows[2]).getByText('Plan Grant')).toHaveClass('badge-neutral');
    expect(within(rows[2]).getByText('+5')).toBeInTheDocument();
    expect(within(dialog).getByText('2 total')).toBeInTheDocument();
  });

  it('[TC-QA5A-ADM-003] the history pages through the server ledger (limit 10)', async () => {
    const many = {
      ...LEDGER,
      total: 12,
      transactions: Array.from({ length: 10 }, (_, i) => ({ ...LEDGER.transactions[1], description: `Row ${i + 1}` })),
    };
    const page2 = { ...many, page: 2, transactions: [{ ...LEDGER.transactions[0], description: 'Row 11' }] };
    const calls = creditsEndpoint(many, page2);
    const { user } = renderAdmin();
    const dialog = await openDialog(user);
    expect(within(dialog).getByText('Page 1 of 2')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /Next/ }));
    expect(await within(dialog).findByText('Row 11')).toBeInTheDocument();
    expect(calls[1].search.get('page')).toBe('2');
  });

  it('[TC-QA5A-ADM-004] a ledger load failure shows the server message with Retry and blocks review until the balance is known', async () => {
    let attempts = 0;
    server.use(
      http.get(`${API}/admin/users/:userId/credits`, () => {
        attempts += 1;
        return attempts === 1 ? fail(500, 'Credit service unavailable') : ok(LEDGER);
      })
    );
    const { user } = renderAdmin();
    await screen.findByText('Total Users');
    await user.click(screen.getByRole('tab', { name: 'Users' }));
    await user.click(await screen.findByRole('button', { name: 'Adjust credits for User 1' }));
    const dialog = await screen.findByRole('dialog', { name: 'Adjust interview credits' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Credit service unavailable');
    expect(within(dialog).getByRole('button', { name: 'Review adjustment' })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: 'Retry' }));
    expect(await within(dialog).findByTestId('current-balance')).toHaveTextContent('3 credits');
    expect(within(dialog).getByRole('button', { name: 'Review adjustment' })).toBeEnabled();
  });
});

describe('Super Admin credit adjustment — validation mirrors the backend route', () => {
  it.each([
    ['', 'Enter a whole number of credits. Use a minus sign to remove credits, for example -2.'],
    ['ten', 'Enter a whole number of credits. Use a minus sign to remove credits, for example -2.'],
    ['1.5', 'Enter a whole number of credits. Use a minus sign to remove credits, for example -2.'],
    ['0', 'Amount must not be zero.'],
    ['-4', 'The user has 3 credits; a removal cannot take the balance below zero.'],
    // QA-BL-296 (QA-5, approved): the organization bound +/-1,000,000 now applies to user adjustments too.
    ['99999999999999999999', 'Enter an amount between -1,000,000 and 1,000,000 credits.'],
    ['1000001', 'Enter an amount between -1,000,000 and 1,000,000 credits.'],
    ['-1000001', 'Enter an amount between -1,000,000 and 1,000,000 credits.'],
  ])('[TC-QA5A-ADM-005] amount "%s" is refused on the client with a field error and nothing is sent', async (amount, message) => {
    creditsEndpoint(LEDGER);
    const posts = adjustEndpoint(() => applied(1, 4));
    const { user } = renderAdmin();
    const dialog = await openDialog(user);
    await fillAndReview(user, amount, 'Valid reason');
    expect(within(dialog).getByText(message)).toHaveClass('field-error');
    const field = within(dialog).getByLabelText('Amount');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveFocus();
    expect(field.getAttribute('aria-describedby')).toContain('credit-amount-error');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(posts).toHaveLength(0);
  });

  it.each([
    ['', 'Enter a reason for this adjustment.'],
    ['    ', 'Enter a reason for this adjustment.'],
    // QA-BL-296 (QA-5, approved): reason minimum 5 characters after trimming, as on the organization route.
    ['abcd', 'Reason must be at least 5 characters.'],
    ['r'.repeat(301), 'Reason must be at most 300 characters.'],
  ])('[TC-QA5A-ADM-006] reason %#: a missing, blank, under-5 or over-300-character reason is refused and nothing is sent', async (reason, message) => {
    creditsEndpoint(LEDGER);
    const posts = adjustEndpoint(() => applied(1, 4));
    const { user } = renderAdmin();
    const dialog = await openDialog(user);
    const reasonField = within(dialog).getByLabelText('Reason');
    await user.type(within(dialog).getByLabelText('Amount'), '2');
    if (reason.length > 20) {
      // Paste instead of typing 301 keystrokes.
      reasonField.focus();
      await user.paste(reason);
    } else if (reason) {
      await user.type(reasonField, reason);
    }
    await user.click(within(dialog).getByRole('button', { name: 'Review adjustment' }));
    expect(within(dialog).getByText(message)).toHaveClass('field-error');
    expect(reasonField).toHaveAttribute('aria-invalid', 'true');
    expect(reasonField).toHaveFocus();
    expect(posts).toHaveLength(0);
  });

  it('[TC-QA5A-ADM-007] exactly 300 trimmed characters and a removal equal to the balance are accepted (backend boundaries)', async () => {
    creditsEndpoint(LEDGER);
    adjustEndpoint(() => applied(-3, 0));
    const { user } = renderAdmin();
    const dialog = await openDialog(user);
    await user.type(within(dialog).getByLabelText('Amount'), '-3');
    within(dialog).getByLabelText('Reason').focus();
    await user.paste(`  ${'r'.repeat(300)}  `);
    expect(within(dialog).getByText('300/300 characters. Required, at least 5.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Review adjustment' }));
    expect(await screen.findByRole('alertdialog', { name: 'Confirm credit adjustment' })).toBeInTheDocument();
  });
});

describe('Super Admin credit adjustment — confirmation and submission', () => {
  it('[TC-QA5A-ADM-008] review opens an alertdialog restating user, change, current and resulting balance and reason; nothing is sent until Confirm; Back keeps the values', async () => {
    creditsEndpoint(LEDGER);
    const posts = adjustEndpoint(() => applied(-2, 1));
    const { user } = renderAdmin();
    await openDialog(user);
    await fillAndReview(user, '-2', '  Duplicate grant, ticket QA-91  ');
    const confirm = await screen.findByRole('alertdialog', { name: 'Confirm credit adjustment' });
    expect(confirm).toHaveAttribute('aria-modal', 'true');
    expect(confirm).toHaveAccessibleDescription(/User 1 \(user1@qa\.example\.com\)/);
    expect(confirm).toHaveTextContent('Remove 2 credits (-2)');
    expect(confirm).toHaveTextContent('Current balance3 credits');
    expect(confirm).toHaveTextContent('Balance after1 credit');
    expect(confirm).toHaveTextContent('Duplicate grant, ticket QA-91');
    expect(within(confirm).getByRole('button', { name: 'Confirm adjustment' })).toHaveFocus();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(posts).toHaveLength(0);

    await user.click(within(confirm).getByRole('button', { name: 'Back' }));
    const form = await screen.findByRole('dialog', { name: 'Adjust interview credits' });
    expect(within(form).getByLabelText('Amount')).toHaveValue('-2');
    expect(within(form).getByLabelText('Reason')).toHaveValue('  Duplicate grant, ticket QA-91  ');
    expect(posts).toHaveLength(0);
  });

  it('[TC-QA5A-ADM-009] a double click and an extra Enter on Confirm send exactly one request (signed integer, trimmed reason, idempotency key); the dialog cannot be dismissed while it is in flight', async () => {
    creditsEndpoint(LEDGER);
    const hold = deferred();
    const posts = adjustEndpoint(async () => {
      await hold.promise;
      return applied(5, 8, 'Goodwill top-up');
    });
    const { user } = renderAdmin();
    await openDialog(user);
    await fillAndReview(user, '5', ' Goodwill top-up ');
    const confirm = await screen.findByRole('alertdialog', { name: 'Confirm credit adjustment' });
    const button = within(confirm).getByRole('button', { name: 'Confirm adjustment' });
    await user.dblClick(button);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(within(confirm).getByRole('button', { name: 'Applying...' })).toBeDisabled();
    expect(within(confirm).getByRole('button', { name: 'Back' })).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();

    hold.resolve();
    expect(await screen.findByRole('dialog', { name: 'Credits adjusted' })).toBeInTheDocument();
    expect(posts).toHaveLength(1);
    expect(posts[0].path).toBe('/admin/users/u1/credits/adjust');
    expect(posts[0].body).toEqual({ amount: 5, reason: 'Goodwill top-up', idempotencyKey: expect.stringMatching(/^admin-ui-credit-.+/) });
    expect(typeof (posts[0].body as { amount: unknown }).amount).toBe('number');
    expect((posts[0].body as { idempotencyKey: string }).idempotencyKey.length).toBeLessThanOrEqual(200);
  });

  it('[TC-QA5A-ADM-010] a failed attempt is retried with the same idempotency key; editing the adjustment starts a new key', async () => {
    creditsEndpoint(LEDGER);
    const posts = adjustEndpoint(
      () => HttpResponse.error(),
      () => fail(409, 'This credit operation is already in progress — please retry shortly'),
      () => applied(2, 5)
    );
    const { user } = renderAdmin();
    await openDialog(user);
    await fillAndReview(user, '2', 'Support ticket QA-12');
    let confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Confirm adjustment' }));
    expect(await within(confirm).findByRole('alert')).toHaveTextContent(
      'The request did not complete. Check your connection and confirm again: a retry is applied at most once.'
    );
    await user.click(within(confirm).getByRole('button', { name: 'Retry adjustment' }));
    expect(await within(confirm).findByText('This credit operation is already in progress — please retry shortly')).toBeInTheDocument();
    const key = (posts[0].body as { idempotencyKey: string }).idempotencyKey;
    expect((posts[1].body as { idempotencyKey: string }).idempotencyKey).toBe(key);

    // Back to edit, change nothing material, review again: a new confirmed attempt gets a new key.
    await user.click(within(confirm).getByRole('button', { name: 'Back' }));
    await screen.findByRole('dialog', { name: 'Adjust interview credits' });
    await user.click(screen.getByRole('button', { name: 'Review adjustment' }));
    confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Confirm adjustment' }));
    expect(await screen.findByRole('dialog', { name: 'Credits adjusted' })).toBeInTheDocument();
    expect(posts).toHaveLength(3);
    expect((posts[2].body as { idempotencyKey: string }).idempotencyKey).not.toBe(key);
  });

  it('[TC-QA5A-ADM-011] success shows the amount and resulting balance returned by the server (not the client projection) and reloads the history', async () => {
    const after = {
      ...LEDGER,
      balance: 42,
      total: 3,
      transactions: [
        { type: 'ADMIN_ADJUSTMENT', amount: 4, balanceAfter: 42, description: 'Goodwill top-up', referenceType: 'admin', createdAt: '2026-12-24T09:00:00.000Z', actor: null },
        ...LEDGER.transactions,
      ],
    };
    const calls = creditsEndpoint(LEDGER, after);
    adjustEndpoint(() => applied(4, 42));
    const { user } = renderAdmin();
    await openDialog(user);
    await fillAndReview(user, '4', 'Goodwill top-up');
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('Balance after7 credits');
    await user.click(screen.getByRole('button', { name: 'Confirm adjustment' }));
    const done = await screen.findByRole('dialog', { name: 'Credits adjusted' });
    expect(within(done).getByRole('status')).toHaveTextContent('+4 applied to User 1. New balance: 42 credits.');
    expect(within(done).getByRole('button', { name: 'Done' })).toHaveFocus();
    expect(await within(done).findByText('3 total')).toBeInTheDocument();
    expect(calls).toHaveLength(2);
    expect(calls[1].search.get('page')).toBe('1');
    await user.click(within(done).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Adjust credits for User 1' })).toHaveFocus();
  });

  it.each([
    ['insufficient balance (402, QA-BL-317)', () => fail(402, 'Insufficient interview credit balance', 'INSUFFICIENT_INTERVIEW_CREDITS'), 'Insufficient interview credit balance'],
    [
      'validation (400 errors[])',
      () => fail(400, 'Validation Error', undefined, { errors: [{ field: 'reason', message: 'reason must be at most 300 characters' }] }),
      'reason must be at most 300 characters',
    ],
    ['user not found (404)', () => fail(404, 'User not found'), 'User not found'],
    ['key reused (409)', () => fail(409, 'This idempotency key was already used for a different credit operation'), 'This idempotency key was already used for a different credit operation'],
    ['admin access revoked (403)', () => fail(403, 'Admin access required'), 'Admin access required'],
  ])('[TC-QA5A-ADM-012] a backend refusal (%s) is shown in the confirmation and no success is claimed', async (_label, reply, message) => {
    creditsEndpoint(LEDGER);
    adjustEndpoint(reply);
    const { user } = renderAdmin();
    await openDialog(user);
    await fillAndReview(user, '-1', 'Correction');
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Confirm adjustment' }));
    expect(await within(confirm).findByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByRole('dialog', { name: 'Credits adjusted' })).not.toBeInTheDocument();
    expect(within(confirm).getByRole('button', { name: 'Retry adjustment' })).toBeEnabled();
  });
});

describe('Super Admin credit adjustment — keyboard and access', () => {
  it('[TC-QA5A-ADM-013] focus moves into the dialog, Tab stays inside, Escape closes it and focus returns to the row action', async () => {
    creditsEndpoint(LEDGER);
    const { user } = renderAdmin();
    const dialog = await openDialog(user);
    expect(dialog.contains(document.activeElement)).toBe(true);
    for (let i = 0; i < 12; i++) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Adjust credits for User 1' })).toHaveFocus();
  });

  it('[TC-QA5A-ADM-014] non-admin roles opening /admin never see the action and never call the credit endpoints', async () => {
    for (const role of ['INDIVIDUAL_USER', 'COMPANY_OWNER', 'COMPANY_ADMIN', 'INSTITUTE_OWNER', 'RECRUITER', 'STUDENT'] as const) {
      SESSIONS[role]();
      const creditCalls = recorder();
      server.use(
        http.all(`${API}/admin/users/:userId/credits*`, async ({ request }) => {
          await creditCalls.record(request);
          return fail(403, 'Admin access required');
        })
      );
      const { unmount } = renderApp('/admin');
      await waitFor(() => expect(window.location.pathname).toBe('/setup'));
      expect(screen.queryByRole('button', { name: /Adjust credits/ })).not.toBeInTheDocument();
      expect(creditCalls.calls).toHaveLength(0);
      unmount();
    }
  });
});
