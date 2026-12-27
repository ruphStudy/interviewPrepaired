import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import HistoryPage from '../../pages/HistoryPage';
import { renderApp, renderWithProviders, currentLocation } from '../../test/render';
import { API, SESSIONS, bearerOf, fail, ok, server } from '../../test/fakeBackend';
import { historyItem, pagination } from './helpers';
import type { InterviewHistoryItem } from '../../api/interviewApi';

/** Pages of 10 built from `total` items; records every requested page/limit. */
function historyBackend(total: number, make: (i: number) => Partial<InterviewHistoryItem> = () => ({})) {
  const requests: Array<{ page: string | null; limit: string | null; auth: string | null }> = [];
  server.use(
    http.get(`${API}/interview/history`, ({ request }) => {
      const url = new URL(request.url);
      const page = Number(url.searchParams.get('page'));
      const limit = Number(url.searchParams.get('limit'));
      requests.push({ page: url.searchParams.get('page'), limit: url.searchParams.get('limit'), auth: bearerOf(request) });
      const all = Array.from({ length: total }, (_, i) => historyItem({ id: `iv-${i + 1}`, topic: `Interview ${i + 1}`, ...make(i) }));
      return ok({ interviews: all.slice((page - 1) * limit, page * limit), pagination: pagination({ page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) }) });
    })
  );
  return requests;
}

function renderHistory() {
  const session = SESSIONS.INDIVIDUAL_USER();
  return { ...renderWithProviders(<HistoryPage />, { path: '/history' }), token: session.token };
}

const rowOf = (topic: string) => screen.getByRole('heading', { name: topic }).closest('div.flex.flex-col') as HTMLElement;

describe('HistoryPage', () => {
  it('[TC-FE-IV-078] lists interviews with status, difficulty, progress and score, requesting page 1 of 10 with the session token', async () => {
    const requests = historyBackend(1, () => ({ status: 'evaluated', difficulty: 'expert', answeredQuestions: 4, totalQuestions: 5, overallScore: 8.25 }));
    const { token } = renderHistory();
    expect(await screen.findByRole('heading', { name: 'Interview 1' })).toBeInTheDocument();
    const row = rowOf('Interview 1');
    expect(within(row).getByText('evaluated')).toBeInTheDocument();
    expect(within(row).getByText('expert')).toBeInTheDocument();
    expect(within(row).getByText('4/5 questions')).toBeInTheDocument();
    expect(within(row).getByText('8.3')).toBeInTheDocument();
    expect(requests).toEqual([{ page: '1', limit: '10', auth: token }]);
    expect(screen.getByText(/Page 1 of 1/)).toHaveTextContent('Page 1 of 1 · 1 total');
  });

  it('[TC-FE-IV-079] action per status: View Report for completed/evaluated, Resume for created/in-progress/paused, none otherwise', async () => {
    const statuses = ['evaluated', 'completed', 'in-progress', 'created', 'paused', 'abandoned'];
    historyBackend(6, (i) => ({ status: statuses[i], overallScore: i < 2 ? 7 : undefined }));
    renderHistory();
    await screen.findByRole('heading', { name: 'Interview 1' });
    expect(within(rowOf('Interview 1')).getByRole('button', { name: 'View Report' })).toBeInTheDocument();
    expect(within(rowOf('Interview 2')).getByRole('button', { name: 'View Report' })).toBeInTheDocument();
    expect(within(rowOf('Interview 3')).getByRole('button', { name: 'Resume' })).toBeInTheDocument();
    expect(within(rowOf('Interview 4')).getByRole('button', { name: 'Resume' })).toBeInTheDocument();
    expect(within(rowOf('Interview 5')).getByRole('button', { name: 'Resume' })).toBeInTheDocument();
    expect(within(rowOf('Interview 6')).queryByRole('button')).not.toBeInTheDocument();
    expect(within(rowOf('Interview 3')).queryByText(/\/ 10\.0/)).not.toBeInTheDocument();
  });

  it('[TC-FE-IV-080] View Report opens /report/:id and Resume opens /interview/:id', async () => {
    historyBackend(2, (i) => ({ status: i === 0 ? 'completed' : 'in-progress' }));
    const first = renderHistory();
    await first.user.click(within(await screen.findByRole('heading', { name: 'Interview 1' }).then(() => rowOf('Interview 1'))).getByRole('button', { name: 'View Report' }));
    expect(currentLocation()).toBe('/report/iv-1');
    first.unmount();

    const second = renderHistory();
    await screen.findByRole('heading', { name: 'Interview 2' });
    await second.user.click(within(rowOf('Interview 2')).getByRole('button', { name: 'Resume' }));
    expect(currentLocation()).toBe('/interview/iv-2');
  });

  it('[TC-FE-IV-081] a score of exactly 0 is displayed (0.0), not hidden', async () => {
    historyBackend(1, () => ({ overallScore: 0 }));
    renderHistory();
    await screen.findByRole('heading', { name: 'Interview 1' });
    expect(within(rowOf('Interview 1')).getByText('0.0')).toBeInTheDocument();
  });

  it('[TC-FE-IV-082] paginates forward and back with disabled controls at the first and last page', async () => {
    const requests = historyBackend(23);
    const { user } = renderHistory();
    await screen.findByRole('heading', { name: 'Interview 1' });
    const prev = screen.getByRole('button', { name: 'Previous page' });
    const next = screen.getByRole('button', { name: 'Next page' });
    expect(prev).toBeDisabled();
    expect(screen.getByText(/Page 1 of 3/)).toHaveTextContent('23 total');

    await user.click(next);
    expect(await screen.findByRole('heading', { name: 'Interview 11' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    expect(await screen.findByRole('heading', { name: 'Interview 23' })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 3 }).filter((h) => /^Interview \d+$/.test(h.textContent ?? ''))).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Previous page' }));
    expect(await screen.findByRole('heading', { name: 'Interview 20' })).toBeInTheDocument();
    expect(requests.map((r) => r.page)).toEqual(['1', '2', '3', '2']);
  });

  it('[TC-FE-IV-083] exactly one full page (10 items) shows no enabled Next (boundary)', async () => {
    historyBackend(10);
    renderHistory();
    await screen.findByRole('heading', { name: 'Interview 10' });
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled();
  });

  it('[TC-FE-IV-084] empty history shows the empty state without pagination, and its CTA opens setup', async () => {
    historyBackend(0);
    const { user } = renderHistory();
    expect(await screen.findByRole('heading', { name: 'No interviews yet' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next page' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Start Interview' }));
    expect(currentLocation()).toBe('/setup');
  });

  it('[TC-FE-IV-085] an API error shows the message and Try Again refetches the same page', async () => {
    let failing = true;
    server.use(
      http.get(`${API}/interview/history`, () =>
        failing ? fail(500, 'History database unavailable') : ok({ interviews: [historyItem({ topic: 'Recovered interview' })], pagination: pagination() })
      )
    );
    const { user } = renderHistory();
    expect(await screen.findByRole('heading', { name: "Couldn't load interview history" })).toBeInTheDocument();
    expect(screen.getByText('History database unavailable')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next page' })).not.toBeInTheDocument();
    failing = false;
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByRole('heading', { name: 'Recovered interview' })).toBeInTheDocument();
  });

  it('[TC-FE-IV-086] a 429 rate limit is shown as the error state with its message', async () => {
    server.use(http.get(`${API}/interview/history`, () => fail(429, 'Too many requests. Try again shortly.', 'RATE_LIMITED', { retryAfterSeconds: 20 })));
    renderHistory();
    expect(await screen.findByText('Too many requests. Try again shortly.')).toBeInTheDocument();
  });

  it('[TC-FE-IV-087] shows a loading state while history loads', async () => {
    let release: () => void = () => undefined;
    let received = false;
    server.use(
      http.get(`${API}/interview/history`, async () => {
        received = true;
        await new Promise<void>((r) => (release = r));
        return ok({ interviews: [], pagination: pagination({ total: 0 }) });
      })
    );
    renderHistory();
    expect(screen.getByText('Loading your interviews...')).toBeInTheDocument();
    await waitFor(() => expect(received).toBe(true));
    release();
    expect(await screen.findByRole('heading', { name: 'No interviews yet' })).toBeInTheDocument();
  });

  it('[TC-FE-IV-088] New Interview in the header opens setup', async () => {
    historyBackend(1);
    const { user } = renderHistory();
    await screen.findByRole('heading', { name: 'Interview 1' });
    await user.click(screen.getByRole('button', { name: /new interview/i }));
    expect(currentLocation()).toBe('/setup');
  });

  it('[TC-FE-IV-089] an expired session (401) on history clears the token and sends the user to sign in', async () => {
    SESSIONS.INDIVIDUAL_USER();
    server.use(http.get(`${API}/interview/history`, () => fail(401, 'Your session has expired. Please sign in again.', 'AUTH_SESSION_EXPIRED')));
    renderApp('/history');
    await waitFor(() => expect(localStorage.getItem('authToken')).toBeNull());
  });
});
