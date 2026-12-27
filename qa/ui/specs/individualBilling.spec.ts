/**
 * QA Phase 4 (workstream A): B2C subscription, credits and billing screens (M04) as INDIVIDUAL_USER —
 * pricing, account and credits, credit history, billing history and the payment receipt, with their
 * loading, empty, error and scheduled-change states. No checkout is opened (Razorpay is never loaded).
 */
import type { Page } from '@playwright/test';
import { http } from '../support/msw';
import { expect, API, ok } from '../support/test';
import { screenSuite } from '../support/screens';
import { individualHandlers, hang, failing, use, ORDER_ID } from '../support/fixtures/individual';

const heading = (page: Page, name: string | RegExp, level?: number) =>
  expect(page.locator('main').getByRole('heading', { name, level }).first()).toBeVisible();
const text = (page: Page, value: string | RegExp) => expect(page.locator('main').getByText(value).first()).toBeVisible();

const PRICING = 'Choose the plan that fits your preparation goals';

screenSuite('Individual billing: pricing, account, credits and receipts', [
  // Pricing
  {
    id: 'TC-UI-IND-018',
    title: 'Pricing',
    path: '/pricing',
    role: 'INDIVIDUAL_USER',
    visual: true,
    setup: use(...individualHandlers()),
    ready: async (page) => {
      await heading(page, PRICING, 1);
      await text(page, 'Premium');
      await text(page, 'Starter Pack');
    },
  },
  {
    id: 'TC-UI-IND-019',
    title: 'Pricing with a scheduled downgrade',
    path: '/pricing',
    role: 'INDIVIDUAL_USER',
    setup: use(...individualHandlers({ plan: 'PREMIUM', sub: { pendingPlanCode: 'PRO', pendingPlanEffectiveAt: '2026-12-31T12:00:00.000Z' } })),
    ready: async (page) => {
      await heading(page, PRICING, 1);
      await text(page, /Scheduled change/);
    },
  },
  {
    id: 'TC-UI-IND-020',
    title: 'Pricing loading',
    path: '/pricing',
    role: 'INDIVIDUAL_USER',
    settle: false,
    setup: use(...individualHandlers(), hang('/subscription/plans')),
    ready: async (page) => {
      await heading(page, PRICING, 1);
      await text(page, 'Loading plans...');
    },
  },
  {
    id: 'TC-UI-IND-021',
    title: 'Pricing error',
    path: '/pricing',
    role: 'INDIVIDUAL_USER',
    setup: use(...individualHandlers(), failing('/subscription/plans', 503, 'Plans are temporarily unavailable.')),
    ready: async (page) => {
      await heading(page, PRICING, 1);
      await text(page, /temporarily unavailable|could not|couldn't|failed/i);
    },
  },

  // Account and credits
  {
    id: 'TC-UI-IND-022',
    title: 'Account and credits',
    path: '/account',
    role: 'INDIVIDUAL_USER',
    visual: true,
    setup: use(...individualHandlers()),
    ready: async (page) => {
      await heading(page, 'Account & Credits', 1);
      await heading(page, 'Pro Plan');
      await text(page, 'Starter Pack');
    },
  },
  {
    id: 'TC-UI-IND-023',
    title: 'Account with cancellation scheduled',
    path: '/account',
    role: 'INDIVIDUAL_USER',
    setup: use(...individualHandlers({ sub: { cancelAtPeriodEnd: true, autoRenew: false } })),
    ready: async (page) => {
      await heading(page, 'Account & Credits', 1);
      await expect(page.getByRole('button', { name: 'Resume Renewal' })).toBeVisible();
    },
  },
  {
    id: 'TC-UI-IND-024',
    title: 'Account free plan with no credit activity',
    path: '/account',
    role: 'INDIVIDUAL_USER',
    setup: use(...individualHandlers({ plan: 'FREE', balance: 0, transactions: [], sub: { source: 'system', autoRenew: false, currentPeriodEnd: undefined } })),
    ready: async (page) => {
      await heading(page, 'Account & Credits', 1);
      await text(page, 'No credit activity yet.');
    },
  },
  {
    id: 'TC-UI-IND-025',
    title: 'Account error',
    path: '/account',
    role: 'INDIVIDUAL_USER',
    setup: use(...individualHandlers(), failing('/subscription/me', 500, 'Subscription lookup failed')),
    ready: (page) => heading(page, "Couldn't load your account"),
  },
  {
    id: 'TC-UI-IND-026',
    title: 'Account loading',
    path: '/account',
    role: 'INDIVIDUAL_USER',
    settle: false,
    setup: use(...individualHandlers(), hang('/subscription/me')),
    ready: (page) => text(page, 'Loading your account...'),
  },

  // Credit history
  {
    id: 'TC-UI-IND-027',
    title: 'Credit history',
    path: '/account/credits',
    role: 'INDIVIDUAL_USER',
    setup: use(...individualHandlers()),
    ready: async (page) => {
      await heading(page, 'Credit History', 1);
      await text(page, 'Interview could not start');
    },
  },
  {
    id: 'TC-UI-IND-028',
    title: 'Credit history empty',
    path: '/account/credits',
    role: 'INDIVIDUAL_USER',
    setup: use(...individualHandlers(), http.get(`${API}/subscription/credits/history`, () => ok({ transactions: [], page: 1, limit: 20, total: 0 }))),
    ready: async (page) => {
      await heading(page, 'Credit History', 1);
      await text(page, 'No credit transactions yet.');
    },
  },

  // Billing history
  {
    id: 'TC-UI-IND-029',
    title: 'Billing history',
    path: '/billing/history',
    role: 'INDIVIDUAL_USER',
    setup: use(...individualHandlers()),
    ready: async (page) => {
      await heading(page, 'Billing History', 1);
      await text(page, /Payment was declined|failed/i);
    },
  },
  {
    id: 'TC-UI-IND-030',
    title: 'Billing history empty',
    path: '/billing/history',
    role: 'INDIVIDUAL_USER',
    setup: use(...individualHandlers(), http.get(`${API}/billing/orders`, () => ok({ orders: [], page: 1, limit: 20, total: 0 }))),
    ready: async (page) => {
      await heading(page, 'Billing History', 1);
      await text(page, /No purchases yet/);
    },
  },
  {
    id: 'TC-UI-IND-031',
    title: 'Billing history error',
    path: '/billing/history',
    role: 'INDIVIDUAL_USER',
    setup: use(...individualHandlers(), failing('/billing/orders', 500, 'Billing history is temporarily unavailable.')),
    ready: async (page) => {
      await heading(page, 'Billing History', 1);
      await text(page, 'Billing history is temporarily unavailable.');
    },
  },

  // Receipt
  {
    id: 'TC-UI-IND-032',
    title: 'Payment receipt',
    path: `/billing/orders/${ORDER_ID}/receipt`,
    role: 'INDIVIDUAL_USER',
    setup: use(...individualHandlers()),
    ready: async (page) => {
      await heading(page, 'Receipt', 1);
      await text(page, 'RCPT-2026-0001');
    },
  },
  {
    id: 'TC-UI-IND-033',
    title: 'Payment receipt unavailable',
    path: '/billing/orders/ord-unknown/receipt',
    role: 'INDIVIDUAL_USER',
    setup: use(...individualHandlers(), failing('/billing/orders/:id/receipt', 404, 'Receipt not found')),
    ready: async (page) => {
      await heading(page, 'Receipt', 1);
      await heading(page, "Couldn't load receipt");
    },
  },
]);
