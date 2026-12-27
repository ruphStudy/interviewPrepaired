/**
 * Employer billing (M14). Razorpay is FAKED: a stub `window.Razorpay` is
 * installed before the page runs, so the real checkout.js is never loaded
 * and no payment provider is contacted. Verification is answered by MSW.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import EmployerBillingPage from '../../pages/employer/EmployerBillingPage';
import type { OrgBillingPlan, OrgPaymentOrder, OrgSubscriptionStatusResponse } from '../../api/organizationBillingApi';
import { renderWithProviders } from '../../test/render';
import { API, COMPANY, SESSIONS, fail, ok, server, type RoleCode } from '../../test/fakeBackend';
import { INST, ORG, orgPath, recorder, settle, actAsOrganization } from './helpers';

const plan = (code: string, name: string, pricePaise: number | null, sortOrder: number, extra: Partial<OrgBillingPlan> = {}): OrgBillingPlan => ({
  code,
  organizationType: 'company',
  name,
  description: `${name} plan`,
  billingModel: 'monthly_subscription',
  priceInrPaise: pricePaise,
  features: ['candidate_pipeline', 'ai_screening'],
  active: true,
  customPrice: pricePaise === null,
  sortOrder,
  ...extra,
});
const PLANS: OrgBillingPlan[] = [
  plan('company_growth', 'Growth', 999900, 2),
  plan('company_starter', 'Starter', 299900, 1),
  plan('company_enterprise', 'Enterprise', null, 3),
  plan('institute_basic', 'Institute Basic', 100000, 0, { organizationType: 'institute' }),
];
const NO_SUB: OrgSubscriptionStatusResponse = {
  subscription: null,
  entitlements: { billingType: 'none', features: [], limits: {}, legacyGrandfathered: false },
  contract: null,
};
const growthSub = (extra: Partial<NonNullable<OrgSubscriptionStatusResponse['subscription']>> = {}): OrgSubscriptionStatusResponse => ({
  subscription: { planCode: 'company_growth', status: 'active', currentPeriodStart: '2026-12-01T00:00:00.000Z', currentPeriodEnd: '2026-12-31T00:00:00.000Z', cancelAtPeriodEnd: false, autoRenew: false, source: 'checkout', ...extra },
  entitlements: { billingType: 'company_subscription', planCode: 'company_growth', features: [], limits: {}, legacyGrandfathered: false },
  contract: null,
});
const order = (id: string, status: OrgPaymentOrder['status']): OrgPaymentOrder => ({
  id,
  organizationId: ORG,
  purchaseType: 'organization_subscription',
  planCode: 'company_starter',
  amountPaise: 299900,
  currency: 'INR',
  status,
  receiptReference: `rcpt-${id}`,
  createdAt: '2026-12-02T10:00:00.000Z',
} as OrgPaymentOrder);

interface FakeRazorpayOptions {
  key: string;
  order_id: string;
  amount: number;
  prefill?: { name?: string; email?: string };
  handler: (r: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => void;
  modal: { ondismiss: () => void };
}
let lastRazorpay: FakeRazorpayOptions | null = null;
function installFakeRazorpay(behaviour: 'pay' | 'dismiss') {
  lastRazorpay = null;
  class FakeRazorpay {
    constructor(private readonly options: FakeRazorpayOptions) {
      lastRazorpay = options;
    }
    open() {
      if (behaviour === 'pay') this.options.handler({ razorpay_order_id: this.options.order_id, razorpay_payment_id: 'pay_fake_1', razorpay_signature: 'sig_fake' });
      else this.options.modal.ondismiss();
    }
  }
  Object.defineProperty(window, 'Razorpay', { configurable: true, writable: true, value: FakeRazorpay });
}
afterEach(() => {
  Reflect.deleteProperty(window, 'Razorpay');
});

interface Opts {
  role?: RoleCode;
  status?: OrgSubscriptionStatusResponse;
  orders?: OrgPaymentOrder[];
  ordersTotal?: number;
  archived?: boolean;
  orgId?: string;
}

function renderBilling({ role = 'COMPANY_OWNER', status = NO_SUB, orders = [], ordersTotal, archived = false, orgId = ORG }: Opts = {}) {
  SESSIONS[role]();
  if (archived) actAsOrganization({ ...COMPANY, status: 'archived' }, 'owner');
  const rec = recorder();
  let currentStatus = status;
  const B = `${API}/organizations/${orgId}/billing`;
  server.use(
    http.get(`${B}/plans`, async ({ request }) => {
      await rec.record(request);
      return ok({ plans: PLANS });
    }),
    http.get(`${B}/subscription`, () => ok(currentStatus)),
    http.get(`${B}/orders`, async ({ request }) => {
      await rec.record(request);
      return ok({ orders, page: 1, limit: 10, total: ordersTotal ?? orders.length });
    }),
    http.post(`${B}/checkout/subscription`, async ({ request }) => {
      const c = await rec.record(request);
      const body = c.body as { planCode: string };
      return ok({ paymentOrderId: 'po-1', providerOrderId: 'order_fake_1', amountPaise: 299900, currency: 'INR', purchaseType: 'organization_subscription', organizationId: orgId, planCode: body.planCode, keyId: 'rzp_test_fake' });
    }),
    http.post(`${API}/billing/payments/verify`, async ({ request }) => {
      await rec.record(request);
      currentStatus = growthSub({ planCode: 'company_starter' });
      return ok({ verified: true });
    }),
    http.post(`${B}/subscription/downgrade`, async ({ request }) => {
      await rec.record(request);
      currentStatus = growthSub({ pendingNextPlanCode: 'company_starter' });
      return ok({});
    }),
    http.post(`${B}/subscription/downgrade/cancel`, async ({ request }) => {
      await rec.record(request);
      currentStatus = growthSub();
      return ok({});
    }),
    http.post(`${B}/subscription/cancel`, async ({ request }) => {
      const c = await rec.record(request);
      currentStatus = growthSub({ cancelAtPeriodEnd: (c.body as { cancelAtPeriodEnd: boolean }).cancelAtPeriodEnd });
      return ok({});
    })
  );
  const view = renderWithProviders(<EmployerBillingPage />, { path: orgPath('/employer/billing', orgId), route: '/organizations/:organizationId/employer/billing' });
  return { ...view, rec };
}

const ready = async () => {
  await screen.findByRole('heading', { name: 'Starter' });
  await settle();
};
const planCard = (name: string) => screen.getByRole('heading', { name }).parentElement as HTMLElement;

describe('EmployerBillingPage (M14)', () => {
  it('[TC-FE-EMP-130] shows company plans only, sorted, with INR monthly prices, features and a Contact Sales custom plan', async () => {
    renderBilling();
    await ready();
    const names = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(names).toEqual(['Starter', 'Growth', 'Enterprise']);
    expect(within(planCard('Starter')).getByText('₹2,999')).toBeInTheDocument();
    expect(within(planCard('Growth')).getByText('ai screening')).toBeInTheDocument();
    expect(within(planCard('Enterprise')).getByRole('link', { name: 'Contact Sales' })).toHaveAttribute('href', 'mailto:sales@enterskill.com');
    expect(screen.getByText('No active subscription. Choose a plan below to get started.')).toBeInTheDocument();
    expect(screen.getByText('No purchases yet.')).toBeInTheDocument();
  });

  it('[TC-FE-EMP-131] upgrading runs checkout, opens the (fake) Razorpay modal, verifies the payment server-side and refreshes status', async () => {
    installFakeRazorpay('pay');
    const { user, rec } = renderBilling();
    await ready();
    await user.click(within(planCard('Starter')).getByRole('button', { name: 'Upgrade' }));
    expect(await screen.findByText('Subscription activated successfully.')).toBeInTheDocument();
    const checkout = rec.find('POST', '/checkout/subscription')[0].body as { planCode: string; idempotencyKey: string };
    expect(checkout.planCode).toBe('company_starter');
    expect(checkout.idempotencyKey).toMatch(/\S{8,}/);
    expect(lastRazorpay).toMatchObject({ key: 'rzp_test_fake', order_id: 'order_fake_1', amount: 299900, prefill: { email: 'owner@acme.qa.example.com' } });
    expect(rec.find('POST', '/billing/payments/verify')[0].body).toEqual({ paymentOrderId: 'po-1', razorpay_order_id: 'order_fake_1', razorpay_payment_id: 'pay_fake_1', razorpay_signature: 'sig_fake' });
    expect(await within(planCard('Starter')).findByRole('button', { name: 'Current Plan' })).toBeDisabled();
    expect(document.querySelector('script[src*="razorpay"]')).toBeNull();
  });

  it('[TC-FE-EMP-132] dismissing the payment modal is not a failure: no verification, no error, buttons re-enabled', async () => {
    installFakeRazorpay('dismiss');
    const { user, rec } = renderBilling();
    await ready();
    await user.click(within(planCard('Growth')).getByRole('button', { name: 'Upgrade' }));
    await waitFor(() => expect(within(planCard('Growth')).getByRole('button', { name: 'Upgrade' })).toBeEnabled());
    expect(rec.find('POST', '/billing/payments/verify')).toHaveLength(0);
    expect(screen.queryByText(/could not be completed|activated/)).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-133] a checkout without provider keys reports "Payment setup pending" and never opens the modal', async () => {
    installFakeRazorpay('pay');
    const { user } = renderBilling();
    await ready();
    server.use(http.post(`${API}/organizations/${ORG}/billing/checkout/subscription`, () => ok({ paymentOrderId: 'po-2', amountPaise: 299900, currency: 'INR', purchaseType: 'organization_subscription', organizationId: ORG, keyId: '' })));
    await user.click(within(planCard('Starter')).getByRole('button', { name: 'Upgrade' }));
    expect(await screen.findByText(/Payment setup pending/)).toBeInTheDocument();
    expect(lastRazorpay).toBeNull();
  });

  it.each([
    ['TC-FE-EMP-134', 'ORGANIZATION_SUBSCRIPTION_ALREADY_ACTIVE', 'This organization already has this plan active.'],
    ['TC-FE-EMP-135', 'PAYMENT_PROVIDER_UNAVAILABLE', 'Payment setup pending — the payment provider is not yet configured for this environment.'],
    ['TC-FE-EMP-136', 'ORGANIZATION_ARCHIVED', 'This organization is archived or suspended and cannot make a purchase.'],
  ])('[%s] checkout error code %s maps to a friendly message', async (_id, code, message) => {
    installFakeRazorpay('pay');
    const { user } = renderBilling();
    await ready();
    server.use(http.post(`${API}/organizations/${ORG}/billing/checkout/subscription`, () => fail(409, 'raw backend message', code)));
    await user.click(within(planCard('Starter')).getByRole('button', { name: 'Upgrade' }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText('raw backend message')).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-137] a failed server verification after payment is reported and the subscription is not shown as active', async () => {
    installFakeRazorpay('pay');
    const { user } = renderBilling();
    await ready();
    server.use(http.post(`${API}/billing/payments/verify`, () => fail(400, 'Payment signature verification failed')));
    await user.click(within(planCard('Starter')).getByRole('button', { name: 'Upgrade' }));
    expect(await screen.findByText('Payment signature verification failed')).toBeInTheDocument();
    expect(screen.queryByText('Subscription activated successfully.')).not.toBeInTheDocument();
    expect(screen.getByText(/No active subscription/)).toBeInTheDocument();
  });

  it('[TC-FE-EMP-138] with an active plan, cheaper plans offer "Schedule Downgrade"; scheduling shows the pending change which can be cancelled', async () => {
    const { user, rec } = renderBilling({ status: growthSub() });
    await ready();
    expect(within(planCard('Growth')).getByRole('button', { name: 'Current Plan' })).toBeDisabled();
    await user.click(within(planCard('Starter')).getByRole('button', { name: 'Schedule Downgrade' }));
    expect(await screen.findByText(/Downgrade scheduled\./)).toBeInTheDocument();
    expect(rec.find('POST', '/subscription/downgrade')[0].body).toEqual({ planCode: 'company_starter' });
    // QA-BL-238 (approved): the scheduled plan is shown by its name from the plan list, not its code.
    expect(await screen.findByText('Starter', { selector: 'strong' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel Scheduled Change' }));
    expect(await screen.findByText('Scheduled downgrade cancelled.')).toBeInTheDocument();
  });

  it('[TC-FE-EMP-139] "Cancel at Period End" sends cancelAtPeriodEnd=true and the plan then shows it will not renew', async () => {
    const { user, rec } = renderBilling({ status: growthSub() });
    await ready();
    await user.click(screen.getByRole('button', { name: 'Cancel at Period End' }));
    expect(await screen.findByText('Subscription will end at the current period boundary.')).toBeInTheDocument();
    expect(rec.find('POST', '/subscription/cancel')[0].body).toEqual({ cancelAtPeriodEnd: true });
    expect(await screen.findByText(/no automatic renewal/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel at Period End' })).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-140] RECRUITER (no organization:update) sees plans and history but no purchase actions', async () => {
    renderBilling({ role: 'RECRUITER', status: growthSub({ pendingNextPlanCode: 'company_starter' }) });
    await ready();
    expect(screen.queryByRole('button', { name: /Upgrade|Schedule Downgrade|Cancel at Period End|Cancel Scheduled Change/ })).not.toBeInTheDocument();
    expect(within(planCard('Starter')).getByText('Contact an organization admin to change plan.')).toBeInTheDocument();
  });

  it('[TC-FE-EMP-141] COMPANY_ADMIN (organization:update) can purchase', async () => {
    renderBilling({ role: 'COMPANY_ADMIN' });
    await ready();
    expect(within(planCard('Starter')).getByRole('button', { name: 'Upgrade' })).toBeEnabled();
  });

  it('[TC-FE-EMP-142] an archived company shows the archived notice and disables purchases', async () => {
    renderBilling({ archived: true });
    await ready();
    expect(screen.getByText(/Subscription and history remain viewable, but purchases are disabled/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Upgrade' })).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-143] an enterprise contract shows "Contract Managed" details and hides the self-service plan catalogue', async () => {
    renderBilling({
      status: {
        subscription: null,
        entitlements: { billingType: 'company_subscription', features: [], limits: {}, legacyGrandfathered: false },
        contract: { contractCode: 'ENT-42', status: 'active', startDate: '2026-01-01T00:00:00.000Z', billingModel: 'annual_contract', planCode: 'company_enterprise', creditAllowance: 500 },
      },
    });
    expect(await screen.findByText('Contract Managed — ENT-42')).toBeInTheDocument();
    expect(screen.getByText('Credit allowance: 500')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Available Plans' })).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-144] purchase history lists orders with INR amounts and paginates in pages of 10', async () => {
    const { user, rec } = renderBilling({ orders: [order('o1', 'paid'), order('o2', 'failed')], ordersTotal: 12 });
    await ready();
    const table = screen.getByRole('table');
    expect(within(table).getAllByText('₹2,999')).toHaveLength(2);
    expect(within(table).getByText('paid')).toBeInTheDocument();
    expect(screen.getByText('Page 1 of 2 · 12 total')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(rec.find('GET', '/billing/orders').at(-1)?.query).toEqual({ page: '2', limit: '10' }));
  });

  it('[TC-FE-EMP-145] an institute gets "Not available"; billing is never requested', async () => {
    const { rec } = renderBilling({ role: 'INSTITUTE_OWNER', orgId: INST });
    expect(await screen.findByText(/only available for company organizations/)).toBeInTheDocument();
    expect(rec.calls).toHaveLength(0);
  });

  it('[TC-FE-EMP-146] failures loading status, plans and history each show their own error state', async () => {
    SESSIONS.COMPANY_OWNER();
    const B = `${API}/organizations/${ORG}/billing`;
    server.use(
      http.get(`${B}/plans`, () => fail(500, 'Plans unavailable')),
      http.get(`${B}/subscription`, () => fail(500, 'Status unavailable')),
      http.get(`${B}/orders`, () => fail(500, 'History unavailable'))
    );
    renderWithProviders(<EmployerBillingPage />, { path: orgPath('/employer/billing'), route: '/organizations/:organizationId/employer/billing' });
    expect(await screen.findByText('Plans unavailable')).toBeInTheDocument();
    expect(await screen.findByText('Status unavailable')).toBeInTheDocument();
    expect(await screen.findByText("Couldn't load purchase history")).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Try Again' })).toHaveLength(2);
  });
});
