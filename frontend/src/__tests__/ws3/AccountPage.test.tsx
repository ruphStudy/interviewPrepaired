/**
 * AccountPage — plan + subscription status, credit balance, warnings
 * (past_due, cancelAtPeriodEnd, pendingPlanCode), cancel/resume renewal,
 * recent credit activity and navigation links.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import AccountPage from '../../pages/AccountPage';
import { renderWithProviders, currentLocation } from '../../test/render';
import { API, SESSIONS, fail, ok, server } from '../../test/fakeBackend';
import type { CreditTransaction, CurrentSubscription } from '../../api/subscriptionApi';
import { deferred, makeSubscription, planByCode, recorder, tx } from './helpers';

interface AccountState {
  plan?: string;
  subscription?: CurrentSubscription;
  balance?: number;
  recent?: CreditTransaction[];
}

function accountBackend(state: AccountState = {}) {
  const counts = { me: 0 };
  server.use(
    http.get(`${API}/subscription/me`, () => {
      counts.me += 1;
      return ok({
        plan: planByCode(state.plan ?? 'PRO'),
        subscription: state.subscription ?? makeSubscription(),
        credits: { balance: state.balance ?? 7 },
      });
    }),
    http.get(`${API}/subscription/credits`, () =>
      ok({ balance: state.balance ?? 7, recentTransactions: state.recent ?? [] })
    )
  );
  return counts;
}

const renderAccount = () => renderWithProviders(<AccountPage />, { path: '/account' });
const statusAlerts = () => screen.queryAllByRole('status').filter((el) => el.classList.contains('alert-warning'));

beforeEach(() => {
  SESSIONS.INDIVIDUAL_USER();
});

describe('AccountPage', () => {
  it('[TC-FE-ACCT-001] shows plan name, status badge, period end, start date, renewal mode and remaining credits', async () => {
    accountBackend({ balance: 7 });
    renderAccount();
    expect(await screen.findByRole('heading', { name: 'Pro Plan' })).toBeInTheDocument();
    expect(screen.getByText('active')).toHaveClass('badge-success');
    expect(screen.getByText('Current period ends').nextElementSibling).toHaveTextContent('December 31, 2026');
    expect(screen.getByText('Started').nextElementSibling).toHaveTextContent('November 1, 2026');
    expect(screen.getByText('Manual — renew from Pricing before your period ends')).toBeInTheDocument();
    expect(screen.getByText('Cancellation scheduled').nextElementSibling).toHaveTextContent('No');
    expect(screen.getByText('Remaining Credits').nextElementSibling).toHaveTextContent('7');
    expect(screen.getByText('10 interview credits included with your plan.')).toBeInTheDocument();
    expect(statusAlerts()).toHaveLength(0);
  });

  it('[TC-FE-ACCT-002] a free plan shows "Not applicable" renewal and no cancel/resume controls', async () => {
    accountBackend({ plan: 'FREE', subscription: makeSubscription({ source: 'system', currentPeriodEnd: undefined }), balance: 0 });
    renderAccount();
    expect(await screen.findByRole('heading', { name: 'Free Plan' })).toBeInTheDocument();
    expect(screen.getByText('Not applicable')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel at Period End' })).not.toBeInTheDocument();
    expect(screen.queryByText('Cancellation scheduled')).not.toBeInTheDocument();
    expect(screen.getByText('Remaining Credits').nextElementSibling).toHaveTextContent('0');
    expect(screen.getByText('1 interview credit included with your plan.')).toBeInTheDocument();
  });

  it('[TC-FE-ACCT-003] past_due shows a warning badge and a role=status alert-warning about the unconfirmed payment', async () => {
    accountBackend({ subscription: makeSubscription({ status: 'past_due' }) });
    renderAccount();
    const warning = await screen.findByText(/We couldn't confirm your last payment/);
    expect(warning.closest('[role="status"]')).toHaveClass('alert', 'alert-warning');
    expect(screen.getByText('past due')).toHaveClass('badge-warning');
    // A past-due paid plan can still schedule cancellation.
    expect(screen.getByRole('button', { name: 'Cancel at Period End' })).toBeEnabled();
  });

  it('[TC-FE-ACCT-004] cancelAtPeriodEnd shows "remains active until" warning, renewal "Off", and offers Resume Renewal', async () => {
    accountBackend({ subscription: makeSubscription({ cancelAtPeriodEnd: true, autoRenew: false }) });
    renderAccount();
    const warning = await screen.findByText(/Your plan remains active until/);
    expect(warning).toHaveTextContent('Your plan remains active until December 31, 2026.');
    expect(warning.closest('[role="status"]')).toHaveClass('alert-warning');
    expect(screen.getByText('Off — plan ends at period close')).toBeInTheDocument();
    expect(screen.getByText('Cancellation scheduled').nextElementSibling).toHaveTextContent('Yes');
    expect(screen.getByRole('button', { name: 'Resume Renewal' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Cancel at Period End' })).not.toBeInTheDocument();
  });

  it('[TC-FE-ACCT-005] a pending plan change shows "Scheduled to move to" (only when not cancelling)', async () => {
    accountBackend({
      plan: 'PREMIUM',
      subscription: makeSubscription({ pendingPlanCode: 'PRO', pendingPlanEffectiveAt: '2026-12-31T12:00:00.000Z' }),
    });
    renderAccount();
    const warning = await screen.findByText(/Scheduled to move to/);
    // QA-5 (QA-BL-284): the plan is named, never shown as its code; with no server name the readable fallback is used.
    expect(warning).toHaveTextContent('Scheduled to move to Pro on December 31, 2026.');
    expect(warning.closest('[role="status"]')).toHaveClass('alert-warning');
  });

  it('[TC-QA5A-EMP-075] QA-BL-284: the scheduled plan change uses the plan name the backend returns', async () => {
    accountBackend({
      plan: 'PREMIUM',
      subscription: makeSubscription({ pendingPlanCode: 'BASIC', pendingPlanName: 'Basic Plus', pendingPlanEffectiveAt: '2026-12-31T12:00:00.000Z' }),
    });
    renderAccount();
    const warning = await screen.findByText(/Scheduled to move to/);
    expect(warning).toHaveTextContent('Scheduled to move to Basic Plus on December 31, 2026.');
    expect(warning).not.toHaveTextContent('BASIC');
  });

  it('[TC-FE-ACCT-006] with both a pending plan and cancelAtPeriodEnd only the cancellation warning shows', async () => {
    accountBackend({
      plan: 'PREMIUM',
      subscription: makeSubscription({ cancelAtPeriodEnd: true, pendingPlanCode: 'PRO', pendingPlanEffectiveAt: '2026-12-31T12:00:00.000Z' }),
    });
    renderAccount();
    expect(await screen.findByText(/Your plan remains active until/)).toBeInTheDocument();
    expect(screen.queryByText(/Scheduled to move to/)).not.toBeInTheDocument();
    expect(statusAlerts()).toHaveLength(1);
  });

  it('[TC-FE-ACCT-007] an expired subscription shows "Ended on", the expired notice, and no cancel/resume actions', async () => {
    accountBackend({ subscription: makeSubscription({ status: 'expired', cancelAtPeriodEnd: true }) });
    renderAccount();
    expect(await screen.findByText('Subscription expired.')).toBeInTheDocument();
    expect(screen.getByText('Ended on')).toBeInTheDocument();
    expect(screen.getByText('expired')).toHaveClass('badge-neutral');
    expect(screen.queryByText(/Your plan remains active until/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Resume Renewal|Cancel at Period End/ })).not.toBeInTheDocument();
  });

  it('[TC-FE-ACCT-008] "Cancel at Period End" posts the cancellation, disables while pending, then reloads to the cancelling state', async () => {
    const state: AccountState = {};
    const counts = accountBackend(state);
    const gate = deferred();
    const { calls, record } = recorder();
    server.use(
      http.post(`${API}/subscription/me/cancel-at-period-end`, async ({ request }) => {
        await record(request);
        await gate.promise;
        state.subscription = makeSubscription({ cancelAtPeriodEnd: true, autoRenew: false });
        return ok({ status: 'active', cancelAtPeriodEnd: true, autoRenew: false });
      })
    );
    const { user } = renderAccount();
    const button = await screen.findByRole('button', { name: 'Cancel at Period End' });
    await user.click(button);
    expect(button).toHaveTextContent('Cancelling...');
    expect(button).toBeDisabled();
    gate.resolve();
    expect(await screen.findByRole('button', { name: 'Resume Renewal' })).toBeInTheDocument();
    expect(calls).toHaveLength(1);
    expect(counts.me).toBe(2);
  });

  it('[TC-FE-ACCT-009] a failed cancellation shows the server error inline and keeps the page', async () => {
    accountBackend();
    server.use(http.post(`${API}/subscription/me/cancel-at-period-end`, () => fail(409, 'Subscription cannot be cancelled now')));
    const { user } = renderAccount();
    await user.click(await screen.findByRole('button', { name: 'Cancel at Period End' }));
    expect(await screen.findByText('Subscription cannot be cancelled now')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel at Period End' })).toBeEnabled();
  });

  it('[TC-FE-ACCT-010] "Resume Renewal" posts resume and returns to the normal renewing state', async () => {
    const state: AccountState = { subscription: makeSubscription({ cancelAtPeriodEnd: true, autoRenew: false }) };
    accountBackend(state);
    server.use(
      http.post(`${API}/subscription/me/resume-renewal`, () => {
        state.subscription = makeSubscription();
        return ok({ status: 'active', cancelAtPeriodEnd: false, autoRenew: true });
      })
    );
    const { user } = renderAccount();
    await user.click(await screen.findByRole('button', { name: 'Resume Renewal' }));
    expect(await screen.findByRole('button', { name: 'Cancel at Period End' })).toBeInTheDocument();
    expect(screen.queryByText(/Your plan remains active until/)).not.toBeInTheDocument();
  });

  it('[TC-FE-ACCT-011] a failed resume shows the server error', async () => {
    accountBackend({ subscription: makeSubscription({ cancelAtPeriodEnd: true }) });
    server.use(http.post(`${API}/subscription/me/resume-renewal`, () => fail(400, 'Period already ended')));
    const { user } = renderAccount();
    await user.click(await screen.findByRole('button', { name: 'Resume Renewal' }));
    expect(await screen.findByText('Period already ended')).toBeInTheDocument();
  });

  it('[TC-FE-ACCT-012] lists recent credit activity with signs, falls back to the humanised type, and shows the empty state', async () => {
    accountBackend({
      recent: [
        tx({ type: 'PLAN_GRANT', amount: 10, description: 'Pro plan credits' }),
        tx({ type: 'CONSUME', amount: -1, description: undefined, createdAt: '2026-12-03T12:00:00.000Z' }),
      ],
    });
    renderAccount();
    const granted = await screen.findByText('Pro plan credits');
    const grantRow = granted.closest('.flex.items-center') as HTMLElement;
    expect(within(grantRow).getByText('+10')).toBeInTheDocument();
    const consumed = screen.getByText('consume');
    const consumeRow = consumed.closest('.flex.items-center') as HTMLElement;
    expect(within(consumeRow).getByText('-1')).toBeInTheDocument();
    expect(within(consumeRow).getByText('December 3, 2026')).toBeInTheDocument();
  });

  it('[TC-FE-ACCT-013] with no transactions shows "No credit activity yet."', async () => {
    accountBackend({ recent: [] });
    renderAccount();
    expect(await screen.findByText('No credit activity yet.')).toBeInTheDocument();
  });

  it('[TC-FE-ACCT-014] links go to Pricing, Billing History and Credit History', async () => {
    accountBackend();
    const { user } = renderAccount();
    await user.click(await screen.findByRole('button', { name: 'Buy Credits' }));
    expect(currentLocation()).toBe('/pricing');
  });

  it('[TC-FE-ACCT-015] "View Billing History" and "View Credit History" navigate to their pages', async () => {
    accountBackend();
    const { user, unmount } = renderAccount();
    await user.click(await screen.findByRole('button', { name: 'View Billing History' }));
    expect(currentLocation()).toBe('/billing/history');
    unmount();
    accountBackend();
    const second = renderAccount();
    await second.user.click(await screen.findByRole('button', { name: 'View Credit History' }));
    expect(currentLocation()).toBe('/account/credits');
  });

  it('[TC-FE-ACCT-016] a load failure (either request) shows the error card and "Try Again" recovers', async () => {
    let failCredits = true;
    accountBackend();
    server.use(
      http.get(`${API}/subscription/credits`, () =>
        failCredits ? fail(500, 'Credit ledger unavailable') : ok({ balance: 3, recentTransactions: [] })
      )
    );
    const { user } = renderAccount();
    expect(await screen.findByRole('heading', { name: "Couldn't load your account" })).toBeInTheDocument();
    expect(screen.getByText('Credit ledger unavailable')).toBeInTheDocument();
    failCredits = false;
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByRole('heading', { name: 'Pro Plan' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Remaining Credits').nextElementSibling).toHaveTextContent('3'));
  });

  it('[TC-FE-ACCT-017] shows a loading state until both requests resolve', async () => {
    accountBackend();
    const gate = deferred();
    server.use(
      http.get(`${API}/subscription/credits`, async () => {
        await gate.promise;
        return ok({ balance: 2, recentTransactions: [] });
      })
    );
    renderAccount();
    expect(await screen.findByText('Loading your account...')).toBeInTheDocument();
    gate.resolve();
    expect(await screen.findByRole('heading', { name: 'Pro Plan' })).toBeInTheDocument();
    expect(screen.queryByText('Loading your account...')).not.toBeInTheDocument();
  });
});
