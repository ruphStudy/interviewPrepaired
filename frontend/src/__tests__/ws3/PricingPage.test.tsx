/**
 * PricingPage — plan catalog, current/scheduled plan marking, upgrade checkout
 * with a FAKE Razorpay widget (window.Razorpay stub; the real script is never
 * loaded), downgrade scheduling, credit packs and error handling.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import PricingPage from '../../pages/PricingPage';
import { renderWithProviders, currentLocation } from '../../test/render';
import { API, SESSIONS, fail, ok, server, USERS } from '../../test/fakeBackend';
import { unhandledApiCalls } from '../../test/server';
import type { CurrentSubscription, SubscriptionPlan } from '../../api/subscriptionApi';
import type { CreditPack } from '../../api/billingApi';
import {
  PACKS,
  PLANS,
  checkoutPayload,
  deferred,
  installFakeRazorpay,
  makeSubscription,
  planByCode,
  recorder,
} from './helpers';

interface PricingState {
  plans?: SubscriptionPlan[];
  current?: string;
  subscription?: CurrentSubscription;
  packs?: CreditPack[] | 'error';
}

/** Answers the three loads; `state` is read on every request so tests can change it between loads. */
function pricingBackend(state: PricingState = {}) {
  const counts = { plans: 0, me: 0 };
  server.use(
    http.get(`${API}/subscription/plans`, () => {
      counts.plans += 1;
      return ok(state.plans ?? PLANS);
    }),
    http.get(`${API}/subscription/me`, () => {
      counts.me += 1;
      return ok({
        plan: planByCode(state.current ?? 'FREE'),
        subscription: state.subscription ?? makeSubscription({ source: 'system' }),
        credits: { balance: 1 },
      });
    }),
    http.get(`${API}/billing/credit-packs`, () =>
      state.packs === 'error' ? fail(500, 'packs down') : ok(state.packs ?? PACKS)
    )
  );
  return counts;
}

const renderPricing = () => renderWithProviders(<PricingPage />, { path: '/pricing' });

/** The card (plan or pack) that contains the given heading text. */
const cardOf = async (name: string) => {
  const heading = await screen.findByRole('heading', { name, level: 3 });
  const card = heading.closest('.card');
  if (!(card instanceof HTMLElement)) throw new Error(`No card for ${name}`);
  return card;
};

let razorpay: ReturnType<typeof installFakeRazorpay> | null = null;
beforeEach(() => {
  SESSIONS.INDIVIDUAL_USER();
});
afterEach(() => {
  razorpay?.uninstall();
  razorpay = null;
});

describe('PricingPage — catalog and plan marking', () => {
  it('[TC-FE-BILL-015] shows every plan from the API with price, interval, included credits and features', async () => {
    pricingBackend({ current: 'FREE' });
    renderPricing();
    const pro = await cardOf('Pro');
    expect(within(pro).getByText('₹499')).toBeInTheDocument();
    expect(within(pro).getByText('/ month')).toBeInTheDocument();
    expect(within(pro).getByText('10 interview credits included')).toBeInTheDocument();
    expect(within(pro).getByText('Detailed reports')).toBeInTheDocument();
    const free = await cardOf('Free');
    expect(within(free).getByText('Free', { selector: 'span' })).toBeInTheDocument();
    // Singular wording at the boundary of exactly one credit.
    expect(within(free).getByText('1 interview credit included')).toBeInTheDocument();
    const premium = await cardOf('Premium');
    expect(within(premium).getByText('₹1,499')).toBeInTheDocument();
    expect(unhandledApiCalls()).toEqual([]);
  });

  it('[TC-FE-BILL-016] marks the current plan with a badge and a disabled "Current Plan" button; others offer upgrade', async () => {
    pricingBackend({ current: 'PRO', subscription: makeSubscription() });
    renderPricing();
    const pro = await cardOf('Pro');
    expect(within(pro).getByRole('button', { name: 'Current Plan' })).toBeDisabled();
    expect(within(pro).getByText('Current Plan', { selector: 'span' })).toHaveClass('badge');
    expect(within(await cardOf('Premium')).getByRole('button', { name: 'Upgrade to Premium' })).toBeEnabled();
    expect(within(await cardOf('Free')).getByRole('button', { name: 'Downgrade to Free' })).toBeEnabled();
    expect(screen.getAllByRole('button', { name: 'Current Plan' })).toHaveLength(1);
  });

  it('[TC-FE-BILL-017] offers "Downgrade to <plan>" for a cheaper paid plan when on a more expensive one', async () => {
    pricingBackend({ current: 'PREMIUM', subscription: makeSubscription() });
    renderPricing();
    expect(within(await cardOf('Pro')).getByRole('button', { name: 'Downgrade to Pro' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /^Upgrade to/ })).not.toBeInTheDocument();
  });

  it('[TC-FE-BILL-018] shows the scheduled-change banner (role=status) and a disabled "Scheduled" button on the target plan', async () => {
    pricingBackend({
      current: 'PREMIUM',
      subscription: makeSubscription({ pendingPlanCode: 'PRO', pendingPlanEffectiveAt: '2026-12-31T12:00:00.000Z' }),
    });
    renderPricing();
    const banner = await screen.findByText(/Scheduled change: moving to/);
    const status = banner.closest('[role="status"]');
    expect(status).toHaveClass('alert-warning');
    // QA-BL-330 (QA-5 approved readable plan names): the banner names the plan, never its code.
    expect(status).toHaveTextContent('Scheduled change: moving to Pro on December 31, 2026.');
    expect(status).not.toHaveTextContent('PRO');
    expect(within(await cardOf('Pro')).getByRole('button', { name: 'Scheduled' })).toBeDisabled();
  });

  it('[TC-QA5-E3-BILL-330] QA-BL-330: the scheduled-change banner names the plan (server name, catalog name or readable fallback), never the code', async () => {
    pricingBackend({
      current: 'PREMIUM',
      subscription: makeSubscription({ pendingPlanCode: 'PRO', pendingPlanName: 'Pro (legacy)', pendingPlanEffectiveAt: '2026-12-31T12:00:00.000Z' }),
    });
    const first = renderPricing();
    const banner = (await screen.findByText(/Scheduled change: moving to/)).closest('[role="status"]');
    expect(banner).toHaveTextContent('Scheduled change: moving to Pro (legacy) on December 31, 2026.');
    first.unmount();

    pricingBackend({
      current: 'PREMIUM',
      subscription: makeSubscription({ pendingPlanCode: 'TEAM_STARTER', pendingPlanEffectiveAt: '2026-12-31T12:00:00.000Z' }),
    });
    renderPricing();
    const fallback = (await screen.findByText(/Scheduled change: moving to/)).closest('[role="status"]');
    expect(fallback).toHaveTextContent('moving to Team Starter on');
    expect(fallback).not.toHaveTextContent('TEAM_STARTER');
  });

  it('[TC-FE-BILL-019] shows the empty state when the API returns no plans', async () => {
    pricingBackend({ plans: [], packs: [] });
    renderPricing();
    expect(await screen.findByText('No plans are available right now.')).toBeInTheDocument();
    expect(screen.queryByText('Buy Interview Credits')).not.toBeInTheDocument();
  });

  it('[TC-FE-BILL-020] a failed plan load shows the error and "Try Again" reloads successfully', async () => {
    let failPlans = true;
    pricingBackend();
    server.use(
      http.get(`${API}/subscription/plans`, () => (failPlans ? fail(500, 'Plan catalog unavailable') : ok(PLANS)))
    );
    const { user } = renderPricing();
    expect(await screen.findByRole('heading', { name: "Couldn't load plans" })).toBeInTheDocument();
    expect(screen.getByText('Plan catalog unavailable')).toBeInTheDocument();
    failPlans = false;
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await cardOf('Premium')).toBeInTheDocument();
    expect(screen.queryByText("Couldn't load plans")).not.toBeInTheDocument();
  });

  it('[TC-FE-BILL-021] a 429 on the subscription load shows the rate-limit message instead of plans', async () => {
    pricingBackend();
    server.use(
      http.get(`${API}/subscription/me`, () =>
        fail(429, 'Too many requests. Please try again in 30 seconds.', 'RATE_LIMITED', { retryAfterSeconds: 30 })
      )
    );
    renderPricing();
    expect(await screen.findByText('Too many requests. Please try again in 30 seconds.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Pro', level: 3 })).not.toBeInTheDocument();
  });

  it('[TC-FE-BILL-022] a credit-pack load failure does not block plans; the pack section is simply hidden', async () => {
    pricingBackend({ packs: 'error' });
    renderPricing();
    expect(await cardOf('Pro')).toBeInTheDocument();
    expect(screen.queryByText('Buy Interview Credits')).not.toBeInTheDocument();
    expect(screen.queryByText("Couldn't load plans")).not.toBeInTheDocument();
  });

  it('[TC-FE-BILL-023] lists credit packs with price and credit count; "View billing history" navigates', async () => {
    pricingBackend();
    const { user } = renderPricing();
    const pack = await cardOf('Starter Pack');
    expect(within(pack).getByText('₹199')).toBeInTheDocument();
    expect(within(pack).getByText('5 interview credits')).toBeInTheDocument();
    expect(within(await cardOf('Single Credit')).getByText('1 interview credit')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'View billing history' }));
    expect(currentLocation()).toBe('/billing/history');
  });
});

describe('PricingPage — upgrade checkout (fake Razorpay)', () => {
  it('[TC-FE-BILL-024] upgrade creates a checkout, opens the widget with server amounts and prefill, verifies, shows success and reloads', async () => {
    const counts = pricingBackend({ current: 'FREE' });
    const state = { verified: false };
    const { calls, record } = recorder();
    server.use(
      http.post(`${API}/billing/checkout/subscription`, async ({ request }) => {
        await record(request);
        return ok(checkoutPayload({ amountPaise: 49900 }));
      }),
      http.post(`${API}/billing/payments/verify`, async ({ request }) => {
        await record(request);
        state.verified = true;
        return ok({
          paymentOrderId: 'po-1',
          purchaseType: 'subscription',
          status: 'paid',
          plan: { code: 'PRO', name: 'Pro' },
          credits: { balance: 11 },
        });
      })
    );
    razorpay = installFakeRazorpay({ kind: 'success' });
    const { user } = renderPricing();
    await user.click(within(await cardOf('Pro')).getByRole('button', { name: 'Upgrade to Pro' }));
    expect(await screen.findByText('Pro activated successfully.')).toBeInTheDocument();

    const checkout = calls.find((c) => c.path === '/billing/checkout/subscription');
    expect(checkout?.body).toMatchObject({ planCode: 'PRO' });
    const key = (checkout?.body as { idempotencyKey?: string }).idempotencyKey;
    expect(typeof key).toBe('string');
    expect(key?.length).toBeGreaterThan(8);

    expect(razorpay.instances[0]).toMatchObject({
      key: 'rzp_test_qa',
      order_id: 'order_QA1',
      amount: 49900,
      currency: 'INR',
      description: 'Upgrade to Pro',
      prefill: { name: USERS.individual.name, email: USERS.individual.email },
    });
    expect(calls.find((c) => c.path === '/billing/payments/verify')?.body).toEqual({
      paymentOrderId: 'po-1',
      razorpay_order_id: 'order_QA1',
      razorpay_payment_id: 'pay_QA_FAKE',
      razorpay_signature: 'sig_QA_FAKE',
    });
    await waitFor(() => expect(counts.me).toBe(2));
  });

  it('[TC-FE-BILL-025] each upgrade click uses a fresh idempotency key', async () => {
    pricingBackend();
    const { calls, record } = recorder();
    server.use(
      http.post(`${API}/billing/checkout/subscription`, async ({ request }) => {
        await record(request);
        return ok(checkoutPayload());
      })
    );
    razorpay = installFakeRazorpay({ kind: 'dismiss' });
    const { user } = renderPricing();
    const button = within(await cardOf('Pro')).getByRole('button', { name: 'Upgrade to Pro' });
    await user.click(button);
    await waitFor(() => expect(button).toHaveTextContent('Upgrade to Pro'));
    await user.click(button);
    await waitFor(() => expect(calls).toHaveLength(2));
    const keys = calls.map((c) => (c.body as { idempotencyKey: string }).idempotencyKey);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('[TC-FE-BILL-026] dismissing the popup is not a failure: no verify call, no error, button returns to idle', async () => {
    pricingBackend();
    const { calls, record } = recorder();
    server.use(
      http.post(`${API}/billing/checkout/subscription`, () => ok(checkoutPayload())),
      http.post(`${API}/billing/payments/verify`, async ({ request }) => {
        await record(request);
        return ok({});
      })
    );
    razorpay = installFakeRazorpay({ kind: 'dismiss' });
    const { user } = renderPricing();
    const button = within(await cardOf('Pro')).getByRole('button', { name: 'Upgrade to Pro' });
    await user.click(button);
    await waitFor(() => expect(razorpay?.open).toHaveBeenCalled());
    await waitFor(() => expect(button).toHaveTextContent('Upgrade to Pro'));
    expect(button).toBeEnabled();
    expect(calls).toHaveLength(0);
    expect(screen.queryByText(/activated successfully/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Payment could not be completed/)).not.toBeInTheDocument();
  });

  it('[TC-FE-BILL-027] a checkout without provider order/key shows "Payment setup pending" and never opens the widget', async () => {
    pricingBackend();
    server.use(
      http.post(`${API}/billing/checkout/subscription`, () => ok(checkoutPayload({ providerOrderId: undefined, keyId: '' })))
    );
    razorpay = installFakeRazorpay({ kind: 'success' });
    const { user } = renderPricing();
    await user.click(within(await cardOf('Pro')).getByRole('button', { name: 'Upgrade to Pro' }));
    expect(
      await screen.findByText('Payment setup pending — the payment provider is not yet configured for this environment.')
    ).toBeInTheDocument();
    expect(razorpay.open).not.toHaveBeenCalled();
  });

  it('[TC-FE-BILL-028] PAYMENT_PROVIDER_UNAVAILABLE from the server maps to the "Payment setup pending" message', async () => {
    pricingBackend();
    server.use(
      http.post(`${API}/billing/checkout/subscription`, () =>
        fail(503, 'Razorpay keys missing', 'PAYMENT_PROVIDER_UNAVAILABLE')
      )
    );
    const { user } = renderPricing();
    await user.click(within(await cardOf('Pro')).getByRole('button', { name: 'Upgrade to Pro' }));
    expect(await screen.findByText(/Payment setup pending/)).toBeInTheDocument();
    expect(screen.queryByText('Razorpay keys missing')).not.toBeInTheDocument();
  });

  it('[TC-FE-BILL-029] SUBSCRIPTION_ALREADY_ACTIVE maps to "You already have this plan active."', async () => {
    pricingBackend();
    server.use(
      http.post(`${API}/billing/checkout/subscription`, () => fail(409, 'Already active', 'SUBSCRIPTION_ALREADY_ACTIVE'))
    );
    const { user } = renderPricing();
    await user.click(within(await cardOf('Premium')).getByRole('button', { name: 'Upgrade to Premium' }));
    expect(await screen.findByText('You already have this plan active.')).toBeInTheDocument();
  });

  it('[TC-FE-BILL-030] a 429 on checkout shows the server rate-limit message and re-enables the button', async () => {
    pricingBackend();
    server.use(
      http.post(`${API}/billing/checkout/subscription`, () =>
        fail(429, 'Too many checkout attempts. Try again in 60 seconds.', 'RATE_LIMITED', { retryAfterSeconds: 60 })
      )
    );
    razorpay = installFakeRazorpay({ kind: 'success' });
    const { user } = renderPricing();
    const button = within(await cardOf('Pro')).getByRole('button', { name: 'Upgrade to Pro' });
    await user.click(button);
    expect(await screen.findByText('Too many checkout attempts. Try again in 60 seconds.')).toBeInTheDocument();
    expect(button).toBeEnabled();
    expect(razorpay.open).not.toHaveBeenCalled();
  });

  it('[TC-FE-BILL-031] a failed server verification is shown as an error, never as success', async () => {
    pricingBackend();
    server.use(
      http.post(`${API}/billing/checkout/subscription`, () => ok(checkoutPayload())),
      http.post(`${API}/billing/payments/verify`, () => fail(400, 'Payment signature verification failed', 'PAYMENT_VERIFICATION_FAILED'))
    );
    razorpay = installFakeRazorpay({ kind: 'success' });
    const { user } = renderPricing();
    await user.click(within(await cardOf('Pro')).getByRole('button', { name: 'Upgrade to Pro' }));
    expect(await screen.findByText('Payment signature verification failed')).toBeInTheDocument();
    expect(screen.queryByText(/activated successfully/)).not.toBeInTheDocument();
  });

  it('[TC-FE-BILL-032] while a checkout is pending the button shows "Processing..." and is disabled (no double submit)', async () => {
    pricingBackend();
    const gate = deferred();
    const { calls, record } = recorder();
    server.use(
      http.post(`${API}/billing/checkout/subscription`, async ({ request }) => {
        await record(request);
        await gate.promise;
        return ok(checkoutPayload());
      })
    );
    razorpay = installFakeRazorpay({ kind: 'dismiss' });
    const { user } = renderPricing();
    const button = within(await cardOf('Pro')).getByRole('button', { name: 'Upgrade to Pro' });
    await user.click(button);
    expect(button).toHaveTextContent('Processing...');
    expect(button).toBeDisabled();
    await user.click(button);
    gate.resolve();
    await waitFor(() => expect(button).toHaveTextContent('Upgrade to Pro'));
    expect(calls).toHaveLength(1);
  });

  it('[TC-FE-BILL-033] buying a credit pack checks out the pack code and reports the new balance from the server', async () => {
    pricingBackend();
    const { calls, record } = recorder();
    server.use(
      http.post(`${API}/billing/checkout/credit-pack`, async ({ request }) => {
        await record(request);
        return ok(checkoutPayload({ purchaseType: 'credit_pack', planCode: undefined, creditPackCode: 'PACK_5', amountPaise: 19900 }));
      }),
      http.post(`${API}/billing/payments/verify`, () =>
        ok({ paymentOrderId: 'po-1', purchaseType: 'credit_pack', status: 'paid', credits: { balance: 6 } })
      )
    );
    razorpay = installFakeRazorpay({ kind: 'success' });
    const { user } = renderPricing();
    await user.click(within(await cardOf('Starter Pack')).getByRole('button', { name: 'Buy Now' }));
    expect(await screen.findByText('Interview credits added. New balance: 6.')).toBeInTheDocument();
    expect(calls[0].body).toMatchObject({ creditPackCode: 'PACK_5' });
    expect(razorpay.instances[0]).toMatchObject({ amount: 19900, description: 'Starter Pack' });
  });
});

describe('PricingPage — downgrades', () => {
  it('[TC-FE-BILL-034] "Downgrade to Free" schedules the downgrade, shows the confirmation message and reloads the banner', async () => {
    const state: PricingState = { current: 'PRO', subscription: makeSubscription() };
    pricingBackend(state);
    const { calls, record } = recorder();
    server.use(
      http.post(`${API}/billing/subscription/downgrade`, async ({ request }) => {
        await record(request);
        state.subscription = makeSubscription({ pendingPlanCode: 'FREE', pendingPlanEffectiveAt: '2026-12-31T12:00:00.000Z' });
        return ok({ status: 'active', planCode: 'PRO', pendingPlanCode: 'FREE', cancelAtPeriodEnd: false, autoRenew: true });
      })
    );
    const { user } = renderPricing();
    await user.click(within(await cardOf('Free')).getByRole('button', { name: 'Downgrade to Free' }));
    expect(
      await screen.findByText('Downgrade scheduled. Your current plan stays active until the end of this billing period.')
    ).toBeInTheDocument();
    expect(calls[0].body).toEqual({ planCode: 'FREE' });
    // QA-BL-330: the plan name from the catalog, not the code.
    expect(await screen.findByText(/Scheduled change: moving to/)).toHaveTextContent('moving to Free on');
    expect(within(await cardOf('Free')).getByRole('button', { name: 'Scheduled' })).toBeDisabled();
  });

  it('[TC-FE-BILL-035] a failed downgrade shows the server error', async () => {
    pricingBackend({ current: 'PREMIUM', subscription: makeSubscription() });
    server.use(http.post(`${API}/billing/subscription/downgrade`, () => fail(409, 'A plan change is already scheduled')));
    const { user } = renderPricing();
    await user.click(within(await cardOf('Pro')).getByRole('button', { name: 'Downgrade to Pro' }));
    expect(await screen.findByText('A plan change is already scheduled')).toBeInTheDocument();
  });

  it('[TC-FE-BILL-036] "Cancel Scheduled Change" posts the cancel, shows "Scheduled downgrade cancelled." and removes the banner', async () => {
    const state: PricingState = {
      current: 'PREMIUM',
      subscription: makeSubscription({ pendingPlanCode: 'PRO', pendingPlanEffectiveAt: '2026-12-31T12:00:00.000Z' }),
    };
    pricingBackend(state);
    const gate = deferred();
    server.use(
      http.post(`${API}/billing/subscription/downgrade/cancel`, async () => {
        await gate.promise;
        state.subscription = makeSubscription();
        return ok({ status: 'active', planCode: 'PREMIUM', cancelAtPeriodEnd: false, autoRenew: true });
      })
    );
    const { user } = renderPricing();
    const cancel = await screen.findByRole('button', { name: 'Cancel Scheduled Change' });
    await user.click(cancel);
    expect(cancel).toHaveTextContent('Cancelling...');
    expect(cancel).toBeDisabled();
    gate.resolve();
    expect(await screen.findByText('Scheduled downgrade cancelled.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/Scheduled change: moving to/)).not.toBeInTheDocument());
  });

  it('[TC-FE-BILL-037] a failed cancel of a scheduled change shows the server error and keeps the banner', async () => {
    pricingBackend({
      current: 'PREMIUM',
      subscription: makeSubscription({ pendingPlanCode: 'PRO', pendingPlanEffectiveAt: '2026-12-31T12:00:00.000Z' }),
    });
    server.use(http.post(`${API}/billing/subscription/downgrade/cancel`, () => fail(409, 'No downgrade is scheduled')));
    const { user } = renderPricing();
    await user.click(await screen.findByRole('button', { name: 'Cancel Scheduled Change' }));
    expect(await screen.findByText('No downgrade is scheduled')).toBeInTheDocument();
    expect(screen.getByText(/Scheduled change: moving to/)).toBeInTheDocument();
  });
});
