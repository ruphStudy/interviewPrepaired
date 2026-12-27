// QA-BL-157: on Pricing, a checkout in progress only disables its own button. Clicking another plan
// (or a credit pack) meanwhile starts a second checkout, and because the page tracks a single
// "processing" code, the first plan's button re-enables while its checkout is still in flight, so the
// same plan can be submitted twice.
import { afterEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import PricingPage from '../../pages/PricingPage';
import { renderWithProviders } from '../../test/render';
import { API, SESSIONS, ok, server } from '../../test/fakeBackend';
import { PACKS, PLANS, checkoutPayload, deferred, installFakeRazorpay, makeSubscription, planByCode, recorder } from '../ws3/helpers';

let fake: ReturnType<typeof installFakeRazorpay> | null = null;
afterEach(() => fake?.uninstall());

describe('QA-BL-157 concurrent checkouts on Pricing', () => {
  it('[TC-FE-BILL-055] while one checkout is pending no second checkout can start and the first button stays disabled', async () => {
    SESSIONS.INDIVIDUAL_USER();
    const gate = deferred();
    const checkouts = recorder();
    server.use(
      http.get(`${API}/subscription/plans`, () => ok(PLANS)),
      http.get(`${API}/subscription/me`, () => ok({ plan: planByCode('FREE'), subscription: makeSubscription({ source: 'system' }), credits: { balance: 1 } })),
      http.get(`${API}/billing/credit-packs`, () => ok(PACKS)),
      http.post(`${API}/billing/checkout/*`, async ({ request }) => {
        await checkouts.record(request);
        await gate.promise;
        return ok(checkoutPayload());
      })
    );
    fake = installFakeRazorpay({ kind: 'dismiss' });
    const { user } = renderWithProviders(<PricingPage />, { path: '/pricing' });
    const card = async (name: string) => (await screen.findByRole('heading', { name, level: 3 })).closest('.card') as HTMLElement;
    const pro = within(await card('Pro')).getByRole('button', { name: 'Upgrade to Pro' });
    await user.click(pro);
    await waitFor(() => expect(checkouts.calls).toHaveLength(1));
    await user.click(within(await card('Premium')).getByRole('button', { name: /Upgrade to Premium|Processing/ }));
    await user.click(within(await card('Starter Pack')).getByRole('button', { name: /Buy Now|Processing/ }));
    expect(pro).toBeDisabled();
    expect(checkouts.calls).toHaveLength(1);
    gate.resolve();
  });
});
