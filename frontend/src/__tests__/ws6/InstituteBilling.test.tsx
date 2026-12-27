import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import InstituteBillingPage from '../../pages/institute/InstituteBillingPage';
import { renderWithProviders } from '../../test/render';
import { API, COMPANY, SESSIONS, USERS, fail, ok, server } from '../../test/fakeBackend';
import type { InstituteCreditPlan, InterviewCreditLedgerRow } from '../../api/instituteApi';
import type { OrgPaymentOrder } from '../../api/organizationBillingApi';
import { openRazorpayCheckout } from '../../utils/razorpayCheckout';
import { ARCHIVED_INSTITUTE, INST, TS, instPath, instituteSession, page, recorder, settle, trackNetwork, type InstituteRole } from './helpers';

vi.mock('../../utils/razorpayCheckout', () => ({ openRazorpayCheckout: vi.fn() }));

trackNetwork();

const ROUTE = '/organizations/:organizationId/institute/billing';
const PLANS: InstituteCreditPlan[] = [
  { code: 'ENTERPRISE', name: 'Enterprise', description: 'Custom volume', priceINR: null, customPrice: true, interviewCredits: null, sortOrder: 4, features: ['Dedicated support'] },
  { code: 'GROWTH', name: 'Growth', description: 'Growing institutes', priceINR: 14999, customPrice: false, interviewCredits: 200, sortOrder: 2, features: ['Batch analytics'] },
  { code: 'STARTER', name: 'Starter', description: 'Pilot programmes', priceINR: 4999, customPrice: false, interviewCredits: 50, sortOrder: 1, features: ['Readiness reports', 'Email support'] },
  { code: 'PRO', name: 'Pro', description: 'Large cohorts', priceINR: 39999, customPrice: false, interviewCredits: 600, sortOrder: 3, features: [] },
];
const LEDGER: InterviewCreditLedgerRow[] = [
  { id: 'l-1', type: 'GRANT', amount: 50, balanceAfter: 50, description: 'Starter plan purchase', referenceType: 'PAYMENT_ORDER', referenceId: 'po-1', createdAt: TS },
  { id: 'l-2', type: 'CONSUME', amount: -1, balanceAfter: 49, description: 'Interview started', referenceType: 'INTERVIEW_ASSIGNMENT', referenceId: 'as-1', createdAt: TS },
  { id: 'l-3', type: 'ADMIN_ADJUSTMENT', amount: -9, balanceAfter: 40, createdAt: TS },
];
const ORDER: OrgPaymentOrder = {
  id: 'po-1',
  organizationId: INST,
  purchaseType: 'organization_credit_pack',
  planCode: 'STARTER',
  amountPaise: 499900,
  currency: 'INR',
  status: 'paid',
  receiptReference: 'rcpt_1',
  createdAt: TS,
};

const checkout = vi.mocked(openRazorpayCheckout);

beforeEach(() => {
  checkout.mockReset();
});

function setup(opts: { role?: InstituteRole; balance?: number; platformAdmin?: boolean; archived?: boolean; ledgerTotal?: number; ordersTotal?: number } = {}) {
  instituteSession(opts.role ?? 'owner', {
    ...(opts.archived ? { organization: ARCHIVED_INSTITUTE } : {}),
    ...(opts.platformAdmin ? { user: USERS.superAdmin } : {}),
  });
  const rec = recorder();
  let balance = opts.balance ?? 40;
  server.use(
    http.get(`${API}/organizations/:id/interview-credits`, async ({ request }) => {
      await rec.record(request);
      return ok({ balance, plans: PLANS });
    }),
    http.get(`${API}/organizations/:id/interview-credits/ledger`, async ({ request }) => {
      await rec.record(request);
      const total = opts.ledgerTotal ?? LEDGER.length;
      return ok({ transactions: LEDGER, pagination: { page: 1, limit: 20, total, pages: Math.ceil(total / 20) } });
    }),
    http.get(`${API}/organizations/:id/billing/orders`, async ({ request }) => {
      await rec.record(request);
      return ok({ orders: [ORDER], page: 1, limit: 10, total: opts.ordersTotal ?? 1 });
    }),
    http.post(`${API}/organizations/:id/interview-credits/grant`, async ({ request }) => {
      const c = await rec.record(request);
      const b = c.body as { planCode?: string; amount?: number };
      balance += b.amount ?? 50;
      return ok({ transaction: { ...LEDGER[0], id: 'l-new', type: 'GRANT', amount: b.amount ?? 50, balanceAfter: balance } }, 201);
    }),
    http.post(`${API}/organizations/:id/billing/checkout/credits`, async ({ request }) => {
      await rec.record(request);
      return ok({
        paymentOrderId: 'po-2',
        providerOrderId: 'order_QA123',
        amountPaise: 1499900,
        currency: 'INR',
        purchaseType: 'organization_credit_pack',
        organizationId: INST,
        planCode: 'GROWTH',
        keyId: 'rzp_test_qa',
      });
    }),
    http.post(`${API}/billing/payments/verify`, async ({ request }) => {
      await rec.record(request);
      balance += 200;
      return ok({ credits: { balance } });
    })
  );
  const view = renderWithProviders(<InstituteBillingPage />, { path: instPath('/institute/billing'), route: ROUTE });
  return { ...view, rec };
}

const planCard = (name: string) => within(page().getByRole('heading', { name, level: 3 }).closest('.surface-muted') as HTMLElement);

describe('InstituteBillingPage (M07/M14)', () => {
  it('[TC-FE-INST-150] shows the balance, plans in catalog order with INR prices and credits, and Enterprise as contact-sales', async () => {
    setup();
    await settle();
    expect(page().getByText('Interview Credit Balance').nextElementSibling).toHaveTextContent('40');
    const names = page()
      .getAllByRole('heading', { level: 3 })
      .map((h) => h.textContent)
      .filter((t) => ['Starter', 'Growth', 'Pro', 'Enterprise'].includes(t ?? ''));
    expect(names).toEqual(['Starter', 'Growth', 'Pro', 'Enterprise']);
    expect(planCard('Starter').getByText('₹4,999')).toBeInTheDocument();
    expect(planCard('Starter').getByText('50 interview credits')).toBeInTheDocument();
    expect(planCard('Starter').getByText('Readiness reports')).toBeInTheDocument();
    expect(planCard('Growth').getByText('₹14,999')).toBeInTheDocument();
    expect(planCard('Enterprise').getByText('Custom pricing — contact sales')).toBeInTheDocument();
    expect(planCard('Enterprise').getByRole('link', { name: 'Contact Sales' })).toHaveAttribute('href', 'mailto:sales@enterskill.com');
    expect(planCard('Enterprise').queryByRole('button', { name: 'Buy Credits' })).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-151] the credit history shows signed amounts, readable types, references and balance after; purchases show plan, rupees and status', async () => {
    setup();
    await settle();
    const consume = page().getByText('Interview started').closest('tr') as HTMLElement;
    expect(consume).toHaveTextContent('(INTERVIEW_ASSIGNMENT: as-1)');
    expect(consume).toHaveTextContent('CONSUME');
    expect(consume).toHaveTextContent('-1');
    expect(consume).toHaveTextContent('49');
    expect(page().getByText('Starter plan purchase').closest('tr')).toHaveTextContent('+50');
    expect(page().getByText('ADMIN ADJUSTMENT')).toBeInTheDocument();
    // QA-5 (QA-BL-284): the purchase row names the plan ("Starter"), never the internal code.
    const purchases = within(screen.getByRole('region', { name: 'Online purchases' }));
    const order = purchases.getByText('Starter').closest('tr') as HTMLElement;
    expect(purchases.queryByText('STARTER')).not.toBeInTheDocument();
    expect(order).toHaveTextContent('₹4,999');
    expect(order).toHaveTextContent('paid');
  });

  it('[TC-FE-INST-152] zero balance: an owner gets a warning with Buy Credits and View Plans links to the plans (UI-5 regression)', async () => {
    setup({ balance: 0 });
    await settle();
    const warning = page().getByRole('status');
    expect(warning).toHaveClass('alert-warning');
    expect(warning).toHaveTextContent('Your organization has no interview credits remaining.');
    expect(warning).not.toHaveTextContent('Ask an organization admin');
    expect(within(warning).getByRole('link', { name: 'Buy Credits' })).toHaveAttribute('href', '#buy-credits');
    expect(within(warning).getByRole('link', { name: 'View Plans' })).toHaveAttribute('href', '#buy-credits');
    expect(document.getElementById('buy-credits')).toHaveTextContent('Buy Credits');
  });

  it.each([
    ['TC-FE-INST-153', 'trainer'],
    ['TC-FE-INST-154', 'member'],
  ] as const)('[%s] zero balance: an institute %s (cannot purchase) is told to ask an admin and gets no buy links or buttons (UI-5 regression)', async (_id, role) => {
    setup({ role, balance: 0 });
    await settle();
    const warning = page().getByRole('status');
    expect(warning).toHaveTextContent('Your organization has no interview credits remaining. Ask an organization admin to add credits.');
    expect(within(warning).queryByRole('link')).not.toBeInTheDocument();
    expect(page().queryByRole('button', { name: 'Buy Credits' })).not.toBeInTheDocument();
    expect(planCard('Starter').getByText('Contact an organization admin to purchase.')).toBeInTheDocument();
  });

  it('[TC-FE-INST-155] a positive balance shows no zero-credit warning', async () => {
    setup({ balance: 1 });
    await settle();
    expect(page().queryByRole('status')).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-156] the administrative grant is hidden from an institute owner who is not platform staff', async () => {
    setup();
    await settle();
    expect(page().queryByRole('heading', { name: 'Administrative Credit Grant' })).not.toBeInTheDocument();
    expect(page().queryByRole('button', { name: 'Grant Credits' })).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-157] platform staff grant a plan with a fresh idempotency key; balance and history reload', async () => {
    const { user, rec } = setup({ platformAdmin: true });
    await settle();
    const grantCard = within(page().getByRole('heading', { name: 'Administrative Credit Grant' }).closest('.card') as HTMLElement);
    const options = Array.from((grantCard.getByRole('combobox') as HTMLSelectElement).options).map((o) => o.text);
    expect(options).toEqual(['Starter — 50 credits', 'Growth — 200 credits', 'Pro — 600 credits']);
    await user.selectOptions(grantCard.getByRole('combobox'), 'GROWTH');
    await user.type(grantCard.getByLabelText('Reason'), 'Pilot cohort top-up'); // QA-BL-435 (QA-6C): reason required
    await user.click(grantCard.getByRole('button', { name: 'Grant Credits' }));
    expect(await grantCard.findByText('Credits granted successfully.')).toBeInTheDocument();
    const body = rec.find('POST', `/organizations/${INST}/interview-credits/grant`)[0].body as { planCode: string; idempotencyKey: string; reason: string };
    expect(body.planCode).toBe('GROWTH');
    expect(body.reason).toBe('Pilot cohort top-up');
    expect(body.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(page().getByText('Interview Credit Balance').nextElementSibling).toHaveTextContent('90');
  });

  it('[TC-FE-INST-158] a manual grant must be a positive whole number; each submit uses a different idempotency key', async () => {
    const { user, rec } = setup({ platformAdmin: true });
    await settle();
    const grantCard = within(page().getByRole('heading', { name: 'Administrative Credit Grant' }).closest('.card') as HTMLElement);
    await user.click(grantCard.getByRole('radio', { name: 'Manual amount' }));
    const amount = grantCard.getByPlaceholderText('e.g. 50');
    for (const bad of ['0', '-5']) {
      await user.clear(amount);
      await user.type(amount, bad);
      await user.click(grantCard.getByRole('button', { name: 'Grant Credits' }));
    }
    expect(rec.find('POST', `/organizations/${INST}/interview-credits/grant`)).toHaveLength(0);
    await user.clear(amount);
    await user.click(grantCard.getByRole('button', { name: 'Grant Credits' }));
    expect(grantCard.getByRole('alert')).toHaveTextContent('Enter a positive whole number of credits');
    await user.type(amount, '25');
    await user.type(grantCard.getByLabelText('Reason'), 'First manual grant'); // QA-BL-435 (QA-6C): reason required
    await user.click(grantCard.getByRole('button', { name: 'Grant Credits' }));
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/interview-credits/grant`)).toHaveLength(1));
    expect(await grantCard.findByText('Credits granted successfully.')).toBeInTheDocument();
    expect(amount).toHaveValue(null);
    expect(grantCard.getByLabelText('Reason')).toHaveValue('');
    await user.type(amount, '25');
    await user.type(grantCard.getByLabelText('Reason'), 'First manual grant');
    await user.click(grantCard.getByRole('button', { name: 'Grant Credits' }));
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/interview-credits/grant`)).toHaveLength(2));
    const [a, b] = rec.find('POST', `/organizations/${INST}/interview-credits/grant`).map((c) => c.body as { amount: number; idempotencyKey: string });
    expect(a.amount).toBe(25);
    expect(a.idempotencyKey).not.toBe(b.idempotencyKey);
  });

  it('[TC-QA6C-POL-011] QA-BL-435: the administrative grant requires a 5-300 character reason; a rejected grant shows the server message and resubmitting the same grant reuses its idempotency key', async () => {
    const { user, rec } = setup({ platformAdmin: true });
    let calls = 0;
    server.use(
      http.post(`${API}/organizations/:id/interview-credits/grant`, async ({ request }) => {
        await rec.record(request);
        calls += 1;
        return calls === 1
          ? fail(503, 'Credit service is temporarily unavailable. Please retry.')
          : ok({ transaction: { ...LEDGER[0], id: 'l-retry', type: 'GRANT', amount: 50, balanceAfter: 90 } }, 201);
      })
    );
    await settle();
    const grantCard = within(page().getByRole('heading', { name: 'Administrative Credit Grant' }).closest('.card') as HTMLElement);
    const posts = () => rec.find('POST', `/organizations/${INST}/interview-credits/grant`);
    await user.click(grantCard.getByRole('button', { name: 'Grant Credits' }));
    expect(grantCard.getByRole('alert')).toHaveTextContent('Enter a reason of 5-300 characters');
    await user.type(grantCard.getByLabelText('Reason'), '  abcd  ');
    await user.click(grantCard.getByRole('button', { name: 'Grant Credits' }));
    expect(grantCard.getByRole('alert')).toHaveTextContent('Enter a reason of 5-300 characters');
    expect(posts()).toHaveLength(0);

    await user.clear(grantCard.getByLabelText('Reason'));
    await user.type(grantCard.getByLabelText('Reason'), '  Pilot cohort top-up  ');
    await user.click(grantCard.getByRole('button', { name: 'Grant Credits' }));
    expect(await grantCard.findByText('Credit service is temporarily unavailable. Please retry.')).toBeInTheDocument();
    await user.click(grantCard.getByRole('button', { name: 'Grant Credits' }));
    expect(await grantCard.findByText('Credits granted successfully.')).toBeInTheDocument();
    const [first, retry] = posts().map((c) => c.body as { reason: string; idempotencyKey: string; planCode: string });
    expect(first.reason).toBe('Pilot cohort top-up');
    expect(first.planCode).toBe('STARTER');
    expect(retry.idempotencyKey).toBe(first.idempotencyKey);
  });

  it('[TC-FE-INST-159] Buy Credits: checkout, the (mocked) Razorpay widget, then server verification adds credits and reloads', async () => {
    const { user, rec } = setup();
    checkout.mockResolvedValue({
      status: 'success',
      payment: { razorpay_order_id: 'order_QA123', razorpay_payment_id: 'pay_QA1', razorpay_signature: 'sig_QA1' },
    });
    await settle();
    await user.click(planCard('Growth').getByRole('button', { name: 'Buy Credits' }));
    expect(await page().findByText('Interview credits added. New balance: 240.')).toBeInTheDocument();
    const co = rec.find('POST', `/organizations/${INST}/billing/checkout/credits`)[0].body as { planCode: string; idempotencyKey: string };
    expect(co.planCode).toBe('GROWTH');
    expect(co.idempotencyKey).toBeTruthy();
    expect(checkout).toHaveBeenCalledWith(
      expect.objectContaining({
        keyId: 'rzp_test_qa',
        providerOrderId: 'order_QA123',
        amountPaise: 1499900,
        prefill: { name: USERS.instituteOwner.name, email: USERS.instituteOwner.email },
      })
    );
    expect(rec.find('POST', '/billing/payments/verify')[0].body).toEqual({
      paymentOrderId: 'po-2',
      razorpay_order_id: 'order_QA123',
      razorpay_payment_id: 'pay_QA1',
      razorpay_signature: 'sig_QA1',
    });
    await waitFor(() => expect(page().getByText('Interview Credit Balance').nextElementSibling).toHaveTextContent('240'));
  });

  it('[TC-FE-INST-160] closing the payment widget is not a failure: nothing is verified and no error is shown', async () => {
    const { user, rec } = setup();
    checkout.mockResolvedValue({ status: 'dismissed' });
    await settle();
    await user.click(planCard('Starter').getByRole('button', { name: 'Buy Credits' }));
    await waitFor(() => expect(checkout).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(planCard('Starter').getByRole('button', { name: 'Buy Credits' })).toBeEnabled());
    expect(rec.find('POST', '/billing/payments/verify')).toHaveLength(0);
    expect(page().queryByRole('alert')).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-161] while a checkout is in progress every Buy button is disabled and the chosen plan shows Processing', async () => {
    const { user } = setup();
    let finish: (v: { status: 'dismissed' }) => void = () => undefined;
    checkout.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    await settle();
    await user.click(planCard('Pro').getByRole('button', { name: 'Buy Credits' }));
    expect(await planCard('Pro').findByRole('button', { name: 'Processing...' })).toBeDisabled();
    expect(planCard('Starter').getByRole('button', { name: 'Buy Credits' })).toBeDisabled();
    finish({ status: 'dismissed' });
    await waitFor(() => expect(planCard('Pro').getByRole('button', { name: 'Buy Credits' })).toBeEnabled());
  });

  it.each([
    ['TC-FE-INST-162', 'no provider order (keys not configured)', () => ok({ paymentOrderId: 'po-3', amountPaise: 1, currency: 'INR', purchaseType: 'organization_credit_pack', organizationId: INST, keyId: '' }), 'Payment setup pending — the payment provider is not yet configured for this environment.'],
    ['TC-FE-INST-163', 'PAYMENT_PROVIDER_UNAVAILABLE', () => fail(503, 'Provider down', 'PAYMENT_PROVIDER_UNAVAILABLE'), 'Payment setup pending — the payment provider is not yet configured for this environment.'],
    ['TC-FE-INST-164', 'ORGANIZATION_ARCHIVED', () => fail(403, 'Archived', 'ORGANIZATION_ARCHIVED'), 'This organization is archived or suspended and cannot make a purchase.'],
    ['TC-FE-INST-165', 'a 429 rate limit', () => fail(429, 'Too many checkout attempts. Try again in 60 seconds.', 'RATE_LIMITED', { retryAfterSeconds: 60 }), 'Too many checkout attempts. Try again in 60 seconds.'],
  ] as const)('[%s] checkout failure with %s shows a clear message and never opens the payment widget', async (_id, _label, respond, message) => {
    const { user } = setup();
    server.use(http.post(`${API}/organizations/:id/billing/checkout/credits`, respond));
    await settle();
    await user.click(planCard('Starter').getByRole('button', { name: 'Buy Credits' }));
    expect(await page().findByRole('alert')).toHaveTextContent(message);
    expect(checkout).not.toHaveBeenCalled();
  });

  it('[TC-FE-INST-166] an archived institute keeps balance and history viewable but cannot purchase', async () => {
    setup({ archived: true });
    await settle();
    expect(page().getByText(/This organization is archived\. Balance and history remain viewable/)).toBeInTheDocument();
    expect(page().queryByRole('button', { name: 'Buy Credits' })).not.toBeInTheDocument();
    expect(page().getByText('Starter plan purchase')).toBeInTheDocument();
  });

  it('[TC-FE-INST-167] summary, ledger and purchase-history failures are reported independently with retries', async () => {
    const { user } = setup();
    let summaryFails = true;
    server.use(
      http.get(`${API}/organizations/:id/interview-credits`, () => (summaryFails ? fail(500, 'Summary unavailable') : ok({ balance: 7, plans: PLANS }))),
      http.get(`${API}/organizations/:id/interview-credits/ledger`, () => fail(500, 'Ledger unavailable')),
      http.get(`${API}/organizations/:id/billing/orders`, () => fail(500, 'Orders unavailable'))
    );
    await settle();
    expect(page().getByText('Summary unavailable')).toBeInTheDocument();
    expect(page().getByText("Couldn't load credit history")).toBeInTheDocument();
    expect(page().getByText("Couldn't load purchase history")).toBeInTheDocument();
    summaryFails = false;
    await user.click(page().getAllByRole('button', { name: 'Try Again' })[0]);
    await waitFor(() => expect(page().getByText('Interview Credit Balance').nextElementSibling).toHaveTextContent('7'));
  });

  it('[TC-FE-INST-168] paginates the ledger (20 per page) and shows purchase pagination only beyond 10 orders', async () => {
    const { user, rec } = setup({ ledgerTotal: 45, ordersTotal: 10 });
    await settle();
    expect(page().getByText(/Page 1 of 3/)).toBeInTheDocument();
    expect(page().getAllByRole('button', { name: 'Next page' })).toHaveLength(1);
    await user.click(page().getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(rec.find('GET', `/organizations/${INST}/interview-credits/ledger`).at(-1)?.query).toEqual({ page: '2', limit: '20' }));
  });

  it('[TC-FE-INST-169] a company owner sees that billing and credits here are institute-only', async () => {
    SESSIONS.COMPANY_OWNER();
    renderWithProviders(<InstituteBillingPage />, { path: `/organizations/${COMPANY.id}/institute/billing`, route: ROUTE });
    await settle();
    expect(screen.getByText('Billing & credits are only available for institute organizations.')).toBeInTheDocument();
  });
});
