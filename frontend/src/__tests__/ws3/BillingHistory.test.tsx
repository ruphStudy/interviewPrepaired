/**
 * CreditHistoryPage, BillingHistoryPage and ReceiptPage — pagination,
 * empty/error/retry states, status labels, receipt fields, 404/403, and the
 * route guard for a guest.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import CreditHistoryPage from '../../pages/CreditHistoryPage';
import BillingHistoryPage from '../../pages/BillingHistoryPage';
import ReceiptPage from '../../pages/ReceiptPage';
import { renderApp, renderWithProviders, currentLocation } from '../../test/render';
import { API, SESSIONS, fail, ok, server } from '../../test/fakeBackend';
import type { CreditTransaction } from '../../api/subscriptionApi';
import type { PaymentOrder } from '../../api/billingApi';
import { order, receipt, recorder, tx } from './helpers';

beforeEach(() => {
  SESSIONS.INDIVIDUAL_USER();
});

const rowsOf = () => screen.getAllByRole('row').slice(1);

describe('CreditHistoryPage', () => {
  const history = (all: CreditTransaction[]) => {
    const { calls, record } = recorder();
    server.use(
      http.get(`${API}/subscription/credits/history`, async ({ request }) => {
        const c = await record(request);
        const page = Number(c.search.get('page'));
        const limit = Number(c.search.get('limit'));
        return ok({ transactions: all.slice((page - 1) * limit, page * limit), page, limit, total: all.length });
      })
    );
    return calls;
  };
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) => tx({ type: 'CONSUME', amount: -1, balanceAfter: n - i - 1, description: `Interview ${i + 1}` }));

  it('[TC-FE-BILL-038] renders date, description, humanised type, signed amount and balance-after for each transaction', async () => {
    history([
      tx({ type: 'PACK_GRANT', amount: 5, balanceAfter: 12, description: 'Starter Pack', createdAt: '2026-12-05T12:00:00.000Z' }),
      tx({ type: 'ADMIN_ADJUSTMENT', amount: -2, balanceAfter: 10, description: undefined, createdAt: '2026-12-06T12:00:00.000Z' }),
    ]);
    renderWithProviders(<CreditHistoryPage />, { path: '/account/credits' });
    await screen.findByText('Starter Pack');
    const [grant, adjust] = rowsOf();
    expect(within(grant).getByText('Dec 5, 2026')).toBeInTheDocument();
    expect(within(grant).getByText('Pack Grant')).toHaveClass('badge');
    expect(within(grant).getByText('+5')).toBeInTheDocument();
    expect(within(grant).getByText('12')).toBeInTheDocument();
    expect(within(adjust).getByText('Admin Adjustment')).toBeInTheDocument();
    expect(within(adjust).getByText('—')).toBeInTheDocument();
    expect(within(adjust).getByText('-2')).toBeInTheDocument();
    expect(screen.getByText(/Page 1 of 1/)).toHaveTextContent('Page 1 of 1 · 2 total');
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
  });

  it('[TC-FE-BILL-039] paginates 20 per page: Next loads page 2, Next is disabled on the last page, Previous returns', async () => {
    const calls = history(many(45));
    const { user } = renderWithProviders(<CreditHistoryPage />, { path: '/account/credits' });
    await screen.findByText('Interview 1');
    expect(rowsOf()).toHaveLength(20);
    expect(calls[0].search.get('limit')).toBe('20');
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    expect(await screen.findByText('Interview 21')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    expect(await screen.findByText('Interview 41')).toBeInTheDocument();
    expect(rowsOf()).toHaveLength(5);
    expect(screen.getByText(/Page 3 of 3/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Previous page' }));
    expect(await screen.findByText('Interview 21')).toBeInTheDocument();
    expect(calls.map((c) => c.search.get('page'))).toEqual(['1', '2', '3', '2']);
  });

  it('[TC-FE-BILL-040] exactly 20 transactions is a single page (boundary)', async () => {
    history(many(20));
    renderWithProviders(<CreditHistoryPage />, { path: '/account/credits' });
    await screen.findByText('Interview 20');
    expect(screen.getByText(/Page 1 of 1/)).toHaveTextContent('20 total');
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
  });

  it('[TC-FE-BILL-041] shows the empty state and no pager when there are no transactions', async () => {
    history([]);
    renderWithProviders(<CreditHistoryPage />, { path: '/account/credits' });
    expect(await screen.findByText('No credit transactions yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next page' })).not.toBeInTheDocument();
  });

  it('[TC-FE-BILL-042] an error shows the message, retry re-requests the same page, and Back to Account navigates', async () => {
    let failing = true;
    server.use(
      http.get(`${API}/subscription/credits/history`, () =>
        failing ? fail(503, 'Ledger temporarily unavailable') : ok({ transactions: [tx()], page: 1, limit: 20, total: 1 })
      )
    );
    const { user } = renderWithProviders(<CreditHistoryPage />, { path: '/account/credits' });
    expect(await screen.findByText('Ledger temporarily unavailable')).toBeInTheDocument();
    failing = false;
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByText('Pro plan credits')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back to Account' }));
    expect(currentLocation()).toBe('/account');
  });
});

describe('BillingHistoryPage', () => {
  const orders = (list: PaymentOrder[], total = list.length) => {
    const { calls, record } = recorder();
    server.use(
      http.get(`${API}/billing/orders`, async ({ request }) => {
        const c = await record(request);
        const page = Number(c.search.get('page'));
        return ok({ orders: list.slice((page - 1) * 20, page * 20), page, limit: 20, total });
      })
    );
    return calls;
  };

  it('[TC-FE-BILL-043] lists purchases with plan/pack label, rupee amount, status label and payment reference', async () => {
    orders([
      order({ id: 'o1', amountPaise: 149900, planCode: 'PREMIUM', planName: 'Premium' }),
      order({ id: 'o2', purchaseType: 'credit_pack', planCode: undefined, creditPackCode: 'PACK_5', amountPaise: 19950, status: 'payment_pending', providerPaymentId: undefined, receiptReference: 'rcpt_o2' }),
    ]);
    renderWithProviders(<BillingHistoryPage />, { path: '/billing/history' });
    // QA-BL-238 (approved): the backend's plan name is shown, never the code.
    await screen.findByText('Plan: Premium');
    const [first, second] = rowsOf();
    expect(within(first).getByText('₹1,499')).toBeInTheDocument();
    expect(within(first).getByText('Paid')).toHaveClass('badge-success');
    expect(within(first).getByText('pay_QA1')).toBeInTheDocument();
    // QA-BL-238: no name from the backend -> a readable label, not the raw code.
    expect(within(second).getByText('Credits: Pack 5')).toBeInTheDocument();
    expect(within(second).getByText('₹199.5')).toBeInTheDocument();
    expect(within(second).getByText('Pending')).toHaveClass('badge-warning');
    // Without a provider payment id the internal receipt reference is shown.
    expect(within(second).getByText('rcpt_o2')).toBeInTheDocument();
  });

  it('[TC-FE-BILL-044] receipts are offered only for paid/refunded/partially refunded orders, never for failed or pending ones', async () => {
    orders([
      order({ id: 'paid', status: 'paid' }),
      order({ id: 'refunded', status: 'refunded' }),
      order({ id: 'partial', status: 'partially_refunded' }),
      order({ id: 'failed', status: 'failed' }),
      order({ id: 'cancelled', status: 'cancelled' }),
      order({ id: 'expired', status: 'expired' }),
      order({ id: 'created', status: 'created' }),
    ]);
    renderWithProviders(<BillingHistoryPage />, { path: '/billing/history' });
    await screen.findByText('Refunded');
    const rows = rowsOf();
    const labels = rows.map((r) => within(r).getAllByText(/./, { selector: '.badge' })[0].textContent);
    expect(labels).toEqual(['Paid', 'Refunded', 'Partially Refunded', 'Failed', 'Cancelled', 'Expired', 'Pending']);
    const hasView = rows.map((r) => within(r).queryByRole('button', { name: 'View' }) !== null);
    expect(hasView).toEqual([true, true, true, false, false, false, false]);
  });

  it('[TC-FE-BILL-045] "View" opens the receipt route for that order', async () => {
    orders([order({ id: 'ord-42' })]);
    const { user } = renderWithProviders(<BillingHistoryPage />, { path: '/billing/history' });
    await user.click(await screen.findByRole('button', { name: 'View' }));
    expect(currentLocation()).toBe('/billing/orders/ord-42/receipt');
  });

  it('[TC-FE-BILL-046] empty history offers a "View plans" link to pricing', async () => {
    orders([]);
    const { user } = renderWithProviders(<BillingHistoryPage />, { path: '/billing/history' });
    expect(await screen.findByText(/No purchases yet\./)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'View plans' }));
    expect(currentLocation()).toBe('/pricing');
  });

  it('[TC-FE-BILL-047] paginates with page/limit params and disables Next on the last page', async () => {
    const list = Array.from({ length: 25 }, (_, i) => order({ id: `o${i}`, planCode: `PLAN${i}` }));
    const calls = orders(list);
    const { user } = renderWithProviders(<BillingHistoryPage />, { path: '/billing/history' });
    await screen.findByText('Plan: Plan0');
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    expect(await screen.findByText('Plan: Plan20')).toBeInTheDocument();
    expect(rowsOf()).toHaveLength(5);
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
    expect(calls.map((c) => [c.search.get('page'), c.search.get('limit')])).toEqual([
      ['1', '20'],
      ['2', '20'],
    ]);
  });

  it('[TC-FE-BILL-048] a load error shows the message and Try Again reloads', async () => {
    let failing = true;
    server.use(
      http.get(`${API}/billing/orders`, () => (failing ? fail(500, 'Billing service down') : ok({ orders: [order()], page: 1, limit: 20, total: 1 })))
    );
    const { user } = renderWithProviders(<BillingHistoryPage />, { path: '/billing/history' });
    expect(await screen.findByRole('heading', { name: "Couldn't load billing history" })).toBeInTheDocument();
    expect(screen.getByText('Billing service down')).toBeInTheDocument();
    failing = false;
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByText('Plan: Pro')).toBeInTheDocument();
  });
});

describe('ReceiptPage', () => {
  const renderReceipt = (id = 'ord-1') =>
    renderWithProviders(<ReceiptPage />, { path: `/billing/orders/${id}/receipt`, route: '/billing/orders/:id/receipt' });

  it('[TC-FE-BILL-049] renders merchant, label, receipt number, date, customer, reference, purchase, amount and status from the API', async () => {
    const { calls, record } = recorder();
    server.use(
      http.get(`${API}/billing/orders/:id/receipt`, async ({ request }) => {
        await record(request);
        return ok(receipt({ paymentStatus: 'partially_refunded', amountPaise: 149950 }));
      })
    );
    renderReceipt('ord-77');
    expect(await screen.findByRole('heading', { name: 'EnterSkill' })).toBeInTheDocument();
    expect(calls[0].path).toBe('/billing/orders/ord-77/receipt');
    expect(screen.getByText('Payment Receipt')).toBeInTheDocument();
    expect(screen.getByText('Receipt Number').nextElementSibling).toHaveTextContent('RCPT-2026-0001');
    expect(screen.getByText('Payment Date').nextElementSibling).toHaveTextContent('December 2, 2026');
    expect(screen.getByText('Billed To').nextElementSibling).toHaveTextContent('Indu Individual');
    expect(screen.getByText('individual@qa.example.com')).toBeInTheDocument();
    expect(screen.getByText('Payment Reference').nextElementSibling).toHaveTextContent('pay_QA1');
    expect(screen.getByText('Subscription plan: Pro')).toBeInTheDocument();
    expect(screen.getByText('INR 1,499.5')).toBeInTheDocument();
    expect(screen.getByText('partially refunded')).toBeInTheDocument();
    expect(screen.getByText(/not a GST tax invoice/)).toBeInTheDocument();
  });

  it('[TC-FE-BILL-050] a credit-pack receipt with missing optional fields shows dashes and hides the GST note when GST is configured', async () => {
    server.use(
      http.get(`${API}/billing/orders/:id/receipt`, () =>
        ok(
          receipt({
            gstConfigured: true,
            paymentDate: undefined,
            paymentReference: undefined,
            customer: { email: 'individual@qa.example.com' },
            purchase: { type: 'credit_pack', creditPackCode: 'PACK_5' },
          })
        )
      )
    );
    renderReceipt();
    expect(await screen.findByText('Credit pack: Pack 5')).toBeInTheDocument();
    expect(screen.getByText('Payment Date').nextElementSibling).toHaveTextContent('—');
    expect(screen.getByText('Billed To').nextElementSibling).toHaveTextContent('—');
    expect(screen.getByText('Payment Reference').nextElementSibling).toHaveTextContent('—');
    expect(screen.queryByText(/not a GST tax invoice/)).not.toBeInTheDocument();
  });

  it('[TC-FE-BILL-051] "Print / Save PDF" calls window.print; Back returns to billing history', async () => {
    server.use(http.get(`${API}/billing/orders/:id/receipt`, () => ok(receipt())));
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const { user } = renderReceipt();
    await user.click(await screen.findByRole('button', { name: 'Print / Save PDF' }));
    expect(print).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Back to Billing History' }));
    expect(currentLocation()).toBe('/billing/history');
  });

  it('[TC-FE-BILL-052] a 404 shows "Couldn\'t load receipt" with the server message and no receipt fields', async () => {
    server.use(http.get(`${API}/billing/orders/:id/receipt`, () => fail(404, 'Payment order not found')));
    renderReceipt('missing');
    expect(await screen.findByRole('heading', { name: "Couldn't load receipt" })).toBeInTheDocument();
    expect(screen.getByText('Payment order not found')).toBeInTheDocument();
    expect(screen.queryByText('Receipt Number')).not.toBeInTheDocument();
  });

  it('[TC-FE-BILL-053] a 403 (another user\'s order) shows the refusal, and Try Again re-requests', async () => {
    let count = 0;
    server.use(
      http.get(`${API}/billing/orders/:id/receipt`, () => {
        count += 1;
        return fail(403, 'You do not have access to this order');
      })
    );
    const { user } = renderReceipt('someone-else');
    expect(await screen.findByText('You do not have access to this order')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    await waitFor(() => expect(count).toBe(2));
    expect(screen.queryByText('Receipt Number')).not.toBeInTheDocument();
  });
});

describe('Billing routes — guard', () => {
  it('[TC-FE-BILL-054] a guest opening /pricing, /account, /billing/history or a receipt is sent to /login', async () => {
    for (const path of ['/pricing', '/account', '/account/credits', '/billing/history', '/billing/orders/ord-1/receipt']) {
      SESSIONS.GUEST();
      const { unmount } = renderApp(path);
      await waitFor(() => expect(window.location.pathname).toBe('/login'));
      unmount();
    }
  });
});
