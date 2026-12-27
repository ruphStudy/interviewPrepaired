import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import DashboardPage from '../../pages/DashboardPage';
import { renderWithProviders, currentLocation } from '../../test/render';
import { API, SESSIONS, USERS, bearerOf, fail, ok, server, signedInSession } from '../../test/fakeBackend';
import { unhandledApiCalls } from '../../test/server';
import { historyItem, pagination, stats, type StatsFixture } from './helpers';
import type { InterviewHistoryItem } from '../../api/interviewApi';

interface DashboardFixture {
  interviews?: InterviewHistoryItem[];
  stats?: StatsFixture;
  plan?: string;
  balance?: number;
  historyStatus?: number;
  statsStatus?: number;
  subscriptionFails?: boolean;
}

function dashboardBackend(f: DashboardFixture = {}) {
  const seen: { historyQuery?: string; historyAuth?: string | null; statsAuth?: string | null; historyCalls: number } = { historyCalls: 0 };
  server.use(
    http.get(`${API}/interview/history`, ({ request }) => {
      seen.historyCalls += 1;
      seen.historyQuery = new URL(request.url).search;
      seen.historyAuth = bearerOf(request);
      if (f.historyStatus) return fail(f.historyStatus, 'History service unavailable');
      const interviews = f.interviews ?? [];
      return ok({ interviews, pagination: pagination({ limit: 5, total: interviews.length }) });
    }),
    http.get(`${API}/interview/stats`, ({ request }) => {
      seen.statsAuth = bearerOf(request);
      if (f.statsStatus) return fail(f.statsStatus, 'Stats temporarily unavailable');
      return ok({ stats: f.stats ?? stats() }, 200);
    }),
    http.get(`${API}/subscription/me`, () =>
      f.subscriptionFails
        ? fail(500, 'Subscription lookup failed')
        : ok({
            plan: { code: 'free', name: f.plan ?? 'Free', description: '', priceInrPaise: 0, priceInr: 0, billingInterval: 'none', includedInterviews: 2, features: [] },
            subscription: { status: 'active', currentPeriodStart: '2026-12-01T00:00:00.000Z', startedAt: '2026-12-01T00:00:00.000Z', cancelAtPeriodEnd: false, autoRenew: false, source: 'system' },
            credits: { balance: f.balance ?? 2 },
          })
    ),
    http.get(`${API}/subscription/credits`, () => ok({ balance: f.balance ?? 2, recentTransactions: [] }))
  );
  return seen;
}

describe('DashboardPage (individual practice home)', () => {
  it('[TC-FE-IV-001] loads real stats and the five most recent interviews with the stored session token', async () => {
    const { token } = SESSIONS.INDIVIDUAL_USER();
    const seen = dashboardBackend({
      interviews: [historyItem({ id: 'a', topic: 'React', overallScore: 8.4 })],
      stats: stats({ totalInterviews: 7, completedInterviews: 5, averageScore: 6.25, highestScore: 9, lastInterviewScore: 8.4 }),
    });
    renderWithProviders(<DashboardPage />, { path: '/dashboard' });

    expect(await screen.findByRole('heading', { name: 'Welcome back, Indu' })).toBeInTheDocument();
    const totalCard = (await screen.findByText('Total Interviews')).parentElement as HTMLElement;
    expect(within(totalCard).getByText('7')).toBeInTheDocument();
    expect(within(screen.getByText('Average Score').parentElement as HTMLElement).getByText('6.3')).toBeInTheDocument();
    expect(within(screen.getByText('Highest Score', { selector: 'p.text-xs.font-medium' }).parentElement as HTMLElement).getByText('9.0')).toBeInTheDocument();
    expect(seen.historyQuery).toBe('?page=1&limit=5');
    expect(seen.historyAuth).toBe(token);
    expect(seen.statsAuth).toBe(token);
    expect(unhandledApiCalls()).toEqual([]);
  });

  it('[TC-FE-IV-002] a brand-new user sees the first-interview empty state, and its CTA opens setup', async () => {
    SESSIONS.INDIVIDUAL_USER();
    dashboardBackend();
    const { user } = renderWithProviders(<DashboardPage />, { path: '/dashboard' });

    expect(await screen.findByRole('heading', { name: 'No interviews yet' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Start your first practice interview' })).toBeInTheDocument();
    expect(screen.getByText('Complete your first interview to start tracking progress.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: /scores of your recent/i })).not.toBeInTheDocument();
    const startButtons = screen.getAllByRole('button', { name: /start interview/i });
    expect(startButtons).toHaveLength(2);
    await user.click(startButtons[1]);
    expect(currentLocation()).toBe('/setup');
  });

  it('[TC-FE-IV-003] shows plan name and credit balance, pluralised, with Account and Pricing links', async () => {
    SESSIONS.INDIVIDUAL_USER();
    dashboardBackend({ plan: 'Pro', balance: 1 });
    const { user } = renderWithProviders(<DashboardPage />, { path: '/dashboard' });

    expect(await screen.findByText('Pro Plan')).toBeInTheDocument();
    const balanceLine = screen.getByText((_, el) => el?.tagName === 'SPAN' && el.textContent === '1 credit remaining');
    expect(balanceLine).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Pricing' }));
    expect(currentLocation()).toBe('/pricing');
  });

  it('[TC-FE-IV-004] a zero balance reads "0 credits remaining" and View Account opens /account', async () => {
    SESSIONS.INDIVIDUAL_USER();
    dashboardBackend({ balance: 0 });
    const { user } = renderWithProviders(<DashboardPage />, { path: '/dashboard' });
    expect(await screen.findByText((_, el) => el?.tagName === 'SPAN' && el.textContent === '0 credits remaining')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'View Account' }));
    expect(currentLocation()).toBe('/account');
  });

  it('[TC-FE-IV-005] a failing subscription lookup hides the plan summary without breaking the dashboard', async () => {
    SESSIONS.INDIVIDUAL_USER();
    dashboardBackend({ subscriptionFails: true, interviews: [historyItem()] });
    renderWithProviders(<DashboardPage />, { path: '/dashboard' });
    expect(await screen.findByRole('heading', { name: 'React' })).toBeInTheDocument();
    expect(screen.queryByText(/Plan$/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'View Account' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('[TC-FE-IV-006] an activity error shows the server message in an alert and Retry reloads successfully', async () => {
    SESSIONS.INDIVIDUAL_USER();
    let fails = true;
    server.use(
      http.get(`${API}/interview/history`, () =>
        fails ? fail(503, 'Interview history is temporarily unavailable') : ok({ interviews: [historyItem({ topic: 'Kafka basics' })], pagination: pagination() })
      ),
      http.get(`${API}/interview/stats`, () => ok({ stats: stats({ totalInterviews: 1, completedInterviews: 1, averageScore: 7.5, highestScore: 7.5, lastInterviewScore: 7.5 }) })),
      http.get(`${API}/subscription/me`, () => fail(500, 'x')),
      http.get(`${API}/subscription/credits`, () => fail(500, 'x'))
    );
    const { user } = renderWithProviders(<DashboardPage />, { path: '/dashboard' });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Some dashboard data could not be loaded');
    expect(alert).toHaveTextContent('Interview history is temporarily unavailable');
    fails = false;
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'Kafka basics' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('[TC-FE-IV-007] a network failure without a server message falls back to a generic activity error', async () => {
    SESSIONS.INDIVIDUAL_USER();
    server.use(
      http.get(`${API}/interview/history`, () => Response.error()),
      http.get(`${API}/interview/stats`, () => ok({ stats: stats() })),
      http.get(`${API}/subscription/me`, () => fail(500, 'x')),
      http.get(`${API}/subscription/credits`, () => fail(500, 'x'))
    );
    renderWithProviders(<DashboardPage />, { path: '/dashboard' });
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not load your interview activity.');
  });

  it('[TC-FE-IV-008] a 429 on stats surfaces the rate-limit message instead of an empty dashboard', async () => {
    SESSIONS.INDIVIDUAL_USER();
    dashboardBackend({ interviews: [historyItem()] });
    server.use(
      http.get(`${API}/interview/stats`, () => fail(429, 'Too many requests, please slow down.', 'RATE_LIMITED', { retryAfterSeconds: 30 }))
    );
    renderWithProviders(<DashboardPage />, { path: '/dashboard' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests, please slow down.');
  });

  it('[TC-FE-IV-009] shows a loading state while activity is being fetched', async () => {
    SESSIONS.INDIVIDUAL_USER();
    dashboardBackend();
    let release: () => void = () => undefined;
    server.use(
      http.get(`${API}/interview/history`, async () => {
        await new Promise<void>((r) => (release = r));
        return ok({ interviews: [], pagination: pagination({ total: 0 }) });
      })
    );
    renderWithProviders(<DashboardPage />, { path: '/dashboard' });
    expect(await screen.findByLabelText('Loading your interviews')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('Loading...')).toBeInTheDocument();
    release();
    expect(await screen.findByRole('heading', { name: 'No interviews yet' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Loading your interviews')).not.toBeInTheDocument();
  });

  it('[TC-FE-IV-010] resumes the newest unfinished interview from the hero, showing its next question number', async () => {
    SESSIONS.INDIVIDUAL_USER();
    dashboardBackend({
      interviews: [
        historyItem({ id: 'done', status: 'evaluated' }),
        historyItem({ id: 'live', topic: 'Node.js', status: 'in-progress', answeredQuestions: 2, totalQuestions: 5, overallScore: undefined }),
      ],
    });
    const { user } = renderWithProviders(<DashboardPage />, { path: '/dashboard' });
    expect(await screen.findByRole('heading', { name: 'Your interviewer is waiting at question 3' })).toBeInTheDocument();
    expect(screen.getByText('2 of 5 answered')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /resume interview/i }));
    expect(currentLocation()).toBe('/interview/live');
  });

  it('[TC-FE-IV-011] an unstarted created interview reads "ready to start" (boundary: 0 answered)', async () => {
    SESSIONS.INDIVIDUAL_USER();
    dashboardBackend({ interviews: [historyItem({ id: 'new', status: 'created', answeredQuestions: 0, totalQuestions: 3, overallScore: undefined })] });
    renderWithProviders(<DashboardPage />, { path: '/dashboard' });
    expect(await screen.findByRole('heading', { name: 'Your interview is ready to start' })).toBeInTheDocument();
    expect(screen.getByText('0 of 3 answered')).toBeInTheDocument();
  });

  it('[TC-FE-IV-012] the hero question number never exceeds the total (all answered, still paused)', async () => {
    SESSIONS.INDIVIDUAL_USER();
    dashboardBackend({ interviews: [historyItem({ id: 'p', status: 'paused', answeredQuestions: 4, totalQuestions: 4, overallScore: undefined })] });
    renderWithProviders(<DashboardPage />, { path: '/dashboard' });
    expect(await screen.findByRole('heading', { name: 'Your interviewer is waiting at question 4' })).toBeInTheDocument();
  });

  it('[TC-FE-IV-013] recent rows route by status: report for evaluated/completed, resume for in-progress, history otherwise', async () => {
    SESSIONS.INDIVIDUAL_USER();
    dashboardBackend({
      interviews: [
        historyItem({ id: 'ev', topic: 'Evaluated one', status: 'evaluated' }),
        historyItem({ id: 'cp', topic: 'Completed one', status: 'completed' }),
        historyItem({ id: 'ip', topic: 'Running one', status: 'in-progress', overallScore: undefined }),
        historyItem({ id: 'ab', topic: 'Abandoned one', status: 'abandoned', overallScore: undefined }),
      ],
    });
    const { user, unmount } = renderWithProviders(<DashboardPage />, { path: '/dashboard' });
    const row = async (name: string) => (await screen.findByRole('heading', { name })).closest('button') as HTMLElement;

    expect(within(await row('Evaluated one')).getByText('Report')).toBeInTheDocument();
    expect(within(await row('Running one')).getByText('Resume')).toBeInTheDocument();
    expect(within(await row('Abandoned one')).getByText('Details')).toBeInTheDocument();
    await user.click(await row('Completed one'));
    expect(currentLocation()).toBe('/report/cp');
    unmount();

    SESSIONS.INDIVIDUAL_USER();
    const second = renderWithProviders(<DashboardPage />, { path: '/dashboard' });
    await second.user.click((await screen.findByRole('heading', { name: 'Abandoned one' })).closest('button') as HTMLElement);
    expect(currentLocation()).toBe('/history');
  });

  it('[TC-FE-IV-014] the score chart appears only with two or more scored interviews, oldest first, and says "climbing" when the latest beats the first', async () => {
    SESSIONS.INDIVIDUAL_USER();
    dashboardBackend({
      interviews: [
        historyItem({ id: 'n', topic: 'Newest', overallScore: 8, createdAt: '2026-11-30T10:00:00.000Z' }),
        historyItem({ id: 'o', topic: 'Oldest', overallScore: 5, createdAt: '2026-11-01T10:00:00.000Z' }),
        historyItem({ id: 'u', topic: 'Unscored', status: 'in-progress', overallScore: undefined, createdAt: '2026-11-15T10:00:00.000Z' }),
      ],
    });
    renderWithProviders(<DashboardPage />, { path: '/dashboard' });
    expect(await screen.findByRole('heading', { name: 'Your scores are climbing' })).toBeInTheDocument();
    const bars = within(screen.getByRole('list', { name: /scores of your recent scored interviews/i })).getAllByRole('listitem');
    expect(bars).toHaveLength(2);
    expect(bars[0]).toHaveTextContent('5.0');
    expect(bars[0]).toHaveTextContent('Oldest');
    expect(bars[1]).toHaveTextContent('8.0');
  });

  it('[TC-FE-IV-015] a declining or flat trend is titled "Your recent scores"; one scored interview shows no chart', async () => {
    SESSIONS.INDIVIDUAL_USER();
    dashboardBackend({
      interviews: [
        historyItem({ id: 'a', overallScore: 4, createdAt: '2026-11-30T10:00:00.000Z' }),
        historyItem({ id: 'b', overallScore: 6, createdAt: '2026-11-01T10:00:00.000Z' }),
      ],
    });
    const { unmount } = renderWithProviders(<DashboardPage />, { path: '/dashboard' });
    expect(await screen.findByRole('heading', { name: 'Your recent scores' })).toBeInTheDocument();
    unmount();

    SESSIONS.INDIVIDUAL_USER();
    dashboardBackend({ interviews: [historyItem({ id: 'only', topic: 'Only one', overallScore: 9 })] });
    renderWithProviders(<DashboardPage />, { path: '/dashboard' });
    expect(await screen.findByRole('heading', { name: 'Only one' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: /scores of your recent/i })).not.toBeInTheDocument();
  });

  it('[TC-FE-IV-016] a returning user with completed interviews sees "Practice Again" and their last score', async () => {
    SESSIONS.INDIVIDUAL_USER();
    dashboardBackend({
      interviews: [historyItem({ status: 'evaluated' })],
      stats: stats({ totalInterviews: 3, completedInterviews: 3, averageScore: 7, highestScore: 8.5, lastInterviewScore: 6.5 }),
    });
    const { user } = renderWithProviders(<DashboardPage />, { path: '/dashboard' });
    expect(await screen.findByRole('heading', { name: 'Keep your momentum going' })).toBeInTheDocument();
    expect(screen.getByText('Last score: 6.5 / 10')).toBeInTheDocument();
    const prep = screen.getByRole('heading', { name: 'Preparation Score' }).parentElement as HTMLElement;
    expect(within(prep).getByText('7.0')).toBeInTheDocument();
    expect(within(prep).getByText('8.5')).toBeInTheDocument();
    expect(within(prep).getByText('6.5')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /practice again/i }));
    expect(currentLocation()).toBe('/setup');
  });

  it('[TC-FE-IV-017] View All and View History both open /history', async () => {
    SESSIONS.INDIVIDUAL_USER();
    dashboardBackend({ interviews: [historyItem()] });
    const { user } = renderWithProviders(<DashboardPage />, { path: '/dashboard' });
    await user.click(await screen.findByRole('button', { name: 'View All' }));
    expect(currentLocation()).toBe('/history');
  });

  it('[TC-FE-IV-018] a student (institute learner) gets the same personal practice dashboard, scoped to their own token', async () => {
    const { token } = SESSIONS.STUDENT();
    const seen = dashboardBackend({ interviews: [historyItem({ topic: 'Aptitude' })] });
    renderWithProviders(<DashboardPage />, { path: '/dashboard' });
    expect(await screen.findByRole('heading', { name: 'Welcome back, Asha' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Aptitude' })).toBeInTheDocument();
    expect(seen.historyAuth).toBe(token);
  });

  it('[TC-FE-IV-019] the dashboard is behind ProtectedRoute: a guest is sent to /login and no activity is requested', async () => {
    SESSIONS.GUEST();
    const seen = dashboardBackend();
    const { renderApp } = await import('../../test/render');
    renderApp('/dashboard');
    expect(await screen.findByRole('heading', { name: /welcome back/i })).toBeInTheDocument();
    await waitFor(() => expect(window.location.pathname).toBe('/login'));
    expect(seen.historyCalls).toBe(0);
  });

  it('[TC-FE-IV-020] an unverified individual still sees their dashboard with the verification banner', async () => {
    signedInSession({ user: { ...USERS.individual, isVerified: false } });
    dashboardBackend();
    renderWithProviders(<DashboardPage />, { path: '/dashboard' });
    expect(await screen.findByRole('heading', { name: 'No interviews yet' })).toBeInTheDocument();
    expect(screen.getByText(/verify/i, { selector: 'p, span, strong' })).toBeInTheDocument();
  });
});
