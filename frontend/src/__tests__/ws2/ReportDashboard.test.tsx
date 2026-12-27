import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import ReportDashboard, { mapScoredHistory } from '../../pages/ReportDashboard';
import { renderWithProviders, currentLocation } from '../../test/render';
import { API, SESSIONS, bearerOf, fail, ok, server } from '../../test/fakeBackend';
import { INTERVIEW_ID, evaluation, historyItem, pagination, report } from './helpers';
import type { AICostReport, InterviewHistoryItem, InterviewReport } from '../../api/interviewApi';

function reportBackend(data: InterviewReport | (() => Response) = report(), history: InterviewHistoryItem[] | (() => Response) = []) {
  const seen: { historyParams?: string; reportIds: string[] } = { reportIds: [] };
  server.use(
    http.get(`${API}/interview/report/:id`, ({ params }) => {
      seen.reportIds.push(String(params.id));
      return typeof data === 'function' ? data() : ok({ report: data });
    }),
    http.get(`${API}/interview/history`, ({ request }) => {
      seen.historyParams = new URL(request.url).search;
      return typeof history === 'function' ? history() : ok({ interviews: history, pagination: pagination({ total: history.length }) });
    })
  );
  return seen;
}

function renderReport(id = INTERVIEW_ID) {
  SESSIONS.INDIVIDUAL_USER();
  return renderWithProviders(<ReportDashboard />, { path: `/report/${id}`, route: '/report/:interviewId' });
}

/** Captures blob downloads (object URL + anchor click) without real navigation. */
function captureDownloads() {
  const blobs: Blob[] = [];
  const names: string[] = [];
  vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
    blobs.push(obj as Blob);
    return `blob:qa-${blobs.length}`;
  });
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    names.push(this.download);
  });
  return { blobs, names, revoke };
}

/** jsdom's Blob has no text(); read it the way a browser page could. */
const blobText = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });

const aiCost = (overrides: Partial<AICostReport> = {}): AICostReport => ({
  tracked: true,
  currency: 'USD',
  totalCostUsd: 0.0123,
  totalTokens: 12345,
  inputTokens: 10000,
  cachedInputTokens: 2000,
  outputTokens: 2345,
  callCount: 6,
  pricingComplete: true,
  breakdown: [{ operation: 'evaluate_answer', callCount: 4, inputTokens: 8000, cachedInputTokens: 2000, outputTokens: 2000, costUsd: 0.01 }],
  ...overrides,
});

describe('ReportDashboard — loading, errors and overview', () => {
  it('[TC-FE-RPT-001] shows a loading state, then the report header for the requested interview', async () => {
    let release: () => void = () => undefined;
    let received = false;
    server.use(
      http.get(`${API}/interview/report/:id`, async () => {
        received = true;
        await new Promise<void>((r) => (release = r));
        return ok({ report: report() });
      }),
      http.get(`${API}/interview/history`, () => ok({ interviews: [], pagination: pagination({ total: 0 }) }))
    );
    renderReport();
    expect(screen.getByText('Preparing your report...')).toBeInTheDocument();
    await waitFor(() => expect(received).toBe(true));
    release();
    expect(await screen.findByRole('heading', { level: 1, name: 'System Design' })).toBeInTheDocument();
    expect(screen.getByText((_, el) => el?.tagName === 'SPAN' && el.textContent === 'Questions: 2 / 2')).toBeInTheDocument();
    expect(screen.getByText((_, el) => el?.tagName === 'SPAN' && el.textContent === 'Difficulty: advanced')).toBeInTheDocument();
    expect(screen.getByText('November 20, 2026')).toBeInTheDocument();
  });

  it('[TC-FE-RPT-002] a 404 report shows the error card with the server message and a way to start a new interview', async () => {
    reportBackend(() => fail(404, 'Interview not found'));
    const { user } = renderReport('000000000000000000000000');
    expect(await screen.findByRole('heading', { name: 'Error Loading Report' })).toBeInTheDocument();
    expect(screen.getByText('Interview not found')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Start New Interview' }));
    expect(currentLocation()).toBe('/setup');
  });

  it("[TC-FE-RPT-003] a 403 for someone else's report shows the access message and no report content", async () => {
    reportBackend(() => fail(403, 'You do not have permission to view this report'));
    renderReport();
    expect(await screen.findByText('You do not have permission to view this report')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /download pdf/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Overall Score')).not.toBeInTheDocument();
  });

  it('[TC-FE-RPT-004] shows the final overall score with its performance band and per-skill averages', async () => {
    reportBackend();
    renderReport();
    const card = (await screen.findByText('Overall Score')).parentElement as HTMLElement;
    expect(within(card).getByText('7.1')).toBeInTheDocument();
    expect(within(card).getByText('Good Performance')).toBeInTheDocument();
    const skills = screen.getByRole('heading', { name: 'Scores by skill' }).parentElement as HTMLElement;
    expect(within(skills).getByText('Technical depth')).toBeInTheDocument();
    expect(within(skills).getByText('7.0 / 10')).toBeInTheDocument();
    expect(within(skills).getByText('6.0 / 10')).toBeInTheDocument();
    expect(within(skills).getByText('8.0 / 10')).toBeInTheDocument();
    expect(screen.getByText('Solid fundamentals with room to go deeper on storage.')).toBeInTheDocument();
  });

  it('[TC-FE-RPT-005] score bands: 8+ Excellent, below 6 Needs Improvement, and a real 0 is shown as 0.0 (not the average)', async () => {
    const base = report();
    reportBackend(report({ finalReport: { ...base.finalReport!, overallScore: 8 } }));
    const first = renderReport();
    expect(await screen.findByText('Excellent Performance')).toBeInTheDocument();
    first.unmount();

    reportBackend(report({ finalReport: { ...base.finalReport!, overallScore: 0 }, statistics: { ...base.statistics, averageScore: 6.5 } }));
    renderReport();
    const card = (await screen.findByText('Overall Score')).parentElement as HTMLElement;
    expect(within(card).getByText('0.0')).toBeInTheDocument();
    expect(within(card).getByText('Needs Improvement')).toBeInTheDocument();
  });

  it('[TC-FE-RPT-006] without a final report the average score is used and the empty strength/improvement lists say so', async () => {
    reportBackend(report({ finalReport: undefined, statistics: { averageScore: 5.5, completionRate: 50, totalDuration: 60, strengthsCount: 0, weaknessesCount: 0 } }));
    renderReport();
    const card = (await screen.findByText('Overall Score')).parentElement as HTMLElement;
    expect(within(card).getByText('5.5')).toBeInTheDocument();
    expect(screen.getByText('No strengths recorded')).toBeInTheDocument();
    expect(screen.getByText('No improvement areas recorded')).toBeInTheDocument();
    expect(screen.getByText('No summary available for this interview.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /your next/i })).not.toBeInTheDocument();
  });

  it('[TC-FE-RPT-007] lists strengths, improvements, recommendations and numbered next steps from the final report', async () => {
    reportBackend();
    renderReport();
    expect(await screen.findByText('Clear communication')).toBeInTheDocument();
    expect(screen.getByText('Storage trade-offs')).toBeInTheDocument();
    expect(screen.getByText('Practice capacity estimates')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Your next 2 steps' })).toBeInTheDocument();
    expect(screen.getByText('Step 2')).toBeInTheDocument();
    expect(screen.getByText('Do a mock on caching')).toBeInTheDocument();
  });

  it('[TC-FE-RPT-008] fewer than three skill dimensions explains why the radar is not drawn', async () => {
    const r = report();
    r.questions = r.questions.map((q) => ({ ...q, evaluation: evaluation({ overallScore: 7, dimensions: [{ name: 'a', label: 'Alpha', score: 7, description: '' }, { name: 'b', label: 'Beta', score: 5, description: '' }] }) }));
    reportBackend(r);
    renderReport();
    expect(await screen.findByText('The radar appears when an interview has at least three skill scores; this one has 2.')).toBeInTheDocument();
  });

  it('[TC-FE-RPT-009] legacy fixed-score evaluations are averaged into the five classic skills', async () => {
    const r = report();
    r.questions = [
      { questionText: 'Q1', evaluation: evaluation({ overallScore: 6, technicalScore: 8, communicationScore: 6, leadershipScore: 4, problemSolvingScore: 7, confidenceScore: 5 }) },
      { questionText: 'Q2', evaluation: evaluation({ overallScore: 6, technicalScore: 6, communicationScore: 8, leadershipScore: 6, problemSolvingScore: 9, confidenceScore: 7 }) },
    ];
    reportBackend(r);
    renderReport();
    const skills = (await screen.findByRole('heading', { name: 'Scores by skill' })).parentElement as HTMLElement;
    const row = (name: string) => within(skills).getByText(name).parentElement as HTMLElement;
    expect(row('Technical')).toHaveTextContent('7.0 / 10');
    expect(row('Communication')).toHaveTextContent('7.0 / 10');
    expect(row('Leadership')).toHaveTextContent('5.0 / 10');
    expect(row('Problem Solving')).toHaveTextContent('8.0 / 10');
    expect(row('Confidence')).toHaveTextContent('6.0 / 10');
  });

  it('[TC-FE-RPT-010] shows the interview language by its native label (Hindi)', async () => {
    const r = report();
    reportBackend({ ...r, interview: { ...r.interview, interviewLanguage: 'hi-IN' } });
    renderReport();
    expect(await screen.findByText((_, el) => el?.tagName === 'SPAN' && /Language:\s*हिंदी/.test(el.textContent ?? ''))).toBeInTheDocument();
  });

  it('[TC-FE-RPT-011] AI usage: tracked cost is shown in USD with an approximate INR reference; untracked says so', async () => {
    reportBackend(report({ aiCost: aiCost() }));
    const first = renderReport();
    expect(await screen.findByText('$0.0123')).toBeInTheDocument();
    expect(screen.getByText('≈ ₹1.02')).toBeInTheDocument();
    expect(screen.getByText('12,345')).toBeInTheDocument();
    expect(screen.queryByText(/Partial cost/)).not.toBeInTheDocument();
    first.unmount();

    reportBackend(report({ aiCost: null }));
    renderReport();
    expect(await screen.findByText('AI usage was not tracked for this interview.')).toBeInTheDocument();
  });

  it('[TC-FE-RPT-012] a tiny non-zero cost keeps enough precision never to read as $0.00, and partial pricing warns', async () => {
    reportBackend(report({ aiCost: aiCost({ totalCostUsd: 0.00005, pricingComplete: false }) }));
    renderReport();
    expect(await screen.findByText('$0.00005000')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Partial cost — pricing unavailable for one or more model calls.');
  });

  it('[TC-FE-RPT-013] All interviews and View All History go to /history; the bottom Start New Interview goes to /setup', async () => {
    reportBackend();
    const first = renderReport();
    await first.user.click(await screen.findByRole('button', { name: /all interviews/i }));
    expect(currentLocation()).toBe('/history');
    first.unmount();

    const second = renderReport();
    await second.user.click(await screen.findByRole('button', { name: /view all history/i }));
    expect(currentLocation()).toBe('/history');
    second.unmount();

    const third = renderReport();
    await third.user.click(await screen.findByRole('button', { name: /start new interview/i }));
    expect(currentLocation()).toBe('/setup');
  });
});

describe('ReportDashboard — question analysis tab', () => {
  it('[TC-FE-RPT-014] shows each question with its score, answer, expected answer, key points and duration', async () => {
    reportBackend();
    const { user } = renderReport();
    await user.click(await screen.findByRole('button', { name: 'Question Analysis' }));
    const q1 = screen.getByText('How would you design a URL shortener?').closest('.card') as HTMLElement;
    expect(within(q1).getByText('Q1')).toBeInTheDocument();
    expect(within(q1).getByText('8.2 / 10')).toBeInTheDocument();
    expect(within(q1).getByText('I would hash the URL and store it in Redis.')).toBeInTheDocument();
    expect(within(q1).getByText('Use a base62 counter backed by a key-value store.')).toBeInTheDocument();
    expect(within(q1).getByText('Hashing strategy', { selector: 'span' })).toBeInTheDocument();
    expect(within(q1).getByText((_, el) => el?.tagName === 'DIV' && el.textContent === 'Duration: 1:35')).toBeInTheDocument();
    expect(within(q1).getByText('• Clear structure')).toBeInTheDocument();
    expect(within(q1).getByText('• Quantify impact')).toBeInTheDocument();
  });

  it('[TC-FE-RPT-015] the key-point comparison table shows status per point and "No evidence found" when nothing was said', async () => {
    reportBackend();
    const { user } = renderReport();
    await user.click(await screen.findByRole('button', { name: 'Question Analysis' }));
    const table = screen.getByRole('table', { name: '' });
    const rows = within(table).getAllByRole('row');
    expect(rows[1]).toHaveTextContent('Hashing strategy');
    expect(rows[1]).toHaveTextContent('covered');
    expect(rows[2]).toHaveTextContent('missing');
    expect(within(rows[2]).getByText('No evidence found')).toBeInTheDocument();
    expect(rows[2]).toHaveTextContent('Compare SQL and KV stores');
  });

  it('[TC-FE-RPT-016] placeholder model answers ("undefined", "null", unavailable) are never shown as an expected answer', async () => {
    const r = report();
    r.questions = ['undefined', 'null', 'Model answer generation unavailable.', '   '].map((modelAnswer, i) => ({
      questionText: `Placeholder question ${i + 1}`,
      modelAnswer,
      answerText: 'something',
      evaluation: evaluation(),
    }));
    reportBackend(r);
    const { user } = renderReport();
    await user.click(await screen.findByRole('button', { name: 'Question Analysis' }));
    expect(screen.getByText('Placeholder question 4')).toBeInTheDocument();
    expect(screen.queryByText('Expected Interview Answer')).not.toBeInTheDocument();
    expect(screen.queryByText('Model answer generation unavailable.')).not.toBeInTheDocument();
  });

  it('[TC-FE-RPT-017] an unanswered, unevaluated question shows only its text, with no score or answer blocks', async () => {
    const r = report();
    r.questions = [{ questionText: 'Never answered question' }];
    reportBackend(r);
    const { user } = renderReport();
    await user.click(await screen.findByRole('button', { name: 'Question Analysis' }));
    const card = screen.getByText('Never answered question').closest('.card') as HTMLElement;
    expect(within(card).queryByText(/\/ 10$/)).not.toBeInTheDocument();
    expect(within(card).queryByText('Your Answer')).not.toBeInTheDocument();
  });

  it('[TC-FE-RPT-018] an empty question list explains that no question scores are available', async () => {
    reportBackend(report({ questions: [] }));
    const { user } = renderReport();
    await user.click(await screen.findByRole('button', { name: 'Question Analysis' }));
    expect(screen.getByText('No question scores are available for this interview.')).toBeInTheDocument();
  });

  it('[TC-FE-RPT-019] the AI cost breakdown table lists each operation and the total', async () => {
    reportBackend(report({ aiCost: aiCost() }));
    const { user } = renderReport();
    await user.click(await screen.findByRole('button', { name: 'Question Analysis' }));
    const row = screen.getByRole('cell', { name: 'evaluate_answer' }).closest('tr') as HTMLElement;
    expect(row).toHaveTextContent('8,000');
    expect(row).toHaveTextContent('$0.0100');
    expect(row).toHaveTextContent('₹0.8300');
    expect(screen.getByRole('cell', { name: 'TOTAL' }).closest('tr')).toHaveTextContent('$0.0123');
  });
});

describe('ReportDashboard — progress history tab', () => {
  it('[TC-FE-RPT-020] loads up to 50 interviews and lists only scored ones, opening their report on click', async () => {
    const seen = reportBackend(report(), [
      historyItem({ id: 'scored-1', topic: 'Kafka', overallScore: 6.4 }),
      historyItem({ id: 'zero', topic: 'Zero score', overallScore: 0 }),
      historyItem({ id: 'live', topic: 'Still running', status: 'in-progress', overallScore: undefined }),
    ]);
    const { user } = renderReport();
    await user.click(await screen.findByRole('button', { name: 'Progress History' }));
    expect(await screen.findByRole('heading', { name: 'Past Interviews' })).toBeInTheDocument();
    expect(seen.historyParams).toBe('?page=1&limit=50');
    expect(screen.getByRole('heading', { name: 'Kafka' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Zero score' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Still running' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('heading', { name: 'Kafka' }));
    expect(currentLocation()).toBe('/report/scored-1');
  });

  it('[TC-FE-RPT-021] no scored history shows the empty state with a Start New Interview action', async () => {
    reportBackend(report(), [historyItem({ status: 'created', overallScore: undefined })]);
    const { user } = renderReport();
    await user.click(await screen.findByRole('button', { name: 'Progress History' }));
    expect(await screen.findByRole('heading', { name: 'No interview history yet' })).toBeInTheDocument();
  });

  it('[TC-FE-RPT-022] a history failure is shown in the tab and Try Again reloads it', async () => {
    let failing = true;
    reportBackend(report(), () => (failing ? fail(500, 'History is down') : ok({ interviews: [historyItem({ topic: 'Recovered' })], pagination: pagination() })));
    const { user } = renderReport();
    await user.click(await screen.findByRole('button', { name: 'Progress History' }));
    expect(await screen.findByRole('heading', { name: "Couldn't load progress history" })).toBeInTheDocument();
    expect(screen.getByText('History is down')).toBeInTheDocument();
    failing = false;
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByRole('heading', { name: 'Recovered' })).toBeInTheDocument();
  });

  it('[TC-FE-RPT-023] mapScoredHistory keeps a real 0 score, drops unscored items and maps answered -> completed questions', () => {
    const mapped = mapScoredHistory([
      historyItem({ id: 'a', overallScore: 0, answeredQuestions: 3 }),
      historyItem({ id: 'b', overallScore: undefined }),
    ]);
    expect(mapped).toEqual([expect.objectContaining({ id: 'a', overallScore: 0, completedQuestions: 3 })]);
    expect(mapScoredHistory([])).toEqual([]);
  });
});

describe('ReportDashboard — exports (UI-7 QA-BL-027 regression)', () => {
  it('[TC-FE-RPT-024] Download PDF fetches the PDF with the session token and saves it as interview-report-<id>.pdf', async () => {
    const { token } = SESSIONS.INDIVIDUAL_USER();
    reportBackend();
    let auth: string | null = null;
    server.use(
      http.get(`${API}/interview/report/:id/pdf`, ({ request }) => {
        auth = bearerOf(request);
        return new HttpResponse(new Uint8Array([37, 80, 68, 70]), { headers: { 'Content-Type': 'application/pdf' } });
      })
    );
    const downloads = captureDownloads();
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    const { user } = renderWithProviders(<ReportDashboard />, { path: `/report/${INTERVIEW_ID}`, route: '/report/:interviewId' });
    await user.click(await screen.findByRole('button', { name: /download pdf/i }));
    await waitFor(() => expect(downloads.names).toEqual([`interview-report-${INTERVIEW_ID}.pdf`]));
    expect(auth).toBe(token);
    expect(downloads.blobs[0].size).toBe(4);
    expect(downloads.revoke).toHaveBeenCalledWith('blob:qa-1');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(alert).not.toHaveBeenCalled();
  });

  it('[TC-FE-RPT-025] a failed PDF export shows an inline danger alert, never window.alert, and re-enables the buttons', async () => {
    reportBackend();
    server.use(http.get(`${API}/interview/report/:id/pdf`, () => fail(500, 'PDF engine crashed')));
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    const { user } = renderReport();
    await user.click(await screen.findByRole('button', { name: /download pdf/i }));
    const banner = await screen.findByRole('alert');
    expect(banner).toHaveClass('alert', 'alert-danger');
    expect(banner).toHaveTextContent('Failed to export PDF. Please try again.');
    expect(alert).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /download pdf/i })).toBeEnabled();
    expect(screen.getByRole('button', { name: /^csv$/i })).toBeEnabled();
  });

  it('[TC-FE-RPT-026] while the PDF downloads, the button reads "Downloading..." and all export buttons are disabled', async () => {
    reportBackend();
    let release: () => void = () => undefined;
    let received = false;
    server.use(
      http.get(`${API}/interview/report/:id/pdf`, async () => {
        received = true;
        await new Promise<void>((r) => (release = r));
        return new HttpResponse(new Uint8Array([1]), { headers: { 'Content-Type': 'application/pdf' } });
      })
    );
    captureDownloads();
    const { user } = renderReport();
    await user.click(await screen.findByRole('button', { name: /download pdf/i }));
    expect(await screen.findByRole('button', { name: /downloading/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^csv$/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^json$/i })).toBeDisabled();
    await waitFor(() => expect(received).toBe(true));
    release();
    expect(await screen.findByRole('button', { name: /download pdf/i })).toBeEnabled();
  });

  it('[TC-FE-RPT-027] CSV export contains a header with the dimension labels and one escaped row per question', async () => {
    const r = report();
    r.questions[0] = { ...r.questions[0], questionText: 'Design "tiny" URLs, fast' };
    r.questions[1] = { ...r.questions[1], answerText: undefined };
    reportBackend(r);
    const downloads = captureDownloads();
    const { user } = renderReport();
    await user.click(await screen.findByRole('button', { name: /^csv$/i }));
    expect(downloads.names).toEqual([`interview-report-${INTERVIEW_ID}.csv`]);
    const lines = (await blobText(downloads.blobs[0])).split('\n');
    expect(lines[0]).toBe('Question Number,Question Text,Answer Text,Technical depth,Communication,Problem solving,Overall Score');
    expect(lines[1]).toBe('1,"Design ""tiny"" URLs, fast","I would hash the URL and store it in Redis.",8,7,9,8.2');
    expect(lines[2]).toBe('2,"How do you scale reads?","N/A",6,5,7,6');
    expect(lines).toHaveLength(3);
    expect(downloads.blobs[0].type).toBe('text/csv');
  });

  it('[TC-FE-RPT-028] JSON export contains the interview, final report, AI cost and per-question answers', async () => {
    reportBackend(report({ aiCost: aiCost() }));
    const downloads = captureDownloads();
    const { user } = renderReport();
    await user.click(await screen.findByRole('button', { name: /^json$/i }));
    expect(downloads.names).toEqual([`interview-report-${INTERVIEW_ID}.json`]);
    const json = JSON.parse(await blobText(downloads.blobs[0]));
    expect(json).toMatchObject({ interviewId: INTERVIEW_ID, topic: 'System Design', difficulty: 'advanced', experienceYears: 4, totalQuestions: 2, status: 'evaluated' });
    expect(json.finalReport.overallScore).toBe(7.1);
    expect(json.aiCost.totalCostUsd).toBe(0.0123);
    expect(json.questions).toHaveLength(2);
    expect(json.questions[0]).toMatchObject({ questionText: 'How would you design a URL shortener?', answerText: 'I would hash the URL and store it in Redis.', duration: 95 });
  });

  it('[TC-FE-RPT-029] a CSV export failure is reported inline (alert-danger), never via window.alert', async () => {
    reportBackend();
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      throw new Error('Blob URLs are blocked');
    });
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    const { user } = renderReport();
    await user.click(await screen.findByRole('button', { name: /^csv$/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to export CSV. Please try again.');
    expect(alert).not.toHaveBeenCalled();
  });

  it('[TC-FE-RPT-030] a JSON export failure is reported inline, and a later successful export clears the alert', async () => {
    reportBackend();
    let blocked = true;
    const names: string[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      if (blocked) throw new Error('blocked');
      return 'blob:ok';
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    const { user } = renderReport();
    await user.click(await screen.findByRole('button', { name: /^json$/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to export JSON. Please try again.');
    blocked = false;
    await user.click(screen.getByRole('button', { name: /^json$/i }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(names).toEqual([`interview-report-${INTERVIEW_ID}.json`]);
  });

  it('[TC-FE-RPT-031] a PDF export with no stored session fails inline without calling the API', async () => {
    reportBackend();
    let pdfCalls = 0;
    server.use(
      http.get(`${API}/interview/report/:id/pdf`, () => {
        pdfCalls += 1;
        return new HttpResponse(new Uint8Array([1]));
      })
    );
    const { user } = renderReport();
    await screen.findByRole('button', { name: /download pdf/i });
    localStorage.removeItem('authToken');
    await user.click(screen.getByRole('button', { name: /download pdf/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to export PDF. Please try again.');
    expect(pdfCalls).toBe(0);
  });
});
