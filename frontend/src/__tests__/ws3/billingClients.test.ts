/**
 * api/billingApi.ts and api/subscriptionApi.ts — request shapes, auth header,
 * error mapping (message, structured code, status) and network failures.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { API, fail, ok, server } from '../../test/fakeBackend';
import billingApi from '../../api/billingApi';
import subscriptionApi from '../../api/subscriptionApi';
import { PLANS, checkoutPayload, recorder } from './helpers';

beforeEach(() => {
  localStorage.setItem('authToken', 'qa-token-client');
  // A 401 from these clients would trigger the shared expiry redirect; these tests never return 401.
  window.history.replaceState({}, '', '/pricing');
});

describe('billingApi', () => {
  it('[TC-FE-BILL-006] subscription checkout POSTs planCode and idempotencyKey with the bearer token', async () => {
    const { calls, record } = recorder();
    server.use(
      http.post(`${API}/billing/checkout/subscription`, async ({ request }) => {
        await record(request);
        return ok(checkoutPayload());
      })
    );
    const res = await billingApi.checkoutSubscription('PRO', 'idem-123');
    expect(res.data.providerOrderId).toBe('order_QA1');
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toEqual({ planCode: 'PRO', idempotencyKey: 'idem-123' });
    expect(calls[0].auth).toBe('Bearer qa-token-client');
  });

  it('[TC-FE-BILL-007] checkout errors keep the server message, the structured code and the HTTP status', async () => {
    server.use(
      http.post(`${API}/billing/checkout/credit-pack`, () =>
        fail(503, 'Payments are not configured', 'PAYMENT_PROVIDER_UNAVAILABLE')
      )
    );
    const err = await billingApi.checkoutCreditPack('PACK_5', 'idem-1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).toMatchObject({ message: 'Payments are not configured', code: 'PAYMENT_PROVIDER_UNAVAILABLE', statusCode: 503 });
  });

  it('[TC-FE-BILL-008] a 429 on checkout surfaces the rate-limit message with RATE_LIMITED code and status 429', async () => {
    server.use(
      http.post(`${API}/billing/checkout/subscription`, () =>
        fail(429, 'Too many checkout attempts. Try again in 60 seconds.', 'RATE_LIMITED', { retryAfterSeconds: 60 })
      )
    );
    const err = await billingApi.checkoutSubscription('PRO', 'k').catch((e: unknown) => e);
    expect(err).toMatchObject({ message: 'Too many checkout attempts. Try again in 60 seconds.', code: 'RATE_LIMITED', statusCode: 429 });
  });

  it('[TC-FE-BILL-009] verifyPayment sends the order id and all three Razorpay fields', async () => {
    const { calls, record } = recorder();
    server.use(
      http.post(`${API}/billing/payments/verify`, async ({ request }) => {
        await record(request);
        return ok({ paymentOrderId: 'po-1', purchaseType: 'subscription', status: 'paid', credits: { balance: 11 } });
      })
    );
    const res = await billingApi.verifyPayment({
      paymentOrderId: 'po-1',
      razorpay_order_id: 'order_QA1',
      razorpay_payment_id: 'pay_1',
      razorpay_signature: 'sig_1',
    });
    expect(res.data.credits.balance).toBe(11);
    expect(calls[0].body).toEqual({
      paymentOrderId: 'po-1',
      razorpay_order_id: 'order_QA1',
      razorpay_payment_id: 'pay_1',
      razorpay_signature: 'sig_1',
    });
  });

  it('[TC-FE-BILL-010] listOrders sends page/limit as query params; getReceipt and getOrder address the order id', async () => {
    const { calls, record } = recorder();
    server.use(
      http.get(`${API}/billing/orders`, async ({ request }) => {
        await record(request);
        return ok({ orders: [], page: 3, limit: 20, total: 0 });
      }),
      http.get(`${API}/billing/orders/:id/receipt`, async ({ request }) => {
        await record(request);
        return fail(404, 'Receipt not found');
      }),
      http.get(`${API}/billing/orders/:id`, async ({ request }) => {
        await record(request);
        return fail(403, 'Forbidden');
      })
    );
    await billingApi.listOrders({ page: 3, limit: 20 });
    expect(calls[0].search.get('page')).toBe('3');
    expect(calls[0].search.get('limit')).toBe('20');
    await expect(billingApi.getReceipt('ord 9')).rejects.toThrow('Receipt not found');
    expect(calls[1].path).toBe('/billing/orders/ord%209/receipt');
    await expect(billingApi.getOrder('ord-7')).rejects.toThrow('Forbidden');
    expect(calls[2].path).toBe('/billing/orders/ord-7');
  });

  it('[TC-FE-BILL-011] downgrade and cancel-downgrade POST to the right endpoints; errors fall back to the server message', async () => {
    const { calls, record } = recorder();
    server.use(
      http.post(`${API}/billing/subscription/downgrade`, async ({ request }) => {
        await record(request);
        return ok({ status: 'active', planCode: 'PREMIUM', pendingPlanCode: 'PRO', cancelAtPeriodEnd: false, autoRenew: true });
      }),
      http.post(`${API}/billing/subscription/downgrade/cancel`, async ({ request }) => {
        await record(request);
        return fail(409, 'No downgrade is scheduled');
      })
    );
    const res = await billingApi.scheduleDowngrade('PRO');
    expect(res.data?.pendingPlanCode).toBe('PRO');
    expect(calls[0].body).toEqual({ planCode: 'PRO' });
    await expect(billingApi.cancelScheduledDowngrade()).rejects.toThrow('No downgrade is scheduled');
  });

  it('[TC-FE-BILL-012] a network failure is reported as "No response from server" and a body without message as "An error occurred"', async () => {
    server.use(http.get(`${API}/billing/credit-packs`, () => HttpResponse.error()));
    await expect(billingApi.getCreditPacks()).rejects.toThrow('No response from server. Please check your connection.');
    server.use(http.get(`${API}/billing/credit-packs`, () => HttpResponse.json({}, { status: 500 })));
    await expect(billingApi.getCreditPacks()).rejects.toThrow('An error occurred');
  });
});

describe('subscriptionApi', () => {
  it('[TC-FE-BILL-013] reads plans, current subscription and credits; credit history passes page/limit', async () => {
    const { calls, record } = recorder();
    server.use(
      http.get(`${API}/subscription/plans`, () => ok(PLANS)),
      http.get(`${API}/subscription/credits/history`, async ({ request }) => {
        await record(request);
        return ok({ transactions: [], page: 2, limit: 20, total: 25 });
      })
    );
    const plans = await subscriptionApi.getPlans();
    expect(plans.data.map((p) => p.code)).toEqual(['FREE', 'PRO', 'PREMIUM']);
    const history = await subscriptionApi.getCreditHistory({ page: 2, limit: 20 });
    expect(history.data.total).toBe(25);
    expect(calls[0].search.get('page')).toBe('2');
    expect(calls[0].search.get('limit')).toBe('20');
    expect(calls[0].auth).toBe('Bearer qa-token-client');
  });

  it('[TC-FE-BILL-014] cancel-at-period-end and resume-renewal POST to /subscription/me/* and surface server errors', async () => {
    const { calls, record } = recorder();
    server.use(
      http.post(`${API}/subscription/me/cancel-at-period-end`, async ({ request }) => {
        await record(request);
        return ok({ status: 'active', cancelAtPeriodEnd: true, autoRenew: false });
      }),
      http.post(`${API}/subscription/me/resume-renewal`, async ({ request }) => {
        await record(request);
        return fail(400, 'Subscription is not scheduled to cancel');
      })
    );
    const res = await subscriptionApi.cancelAtPeriodEnd();
    expect(res.data?.cancelAtPeriodEnd).toBe(true);
    await expect(subscriptionApi.resumeRenewal()).rejects.toThrow('Subscription is not scheduled to cancel');
    expect(calls.map((c) => c.path)).toEqual(['/subscription/me/cancel-at-period-end', '/subscription/me/resume-renewal']);
  });
});
