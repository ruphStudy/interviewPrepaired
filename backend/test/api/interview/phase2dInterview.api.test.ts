/**
 * QA Phase 2D — B2C practice-interview policy follow-ups (module M02).
 *
 * - QA-BL-073 follow-up: personal history and statistics (GET /interview/history, GET /interview/stats,
 *   GET /users/stats and the persisted user.stats) cover only the user's personal practice interviews by default;
 *   `?scope=all` is the explicit combined view that also includes organization-owned (institute-assigned) attempts.
 * - QA-BL-074 follow-up: bounded final-report retry. A failed generation is persisted on the interview and retried
 *   automatically only after an exponential backoff, at most REPORT_GENERATION_MAX_AUTOMATIC_ATTEMPTS times; a
 *   single atomic claim on the interview document prevents parallel provider calls.
 *
 * Real Express app + real services + per-file in-memory MongoDB; AI goes to the deterministic loopback mock in
 * ./fixtures (no paid calls). "Time passing" is simulated by moving the persisted retry/claim timestamps, never by
 * sleeping. Many requests per file, so the accepted rate-limit passthrough convention is used.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createUserWithToken } from '../helpers/factories';
import Interview from '../../../src/models/interview.model';
import { User } from '../../../src/models/user.model';
import {
  REPORT_GENERATION_MAX_AUTOMATIC_ATTEMPTS,
  REPORT_GENERATION_RETRY_BASE_DELAY_MS,
  REPORT_GENERATION_RETRY_MAX_DELAY_MS,
  reportRetryDelayMs,
} from '../../../src/constants/interviewReportGeneration';
import { AIScript, PROMPT, START_BODY, runCompletedInterview, silenceInfoLogs, startHttp, startInterviewAI, stopInterviewAI } from './fixtures';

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
  ai.delays.length = 0;
  ai.questionsServed = 0;
});

// ---------------------------------------------------------------------------------------------------------------
// QA-BL-073 follow-up — personal vs combined history and statistics
// ---------------------------------------------------------------------------------------------------------------

const day = (d: number) => new Date(Date.UTC(2026, 5, d));

/** Inserts finished interviews directly (setup only): personal ones and organization-owned (institute) attempts. */
async function seedMixedInterviews(userId: Types.ObjectId, organizationId: Types.ObjectId) {
  const base = { userId, difficulty: 'intermediate', experienceYears: 2, totalQuestions: 1, currentQuestion: 1, questions: [] };
  const personal = [
    { ...base, topic: 'Node.js', status: 'evaluated', finalReport: { overallScore: 6 }, createdAt: day(1), updatedAt: day(1) },
    { ...base, topic: 'React', status: 'evaluated', finalReport: { overallScore: 8 }, createdAt: day(2), updatedAt: day(2) },
    { ...base, topic: 'Node.js', status: 'in-progress', createdAt: day(3), updatedAt: day(3) },
  ];
  const organization = [
    { ...base, organizationId, topic: 'Institute Assessment', status: 'evaluated', finalReport: { overallScore: 2 }, createdAt: day(4), updatedAt: day(4) },
    { ...base, organizationId, topic: 'Institute Assessment', status: 'completed', createdAt: day(5), updatedAt: day(5) },
  ];
  const p = await Interview.collection.insertMany(personal);
  const o = await Interview.collection.insertMany(organization);
  return { personalIds: Object.values(p.insertedIds).map(String), orgIds: Object.values(o.insertedIds).map(String) };
}

const getHistory = (token: string, query = '') => api().get(`/api/v1/interview/history${query}`).set(authHeader(token));
const getStats = (token: string, query = '') => api().get(`/api/v1/interview/stats${query}`).set(authHeader(token));
const getUserStats = (token: string, query = '') => api().get(`/api/v1/users/stats${query}`).set(authHeader(token));

describe('QA-BL-073 follow-up: personal interview history and statistics exclude institute-assigned attempts by default', () => {
  it('[TC-IV-P2D-001] GET /interview/history lists only personal interviews by default; scope=all is the combined view with each item\'s origin', async () => {
    const { user, token } = await createUserWithToken({ label: 'p2d-hist' });
    const { personalIds, orgIds } = await seedMixedInterviews(user._id, new Types.ObjectId());

    const personal = await getHistory(token);
    expect(personal.status).toBe(200);
    expect(personal.body.metadata).toEqual({ scope: 'personal' });
    expect(personal.body.data.pagination.total).toBe(3);
    expect(personal.body.data.interviews.map((i: { id: string }) => i.id)).toEqual([...personalIds].reverse());
    expect(personal.body.data.interviews.every((i: { origin: string }) => i.origin === 'personal')).toBe(true);

    const explicitPersonal = await getHistory(token, '?scope=personal');
    expect(explicitPersonal.body.data).toEqual(personal.body.data);

    const all = await getHistory(token, '?scope=all');
    expect(all.status).toBe(200);
    expect(all.body.metadata).toEqual({ scope: 'all' });
    expect(all.body.data.pagination.total).toBe(5);
    const byId = Object.fromEntries(all.body.data.interviews.map((i: { id: string; origin: string }) => [i.id, i.origin]));
    for (const id of orgIds) expect(byId[id]).toBe('organization');
    for (const id of personalIds) expect(byId[id]).toBe('personal');

    // Filters and paging still apply inside each scope.
    const evaluatedAll = await getHistory(token, '?scope=all&status=evaluated&limit=2');
    expect(evaluatedAll.body.data.pagination).toEqual({ page: 1, limit: 2, total: 3, pages: 2 });
    expect(evaluatedAll.body.data.interviews[0].id).toBe(orgIds[0]);
  });

  it('[TC-IV-P2D-002] GET /interview/stats scores only personal interviews by default; scope=all combines both', async () => {
    const { user, token } = await createUserWithToken({ label: 'p2d-ivstats' });
    await seedMixedInterviews(user._id, new Types.ObjectId());

    const personal = await getStats(token);
    expect(personal.status).toBe(200);
    expect(personal.body.metadata).toEqual({ scope: 'personal' });
    expect(personal.body.data.stats).toEqual({ totalInterviews: 3, completedInterviews: 2, averageScore: 7, highestScore: 8, lastInterviewScore: 8 });

    const all = await getStats(token, '?scope=all');
    expect(all.body.metadata).toEqual({ scope: 'all' });
    expect(all.body.data.stats).toEqual({ totalInterviews: 5, completedInterviews: 4, averageScore: 5.33, highestScore: 8, lastInterviewScore: 2 });
  });

  it('[TC-IV-P2D-003] GET /users/stats is personal by default, scope=all is combined, and the persisted user.stats always stays the personal figure', async () => {
    const { user, token } = await createUserWithToken({ label: 'p2d-userstats' });
    await seedMixedInterviews(user._id, new Types.ObjectId());

    const personal = await getUserStats(token);
    expect(personal.status).toBe(200);
    expect(personal.body.metadata).toEqual({ scope: 'personal' });
    expect(personal.body.data).toMatchObject({
      totalInterviews: 3,
      completedInterviews: 2,
      evaluatedInterviews: 2,
      averageScore: 7,
      lastInterviewDate: day(3).toISOString(),
      typeBreakdown: { 'Node.js': 2, React: 1 },
    });
    expect(personal.body.data.typeBreakdown).not.toHaveProperty('Institute Assessment');
    const personalStored = { totalInterviews: 3, completedInterviews: 2, averageScore: 7, lastInterviewDate: day(3) };
    expect((await User.findById(user._id).lean())!.stats).toMatchObject(personalStored);

    const all = await getUserStats(token, '?scope=all');
    expect(all.status).toBe(200);
    expect(all.body.metadata).toEqual({ scope: 'all' });
    expect(all.body.data).toMatchObject({
      totalInterviews: 5,
      completedInterviews: 4,
      evaluatedInterviews: 3,
      averageScore: 5.33,
      lastInterviewDate: day(5).toISOString(),
      typeBreakdown: { 'Node.js': 2, React: 1, 'Institute Assessment': 2 },
    });
    expect(all.body.data.recentInterviews).toHaveLength(5);
    // The combined view never overwrites the persisted personal summary.
    expect((await User.findById(user._id).lean())!.stats).toMatchObject(personalStored);
  });

  it.each([
    ['an unknown value', '?scope=organization'],
    ['a different case', '?scope=ALL'],
    ['an empty value', '?scope='],
    ['a repeated parameter', '?scope=all&scope=personal'],
  ])('[TC-IV-P2D-004] scope with %s is a 400 naming the parameter on history, interview stats and user stats', async (_label, query) => {
    const { token } = await createUserWithToken({ label: 'p2d-scope-bad' });
    for (const res of [await getHistory(token, query), await getStats(token, query), await getUserStats(token, query)]) {
      expect(res.status).toBe(400);
      expect(res.body.errors.map((e: { field: string }) => e.field)).toContain('scope');
    }
  });

  it('[TC-IV-P2D-005] the combined view never includes another user\'s personal or organization interviews', async () => {
    const { user, token } = await createUserWithToken({ label: 'p2d-iso-a' });
    const { user: other } = await createUserWithToken({ label: 'p2d-iso-b' });
    const orgId = new Types.ObjectId();
    await seedMixedInterviews(user._id, orgId);
    const otherSeed = await seedMixedInterviews(other._id, orgId);

    const all = await getHistory(token, '?scope=all&limit=100');
    expect(all.body.data.pagination.total).toBe(5);
    const ids = all.body.data.interviews.map((i: { id: string }) => i.id);
    for (const id of [...otherSeed.personalIds, ...otherSeed.orgIds]) expect(ids).not.toContain(id);
    expect((await getStats(token, '?scope=all')).body.data.stats.totalInterviews).toBe(5);
    expect((await getUserStats(token, '?scope=all')).body.data.totalInterviews).toBe(5);
  });

  it('[TC-IV-P2D-006] an institute-assigned attempt hidden from the personal history keeps its own report reachable by the candidate (no access change)', async () => {
    const { user, token } = await createUserWithToken({ label: 'p2d-org-report' });
    const { orgIds } = await seedMixedInterviews(user._id, new Types.ObjectId());
    expect((await getHistory(token)).body.data.interviews.map((i: { id: string }) => i.id)).not.toContain(orgIds[0]);
    const res = await api().get(`/api/v1/interview/report/${orgIds[0]}`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data.report.interview.id).toBe(orgIds[0]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// QA-BL-074 follow-up — bounded final-report retry backoff
// ---------------------------------------------------------------------------------------------------------------

const viewReport = (token: string, id: string) => api().get(`/api/v1/interview/report/${id}`).set(authHeader(token));
const failFinalReport = () => ai.override({ match: PROMPT.finalReport, status: 400, error: 'QA final report failure' });
const reportCalls = () => ai.callsMatching(PROMPT.finalReport);
const stateOf = async (id: string) => (await Interview.findById(id).lean())!.reportGeneration;
/** Simulates the backoff window having passed. */
const elapseBackoff = (id: string) => Interview.updateOne({ _id: id }, { $set: { 'reportGeneration.nextRetryAt': new Date(Date.now() - 1000) } });

describe('QA-BL-074 follow-up: bounded final-report retry backoff', () => {
  it('[TC-RPT-P2D-001] a failed generation records a persisted failure marker and the view reports pending_retry with retryAfter', async () => {
    const { token } = await createUserWithToken({ label: 'p2d-rpt-mark' });
    const id = await runCompletedInterview(token, 1);
    failFinalReport();
    const before = Date.now();
    const res = await viewReport(token, id);
    expect(res.status).toBe(200);
    const r = res.body.data.report;
    expect(r.finalReport).toBeUndefined();
    expect(r.interview.status).toBe('completed');
    expect(r.reportStatus).toBe('pending_retry');
    expect(r.reportGeneration).toMatchObject({ status: 'pending_retry', failedAttempts: 1, maxAutomaticAttempts: REPORT_GENERATION_MAX_AUTOMATIC_ATTEMPTS });
    expect(r.reportGeneration.retryAfterSeconds).toBeGreaterThan(0);
    expect(r.reportGeneration.retryAfterSeconds).toBeLessThanOrEqual(REPORT_GENERATION_RETRY_BASE_DELAY_MS / 1000);
    expect(reportCalls()).toBe(1);

    const state = await stateOf(id);
    expect(state!.failedAttempts).toBe(1);
    expect(state!.lastFailedAt!.getTime()).toBeGreaterThanOrEqual(before);
    const delay = state!.nextRetryAt!.getTime() - state!.lastFailedAt!.getTime();
    expect(delay).toBe(REPORT_GENERATION_RETRY_BASE_DELAY_MS);
    expect(new Date(r.reportGeneration.retryAfter).getTime()).toBe(state!.nextRetryAt!.getTime());
    expect(state!.lastErrorCode).toBeTruthy();
    // The claim is released after the attempt.
    expect(state!.claimToken).toBeUndefined();
    expect(state!.claimedUntil).toBeUndefined();
  });

  it('[TC-RPT-P2D-002] repeated views inside the backoff window make no provider call, even once the provider has recovered', async () => {
    const { token } = await createUserWithToken({ label: 'p2d-rpt-quiet' });
    const id = await runCompletedInterview(token, 1);
    failFinalReport();
    await viewReport(token, id);
    expect(reportCalls()).toBe(1);
    ai.installStandardFixtures();
    for (let i = 0; i < 3; i++) {
      const res = await viewReport(token, id);
      expect(res.status).toBe(200);
      expect(res.body.data.report.reportStatus).toBe('pending_retry');
      expect(res.body.data.report.finalReport).toBeUndefined();
    }
    expect(reportCalls()).toBe(1);
    expect((await stateOf(id))!.failedAttempts).toBe(1);
  });

  it('[TC-RPT-P2D-003] after nextRetryAt has passed the next view retries once; a second failure doubles the delay', async () => {
    const { token } = await createUserWithToken({ label: 'p2d-rpt-retry' });
    const id = await runCompletedInterview(token, 1);
    failFinalReport();
    await viewReport(token, id);
    await elapseBackoff(id);
    const res = await viewReport(token, id);
    expect(res.status).toBe(200);
    expect(reportCalls()).toBe(2);
    const state = await stateOf(id);
    expect(state!.failedAttempts).toBe(2);
    expect(state!.nextRetryAt!.getTime() - state!.lastFailedAt!.getTime()).toBe(2 * REPORT_GENERATION_RETRY_BASE_DELAY_MS);
    expect(res.body.data.report.reportGeneration.failedAttempts).toBe(2);
  });

  it('[TC-RPT-P2D-004] the maximum number of automatic attempts stops retries: status failed, no further provider calls even after time passes', async () => {
    const { token } = await createUserWithToken({ label: 'p2d-rpt-max' });
    const id = await runCompletedInterview(token, 1);
    failFinalReport();
    await viewReport(token, id);
    // Fast-forward to the last allowed attempt.
    await Interview.updateOne(
      { _id: id },
      { $set: { 'reportGeneration.failedAttempts': REPORT_GENERATION_MAX_AUTOMATIC_ATTEMPTS - 1, 'reportGeneration.nextRetryAt': new Date(Date.now() - 1000) } }
    );
    const last = await viewReport(token, id);
    expect(reportCalls()).toBe(2);
    expect(last.body.data.report.reportStatus).toBe('failed');
    expect(last.body.data.report.reportGeneration.retryAfter).toBeUndefined();
    const state = await stateOf(id);
    expect(state!.failedAttempts).toBe(REPORT_GENERATION_MAX_AUTOMATIC_ATTEMPTS);
    expect(state!.nextRetryAt).toBeUndefined();

    ai.installStandardFixtures();
    await Interview.updateOne({ _id: id }, { $set: { 'reportGeneration.lastFailedAt': new Date(Date.now() - 24 * 3600 * 1000) } });
    for (let i = 0; i < 2; i++) {
      const res = await viewReport(token, id);
      expect(res.status).toBe(200);
      expect(res.body.data.report.reportStatus).toBe('failed');
    }
    expect(reportCalls()).toBe(2);
    expect((await Interview.findById(id).lean())!.status).toBe('completed');
  });

  it('[TC-RPT-P2D-005] a successful retry persists the report, clears the failure marker and reports ready', async () => {
    const { token } = await createUserWithToken({ label: 'p2d-rpt-clear' });
    ai.scores.push(6);
    const id = await runCompletedInterview(token, 1);
    failFinalReport();
    await viewReport(token, id);
    ai.installStandardFixtures();
    await elapseBackoff(id);
    const res = await viewReport(token, id);
    expect(res.status).toBe(200);
    expect(res.body.data.report.reportStatus).toBe('ready');
    expect(res.body.data.report.reportGeneration).toMatchObject({ status: 'ready', failedAttempts: 0 });
    expect(res.body.data.report.finalReport.overallScore).toBe(6);
    const doc = await Interview.findById(id).lean();
    expect(doc!.status).toBe('evaluated');
    expect(doc!.reportGeneration).toBeUndefined();
    // Further views are plain reads.
    await viewReport(token, id);
    expect(reportCalls()).toBe(2);
  });

  it('[TC-RPT-P2D-006] two concurrent first views of a completed interview call the provider once; both succeed and the report is persisted once', async () => {
    const { token } = await createUserWithToken({ label: 'p2d-rpt-race' });
    const id = await runCompletedInterview(token, 1);
    // Hold the provider reply so the second view arrives while the first attempt is in flight.
    ai.delays.push({ match: PROMPT.finalReport, ms: 600 });
    const responses = await Promise.all([viewReport(token, id), viewReport(token, id)]);
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    expect(reportCalls()).toBe(1);
    const statuses = responses.map((r) => r.body.data.report.reportStatus).sort();
    expect(statuses).toContain('ready');
    for (const s of statuses) expect(['ready', 'generating']).toContain(s);
    const doc = await Interview.findById(id).lean();
    expect(doc!.status).toBe('evaluated');
    expect(doc!.reportGeneration).toBeUndefined();
  });

  it('[TC-RPT-P2D-007] an unexpired claim held elsewhere blocks provider calls (generating); an expired claim (crashed holder) is taken over', async () => {
    const { token } = await createUserWithToken({ label: 'p2d-rpt-claim' });
    const id = await runCompletedInterview(token, 1);
    await Interview.updateOne(
      { _id: id },
      { $set: { reportGeneration: { failedAttempts: 0, claimToken: 'other-process', claimedUntil: new Date(Date.now() + 60_000) } } }
    );
    const blocked = await viewReport(token, id);
    expect(blocked.status).toBe(200);
    expect(blocked.body.data.report.reportStatus).toBe('generating');
    expect(reportCalls()).toBe(0);

    await Interview.updateOne({ _id: id }, { $set: { 'reportGeneration.claimedUntil': new Date(Date.now() - 1000) } });
    const taken = await viewReport(token, id);
    expect(taken.body.data.report.reportStatus).toBe('ready');
    expect(reportCalls()).toBe(1);
  });

  it('[TC-RPT-P2D-008] an in-progress interview reports not_ready and never calls the report provider', async () => {
    const { token } = await createUserWithToken({ label: 'p2d-rpt-notready' });
    const start = await startHttp(token, { ...START_BODY, totalQuestions: 2 });
    const res = await viewReport(token, start.body.data.interview.id);
    expect(res.status).toBe(200);
    expect(res.body.data.report.reportStatus).toBe('not_ready');
    expect(reportCalls()).toBe(0);
  });

  it('[TC-RPT-P2D-009] the backoff schedule doubles from the base delay and is capped at the maximum delay', () => {
    expect([1, 2, 3, 4].map(reportRetryDelayMs)).toEqual([1, 2, 4, 8].map((m) => m * REPORT_GENERATION_RETRY_BASE_DELAY_MS));
    expect(reportRetryDelayMs(30)).toBe(REPORT_GENERATION_RETRY_MAX_DELAY_MS);
    expect(reportRetryDelayMs(0)).toBe(REPORT_GENERATION_RETRY_BASE_DELAY_MS);
  });

  it('[TC-RPT-P2D-010] another user cannot trigger or observe report generation for someone else\'s interview (404, no provider call)', async () => {
    const { token } = await createUserWithToken({ label: 'p2d-rpt-owner' });
    const { token: otherToken } = await createUserWithToken({ label: 'p2d-rpt-other' });
    const id = await runCompletedInterview(token, 1);
    const res = await viewReport(otherToken, id);
    expect(res.status).toBe(404);
    expect(reportCalls()).toBe(0);
    expect((await Interview.findById(id).lean())!.reportGeneration).toBeUndefined();
  });
});
