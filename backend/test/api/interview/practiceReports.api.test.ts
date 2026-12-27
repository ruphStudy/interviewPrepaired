/**
 * B2C practice interview — final evaluation report, history, statistics, deletion and PDF export
 * (QA Phase 2, group C, module M02). All records are produced over HTTP by the real interview flow.
 *
 * PDF: the real export needs a Chromium binary (puppeteer) that is not installed in the QA environment, so the
 * success path is verified with puppeteer.launch replaced at the provider boundary (mocked-only, see report-C.json).
 */
import puppeteer from 'puppeteer';
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createUserWithToken } from '../helpers/factories';
import Interview from '../../../src/models/interview.model';
import {
  AIScript,
  FINAL_SUMMARY,
  PROMPT,
  START_BODY,
  answerHttp,
  answerText,
  giveCredits,
  ledgerOf,
  loadInterview,
  runCompletedInterview,
  silenceInfoLogs,
  startHttp,
  startInterviewAI,
  stopInterviewAI,
} from './fixtures';

let ai: AIScript;
silenceInfoLogs();
beforeAll(async () => {
  ai = await startInterviewAI();
});
afterAll(async () => stopInterviewAI(ai));
beforeEach(() => {
  ai.mock.reset();
  ai.installStandardFixtures();
  ai.scores.length = 0;
  ai.questionsServed = 0;
});

const report = (token: string, id: string) => api().get(`/api/v1/interview/report/${id}`).set(authHeader(token));
const history = (token: string, query = '') => api().get(`/api/v1/interview/history${query}`).set(authHeader(token));
const stats = (token: string) => api().get('/api/v1/interview/stats').set(authHeader(token));

/** Replaces Chromium at the puppeteer boundary; records the HTML that would have been rendered. */
function fakeChromium(): { html: () => string; restore: () => void } {
  let captured = '';
  const spy = jest.spyOn(puppeteer, 'launch').mockImplementation(
    async () =>
      ({
        newPage: async () => ({
          // QA-BL-049 hardening calls (JavaScript off, offline, request interception) are accepted here;
          // their effect is asserted in test/api/security/pdfRendering.api.test.ts.
          setJavaScriptEnabled: async () => undefined,
          setOfflineMode: async () => undefined,
          setRequestInterception: async () => undefined,
          on: () => undefined,
          setContent: async (html: string) => {
            captured = html;
          },
          pdf: async () => Buffer.from('%PDF-1.4\n% QA stub rendered by fake Chromium\n'),
        }),
        close: async () => undefined,
      }) as never
  );
  return { html: () => captured, restore: () => spy.mockRestore() };
}

describe('Final evaluation report', () => {
  it('[TC-EVAL-001] the first report view of a completed interview generates the final report once: overall score is the deterministic average of persisted question scores (not the model\'s number), status becomes evaluated', async () => {
    const { token } = await createUserWithToken({ label: 'rpt-final' });
    ai.scores.push(6, 9);
    const id = await runCompletedInterview(token, 2);
    expect((await loadInterview(id)).status).toBe('completed');

    const res = await report(token, id);
    expect(res.status).toBe(200);
    const r = res.body.data.report;
    expect(r.interview).toMatchObject({ id, topic: 'Node.js', status: 'evaluated', totalQuestions: 2, answeredQuestions: 2 });
    expect(r.finalReport).toMatchObject({ overallScore: 7.5, summary: FINAL_SUMMARY, recommendations: ['QA recommendation'], nextSteps: ['QA next step'] });
    expect(r.statistics).toEqual({ averageScore: 7.5, completionRate: 100, totalDuration: 31 + 32, strengthsCount: 4, weaknessesCount: 2 });
    expect(r.questions.map((q: { evaluation: { overallScore: number } }) => q.evaluation.overallScore)).toEqual([6, 9]);
    expect(r.questions[0]).toMatchObject({ answerText: answerText(1), modelAnswer: expect.stringContaining('QA model answer'), questionSource: 'blueprint' });
    expect(ai.callsMatching(PROMPT.finalReport)).toBe(1);

    const doc = await loadInterview(id);
    expect(doc.status).toBe('evaluated');
    expect(doc.finalReport!.overallScore).toBe(7.5);
    expect(doc.questions[0].modelAnswer).toMatch(/QA model answer/);
  });

  it('[TC-EVAL-002] repeated report views are idempotent: no further final-report or model-answer AI calls and identical scores', async () => {
    const { token } = await createUserWithToken({ label: 'rpt-idem' });
    ai.scores.push(4, 8);
    const id = await runCompletedInterview(token, 2);
    const first = await report(token, id);
    const callsAfterFirst = ai.mock.calls.length;
    const second = await report(token, id);
    expect(second.status).toBe(200);
    expect(ai.mock.calls.length).toBe(callsAfterFirst);
    expect(second.body.data.report.finalReport.overallScore).toBe(6);
    expect(second.body.data.report.statistics).toEqual(first.body.data.report.statistics);
  });

  it('[TC-EVAL-003] the report carries the tracked AI cost of this interview (calls, tokens, per-operation breakdown) and the totals are internally consistent', async () => {
    const { token } = await createUserWithToken({ label: 'rpt-cost' });
    const id = await runCompletedInterview(token, 1);
    const res = await report(token, id);
    const cost = res.body.data.report.aiCost;
    expect(cost).toMatchObject({ tracked: true, currency: 'USD' });
    expect(cost.totalTokens).toBe(cost.inputTokens + cost.outputTokens);
    expect(cost.callCount).toBe(cost.breakdown.reduce((s: number, b: { callCount: number }) => s + b.callCount, 0));
    const doc = await Interview.findById(id).select('aiUsage').lean();
    const ops = new Set((doc!.aiUsage!.calls ?? []).map((c) => c.operation));
    expect(ops.has('question-generation')).toBe(true);
    expect(ops.has('answer-evaluation')).toBe(true);
    expect(ops.has('final-report-generation')).toBe(true);
    expect(cost.callCount).toBe(doc!.aiUsage!.calls.length);
  });

  it('[TC-EVAL-004] final-report provider failure: the report view still returns 200 with the per-question results and no fabricated summary; the next view after recovery generates it', async () => {
    const { token } = await createUserWithToken({ label: 'rpt-fail' });
    ai.scores.push(5);
    const id = await runCompletedInterview(token, 1);
    ai.override({ match: PROMPT.finalReport, status: 400, error: 'QA final report failure' });
    const failed = await report(token, id);
    expect(failed.status).toBe(200);
    expect(failed.body.data.report.finalReport).toBeUndefined();
    expect(failed.body.data.report.interview.status).toBe('completed');
    expect(failed.body.data.report.statistics.averageScore).toBe(5);
    const sessionBefore = await api().get(`/api/v1/interview/${id}/session`).set(authHeader(token));
    expect(sessionBefore.body.data).toMatchObject({ status: 'completed', resumable: false, reportAvailable: false });

    ai.installStandardFixtures();
    // Phase 2D (QA-BL-074 follow-up): a failed generation is retried only after its backoff window — elapse it.
    await Interview.updateOne({ _id: id }, { $set: { 'reportGeneration.nextRetryAt': new Date(Date.now() - 1000) } });
    const recovered = await report(token, id);
    expect(recovered.body.data.report.finalReport.overallScore).toBe(5);
    expect(recovered.body.data.report.interview.status).toBe('evaluated');
    const sessionAfter = await api().get(`/api/v1/interview/${id}/session`).set(authHeader(token));
    expect(sessionAfter.body.data).toMatchObject({ status: 'evaluated', resumable: false, reportAvailable: true, currentQuestion: null });
  });

  it('[TC-EVAL-005] an in-progress interview\'s report shows partial results only (completion rate, no final report, no report AI call)', async () => {
    const { token } = await createUserWithToken({ label: 'rpt-partial' });
    const start = await startHttp(token, { ...START_BODY, totalQuestions: 2 });
    const id = start.body.data.interview.id;
    await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 });
    const res = await report(token, id);
    expect(res.status).toBe(200);
    expect(res.body.data.report.interview).toMatchObject({ status: 'in-progress', answeredQuestions: 1 });
    expect(res.body.data.report.statistics.completionRate).toBe(50);
    expect(res.body.data.report.finalReport).toBeUndefined();
    expect(ai.callsMatching(PROMPT.finalReport)).toBe(0);
  });

  it('[TC-RPT-001] report and PDF ids are validated: malformed id is 400, unknown id is 404', async () => {
    const { token } = await createUserWithToken({ label: 'rpt-ids' });
    expect((await report(token, 'not-an-id')).status).toBe(400);
    expect((await report(token, new Types.ObjectId().toString())).status).toBe(404);
    expect((await api().get('/api/v1/interview/report/not-an-id/pdf').set(authHeader(token))).status).toBe(400);
    expect((await api().get(`/api/v1/interview/report/${new Types.ObjectId()}/pdf`).set(authHeader(token))).status).toBe(404);
  });
});

describe('History, statistics and deletion', () => {
  let owner: { token: string; userId: string };
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    const { user, token } = await createUserWithToken({ label: 'rpt-history' });
    owner = { token, userId: String(user._id) };
    await giveCredits(owner.userId, 4);
    // Creation order (oldest first): A, B, C (evaluated), E (completed, report never viewed), D (in progress).
    ai.scores.push(5);
    ids.A = await runCompletedInterview(token, 1);
    await report(token, ids.A);
    ai.scores.push(8);
    ids.B = await runCompletedInterview(token, 1);
    await report(token, ids.B);
    ai.scores.push(9);
    ids.C = await runCompletedInterview(token, 1, { topic: 'React', difficulty: 'advanced' });
    await report(token, ids.C);
    ai.scores.push(3);
    ids.E = await runCompletedInterview(token, 1);
    const d = await startHttp(token, { ...START_BODY, totalQuestions: 2 });
    ids.D = d.body.data.interview.id;
  }, 120000);

  it('[TC-RPT-002] history is paginated newest-first with correct totals, page counts and an empty page past the end', async () => {
    const p1 = await history(owner.token, '?page=1&limit=2');
    const p2 = await history(owner.token, '?page=2&limit=2');
    const p3 = await history(owner.token, '?page=3&limit=2');
    const p4 = await history(owner.token, '?page=4&limit=2');
    expect(p1.status).toBe(200);
    expect(p1.body.data.pagination).toEqual({ page: 1, limit: 2, total: 5, pages: 3 });
    const order = [...p1.body.data.interviews, ...p2.body.data.interviews, ...p3.body.data.interviews].map((i: { id: string }) => i.id);
    expect(order).toEqual([ids.D, ids.E, ids.C, ids.B, ids.A]);
    expect(p4.body.data.interviews).toEqual([]);
    expect(p4.body.data.pagination.total).toBe(5);
  });

  it('[TC-RPT-003] history items carry status, score, answered count and completedAt only for finished interviews; defaults are page 1 / limit 10', async () => {
    const res = await history(owner.token);
    expect(res.body.data.pagination).toEqual({ page: 1, limit: 10, total: 5, pages: 1 });
    const byId = Object.fromEntries(res.body.data.interviews.map((i: { id: string }) => [i.id, i]));
    expect(byId[ids.C]).toMatchObject({ topic: 'React', difficulty: 'advanced', status: 'evaluated', overallScore: 9, totalQuestions: 1, answeredQuestions: 1 });
    expect(byId[ids.C].completedAt).toBeDefined();
    expect(byId[ids.E]).toMatchObject({ status: 'completed', answeredQuestions: 1 });
    expect(byId[ids.E].overallScore).toBeUndefined();
    expect(byId[ids.D]).toMatchObject({ status: 'in-progress', answeredQuestions: 0, totalQuestions: 2 });
    expect(byId[ids.D].completedAt).toBeUndefined();
  });

  it('[TC-RPT-004] history filters by status, difficulty and (catalogue) topic, alone and combined', async () => {
    const evaluated = await history(owner.token, '?status=evaluated');
    expect(evaluated.body.data.interviews.map((i: { id: string }) => i.id)).toEqual([ids.C, ids.B, ids.A]);
    const advanced = await history(owner.token, '?difficulty=advanced');
    expect(advanced.body.data.interviews.map((i: { id: string }) => i.id)).toEqual([ids.C]);
    const react = await history(owner.token, '?topic=React');
    expect(react.body.data.pagination.total).toBe(1);
    const combo = await history(owner.token, '?topic=Node.js&status=evaluated&limit=1');
    expect(combo.body.data.pagination).toEqual({ page: 1, limit: 1, total: 2, pages: 2 });
    expect(combo.body.data.interviews[0].id).toBe(ids.B);
    const none = await history(owner.token, '?status=paused');
    expect(none.body.data).toEqual({ interviews: [], pagination: { page: 1, limit: 10, total: 0, pages: 0 } });
  });

  it.each([
    ['TC-RPT-005', 'limit above 100', '?limit=101', 'limit'],
    ['TC-RPT-006', 'limit 0', '?limit=0', 'limit'],
    ['TC-RPT-007', 'page 0', '?page=0', 'page'],
    ['TC-RPT-008', 'unknown status', '?status=archived', 'status'],
    ['TC-RPT-009', 'unknown difficulty', '?difficulty=easy', 'difficulty'],
  ])('[%s] invalid history query (%s) is a 400 naming the parameter', async (_id, _label, query, field) => {
    const res = await history(owner.token, query);
    expect(res.status).toBe(400);
    expect(res.body.errors.map((e: { field: string }) => e.field)).toContain(field);
  });

  it('[TC-RPT-010] statistics count all interviews, completed ones, and score only evaluated ones (average, highest, most recent)', async () => {
    const res = await stats(owner.token);
    expect(res.status).toBe(200);
    expect(res.body.data.stats).toEqual({ totalInterviews: 5, completedInterviews: 4, averageScore: 7.33, highestScore: 9, lastInterviewScore: 9 });
  });

  it('[TC-RPT-011] a new user sees empty history and zeroed statistics; another user\'s interviews never appear', async () => {
    const { token } = await createUserWithToken({ label: 'rpt-empty' });
    const h = await history(token);
    expect(h.body.data).toEqual({ interviews: [], pagination: { page: 1, limit: 10, total: 0, pages: 0 } });
    const s = await stats(token);
    expect(s.body.data.stats).toEqual({ totalInterviews: 0, completedInterviews: 0, averageScore: 0, highestScore: 0, lastInterviewScore: 0 });
  });

  it('[TC-RPT-012] history and statistics require authentication', async () => {
    expect((await api().get('/api/v1/interview/history')).status).toBe(401);
    expect((await api().get('/api/v1/interview/stats')).status).toBe(401);
  });

  it('[TC-RPT-013] the owner deletes an interview: 200, it disappears from session, report, history and stats; the credit ledger is untouched; a second delete is 404', async () => {
    const ledgerBefore = await ledgerOf(owner.userId);
    const del = await api().delete(`/api/v1/interview/${ids.D}`).set(authHeader(owner.token));
    expect(del.status).toBe(200);
    expect(await Interview.findById(ids.D)).toBeNull();
    expect((await api().get(`/api/v1/interview/${ids.D}/session`).set(authHeader(owner.token))).status).toBe(404);
    expect((await report(owner.token, ids.D)).status).toBe(404);
    expect((await history(owner.token)).body.data.pagination.total).toBe(4);
    expect((await stats(owner.token)).body.data.stats.totalInterviews).toBe(4);
    expect(await ledgerOf(owner.userId)).toHaveLength(ledgerBefore.length);
    expect((await api().delete(`/api/v1/interview/${ids.D}`).set(authHeader(owner.token))).status).toBe(404);
    expect((await api().delete('/api/v1/interview/not-an-id').set(authHeader(owner.token))).status).toBe(400);
  });
});

describe('PDF export (Chromium replaced at the puppeteer boundary: mocked-only)', () => {
  it('[TC-RPT-014] the owner downloads the report as application/pdf with an attachment filename; the rendered HTML carries the persisted results', async () => {
    const { token } = await createUserWithToken({ label: 'rpt-pdf' });
    ai.scores.push(7);
    const id = await runCompletedInterview(token, 1);
    await report(token, id);
    const chromium = fakeChromium();
    try {
      const res = await api().get(`/api/v1/interview/report/${id}/pdf`).set(authHeader(token)).buffer(true);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['content-disposition']).toBe(`attachment; filename=interview-report-${id}.pdf`);
      expect(Buffer.from(res.body).subarray(0, 4).toString('latin1')).toBe('%PDF');
      const html = chromium.html();
      expect(html).toContain('Node.js');
      expect(html).toContain(answerText(1));
      expect(html).toContain('7.0/10');
      expect(html).toContain(FINAL_SUMMARY);
      expect(html).not.toMatch(/>\s*(undefined|null)\s*</);
    } finally {
      chromium.restore();
    }
  });
});
