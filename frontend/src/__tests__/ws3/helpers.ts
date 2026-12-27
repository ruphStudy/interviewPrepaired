/**
 * Shared fixtures and capture helpers for workstream 3 (billing, account,
 * settings/privacy, Super Admin). Payloads mirror the backend response shapes
 * read by src/api/subscriptionApi.ts, src/api/billingApi.ts and the plain
 * axios calls in AdminDashboard.tsx / OrganizationsAdminPage.tsx / SettingsPage.tsx.
 */
import { http, type JsonBodyType } from 'msw';
import { vi } from 'vitest';
import { API, ok, server } from '../../test/fakeBackend';
import type { CurrentSubscription, SubscriptionPlan, CreditTransaction } from '../../api/subscriptionApi';
import type { CheckoutPayload, CreditPack, PaymentOrder, Receipt } from '../../api/billingApi';

export const PLANS: SubscriptionPlan[] = [
  {
    code: 'FREE',
    name: 'Free',
    description: 'Start practicing',
    priceInrPaise: 0,
    priceInr: 0,
    billingInterval: 'none',
    includedInterviews: 1,
    features: ['1 practice interview', 'Basic feedback'],
  },
  {
    code: 'PRO',
    name: 'Pro',
    description: 'For regular practice',
    priceInrPaise: 49900,
    priceInr: 499,
    billingInterval: 'month',
    includedInterviews: 10,
    features: ['10 interviews / month', 'Detailed reports'],
  },
  {
    code: 'PREMIUM',
    name: 'Premium',
    description: 'Unlimited preparation',
    priceInrPaise: 149900,
    priceInr: 1499,
    billingInterval: 'month',
    includedInterviews: 40,
    features: ['40 interviews / month', 'Coding assessments'],
  },
];

export const PACKS: CreditPack[] = [
  { code: 'PACK_5', name: 'Starter Pack', description: 'Five extra interviews', credits: 5, priceInrPaise: 19900, priceInr: 199 },
  { code: 'PACK_1', name: 'Single Credit', description: 'One interview', credits: 1, priceInrPaise: 4900, priceInr: 49 },
];

export const makeSubscription = (overrides: Partial<CurrentSubscription> = {}): CurrentSubscription => ({
  status: 'active',
  currentPeriodStart: '2026-12-01T00:00:00.000Z',
  currentPeriodEnd: '2026-12-31T12:00:00.000Z',
  startedAt: '2026-11-01T12:00:00.000Z',
  cancelAtPeriodEnd: false,
  autoRenew: true,
  source: 'payment',
  ...overrides,
});

export const planByCode = (code: string) => {
  const plan = PLANS.find((p) => p.code === code);
  if (!plan) throw new Error(`Unknown plan ${code}`);
  return plan;
};

export const tx = (overrides: Partial<CreditTransaction> = {}): CreditTransaction => ({
  type: 'PLAN_GRANT',
  amount: 10,
  balanceAfter: 10,
  description: 'Pro plan credits',
  createdAt: '2026-12-01T12:00:00.000Z',
  ...overrides,
});

export const order = (overrides: Partial<PaymentOrder> = {}): PaymentOrder => ({
  id: 'ord-1',
  purchaseType: 'subscription',
  planCode: 'PRO',
  amountPaise: 49900,
  currency: 'INR',
  status: 'paid',
  receiptReference: 'rcpt_ord_1',
  providerPaymentId: 'pay_QA1',
  paidAt: '2026-12-02T12:00:00.000Z',
  createdAt: '2026-12-02T12:00:00.000Z',
  ...overrides,
});

export const receipt = (overrides: Partial<Receipt> = {}): Receipt => ({
  documentLabel: 'Payment Receipt',
  gstConfigured: false,
  merchant: { name: 'EnterSkill' },
  receiptNumber: 'RCPT-2026-0001',
  paymentDate: '2026-12-02T12:00:00.000Z',
  customer: { name: 'Indu Individual', email: 'individual@qa.example.com' },
  purchase: { type: 'subscription', planCode: 'PRO' },
  amountPaise: 49900,
  currency: 'INR',
  paymentReference: 'pay_QA1',
  paymentStatus: 'paid',
  ...overrides,
});

export const checkoutPayload = (overrides: Partial<CheckoutPayload> = {}): CheckoutPayload => ({
  paymentOrderId: 'po-1',
  providerOrderId: 'order_QA1',
  amountPaise: 49900,
  currency: 'INR',
  purchaseType: 'subscription',
  planCode: 'PRO',
  keyId: 'rzp_test_qa',
  ...overrides,
});

/** A recorded request: method, path (without /api/v1), query and parsed JSON body. */
export interface Captured {
  method: string;
  path: string;
  search: URLSearchParams;
  body: unknown;
  auth: string | null;
}

/** Collects requests; use `capture.handler(fn)` to wrap an MSW resolver. */
export function recorder() {
  const calls: Captured[] = [];
  const record = async (request: Request): Promise<Captured> => {
    const url = new URL(request.url);
    let body: unknown = undefined;
    const text = request.method === 'GET' ? '' : await request.clone().text();
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
    const c: Captured = {
      method: request.method,
      path: url.pathname.replace('/api/v1', ''),
      search: url.searchParams,
      body,
      auth: request.headers.get('authorization'),
    };
    calls.push(c);
    return c;
  };
  return { calls, record };
}

/** Registers a JSON GET handler that returns `ok(data)` (or a function of the request). */
export function getOk<T extends JsonBodyType>(path: string, data: T | ((req: Request) => T)) {
  server.use(
    http.get(`${API}${path}`, ({ request }) => ok(typeof data === 'function' ? (data as (r: Request) => T)(request) : data))
  );
}

/** A promise you resolve from the test, to hold an MSW response open. */
export function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/**
 * A fake window.Razorpay constructor. The real checkout.js is never loaded:
 * with window.Razorpay present, razorpayCheckout.ts skips the script tag.
 * `behaviour` decides what the "popup" does when opened.
 */
export type FakeRazorpayBehaviour =
  | { kind: 'success'; payment?: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string } }
  | { kind: 'dismiss' }
  | { kind: 'hold' };

export interface FakeRazorpayOptions {
  key: string;
  order_id: string;
  amount: number;
  currency: string;
  name: string;
  description?: string;
  prefill?: { name?: string; email?: string };
  handler: (r: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => void;
  modal: { ondismiss: () => void };
}

export function installFakeRazorpay(behaviour: FakeRazorpayBehaviour) {
  const instances: FakeRazorpayOptions[] = [];
  const open = vi.fn();
  function FakeRazorpay(this: unknown, options: FakeRazorpayOptions) {
    instances.push(options);
    return {
      open: () => {
        open();
        if (behaviour.kind === 'success') {
          options.handler(
            behaviour.payment ?? {
              razorpay_order_id: options.order_id,
              razorpay_payment_id: 'pay_QA_FAKE',
              razorpay_signature: 'sig_QA_FAKE',
            }
          );
        } else if (behaviour.kind === 'dismiss') {
          options.modal.ondismiss();
        }
      },
    };
  }
  Object.defineProperty(window, 'Razorpay', { configurable: true, writable: true, value: FakeRazorpay });
  return {
    instances,
    open,
    uninstall: () => {
      delete (window as { Razorpay?: unknown }).Razorpay;
    },
  };
}
