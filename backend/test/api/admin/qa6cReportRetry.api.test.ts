/**
 * QA-6C — QA-BL-433 (approved policy): a Super Admin may manually retry a final report that is terminal ('failed')
 * after the automatic attempts. Audited (who, when, interview, reason, outcome), rate-limited from the persisted
 * audit rows (per admin per hour, per report per day) and duplicate-protected (atomic reset; no retry while one is
 * generating). The AI provider is the local OpenAI mock (never a real provider).
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createUser, tokenFor } from '../helpers/factories';
import Interview from '../../../src/models/interview.model';
import { InterviewReportRetryAudit } from '../../../src/models/InterviewReportRetryAudit.model';
import {
  REPORT_GENERATION_MAX_AUTOMATIC_ATTEMPTS,
  REPORT_MANUAL_RETRY_ADMIN_HOURLY_LIMIT,
  REPORT_MANUAL_RETRY_PER_REPORT_DAILY_LIMIT,
} from '../../../src/constants/interviewReportGeneration';
import { AIScript, PROMPT, startInterviewAI, stopInterviewAI } from '../interview/fixtures';

let ai: AIScript;
beforeAll(async () => {
  ai = await startInterviewAI();
});
afterAll(async () => {
  await stopInterviewAI(ai);
});
afterEach(() => ai.installStandardFixtures());

const retryUrl = (id: string) => `/api/v1/admin/interviews/${id}/report/retry`;
const REASON = 'Provider outage resolved, retrying';

async function terminalInterview(overrides: Record<string, unknown> = {}): Promise<{ id: string; ownerToken: string; ownerId: Types.ObjectId }> {
  const user = await createUser({ label: 'q6c-report-owner' });
  const _id = new Types.ObjectId();
  const evaluation = { dimensions: [{ name: 'technical', label: 'Technical', score: 7, description: 'ok' }], overallScore: 7, strengths: ['Clear'], weaknesses: ['Depth'], suggestions: ['Examples'], missingPoints: [] };
  await Interview.collection.insertOne({
    _id,
    userId: user._id,
    topic: 'JavaScript',
    difficulty: 'intermediate',
    experienceYears: 2,
    interviewMode: 'uploaded',
    status: 'completed',
    totalQuestions: 1,
    currentQuestion: 1,
    questions: [{ questionText: 'What is a closure in JavaScript?', questionType: 'technical', expectedPoints: [], answerText: 'A function with its scope.', answeredAt: new Date(), evaluation }],
    reportGeneration: { failedAttempts: REPORT_GENERATION_MAX_AUTOMATIC_ATTEMPTS, lastFailedAt: new Date(), lastErrorCode: 'AI_PROVIDER_ERROR' },
    completedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });
  return { id: _id.toString(), ownerToken: await tokenFor(user), ownerId: user._id as Types.ObjectId };
}

async function superAdmin(label = 'q6c-retry-admin') {
  const user = await createUser({ label, role: 'admin' });
  return { user, token: await tokenFor(user) };
}

describe('QA-BL-433 (QA-6C approved policy) — Super Admin manual retry of a terminal report', () => {
  it('[TC-QA6C-POL-016] QA-BL-433: only a Super Admin may retry (401/403 otherwise); the reason is 5-300 characters; an unknown interview is 404; a report that is not terminal-failed is 409 REPORT_RETRY_NOT_ALLOWED — no provider call, no audit row', async () => {
    const { id, ownerToken } = await terminalInterview();
    const admin = await superAdmin();
    const calls = ai.callsMatching(PROMPT.finalReport);
    expect((await api().post(retryUrl(id)).send({ reason: REASON })).status).toBe(401);
    expect((await api().post(retryUrl(id)).set(authHeader(ownerToken)).send({ reason: REASON })).status).toBe(403);
    for (const reason of [undefined, '', 'abcd', '    x   ', 'x'.repeat(301)]) {
      const res = await api().post(retryUrl(id)).set(authHeader(admin.token)).send(reason === undefined ? {} : { reason });
      expect([reason, res.status]).toEqual([reason, 400]);
    }
    expect((await api().post(retryUrl(new Types.ObjectId().toString())).set(authHeader(admin.token)).send({ reason: REASON })).status).toBe(404);

    const pending = await terminalInterview({ reportGeneration: { failedAttempts: 2, lastFailedAt: new Date() } });
    const notFailed = await api().post(retryUrl(pending.id)).set(authHeader(admin.token)).send({ reason: REASON });
    expect(notFailed.status).toBe(409);
    expect(notFailed.body.code).toBe('REPORT_RETRY_NOT_ALLOWED');
    const held = await terminalInterview({ evaluationHold: { status: 'held', reason: 'organization_suspended', holdId: 'h1', heldAt: new Date() } });
    const heldRes = await api().post(retryUrl(held.id)).set(authHeader(admin.token)).send({ reason: REASON });
    expect(heldRes.status).toBe(409);
    expect(heldRes.body.code).toBe('REPORT_RETRY_NOT_ALLOWED');

    expect(ai.callsMatching(PROMPT.finalReport)).toBe(calls);
    expect(await InterviewReportRetryAudit.countDocuments({ interviewId: { $in: [id, pending.id, held.id].map((x) => new Types.ObjectId(x)) } })).toBe(0);
  });

  it('[TC-QA6C-POL-017] QA-BL-433: a Super Admin retry runs exactly one provider attempt, the report becomes ready, and the audit row records who, when, which interview, the reason and the outcome; a second retry is refused (409, report ready)', async () => {
    const { id, ownerId } = await terminalInterview();
    const admin = await superAdmin();
    const calls = ai.callsMatching(PROMPT.finalReport);
    const res = await api().post(retryUrl(id)).set(authHeader(admin.token)).send({ reason: `  ${REASON}  ` });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ interviewId: id, outcome: 'report_ready', reportGeneration: { status: 'ready' } });
    expect(ai.callsMatching(PROMPT.finalReport) - calls).toBe(1);
    const stored = (await Interview.findById(id).lean())!;
    expect(stored.finalReport).toBeDefined();
    expect(stored.reportGeneration).toBeUndefined();

    const rows = await InterviewReportRetryAudit.find({ interviewId: new Types.ObjectId(id) }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'succeeded', outcome: 'report_ready', reason: REASON, failedAttemptsBefore: REPORT_GENERATION_MAX_AUTOMATIC_ATTEMPTS });
    expect(rows[0].actorUserId.toString()).toBe(admin.user._id.toString());
    expect(rows[0].interviewUserId!.toString()).toBe(ownerId.toString());
    expect(rows[0].createdAt).toBeInstanceOf(Date);
    expect(rows[0].completedAt).toBeInstanceOf(Date);
    expect(res.body.data.auditId).toBe(rows[0]._id.toString());

    const again = await api().post(retryUrl(id)).set(authHeader(admin.token)).send({ reason: REASON });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('REPORT_RETRY_NOT_ALLOWED');
    expect(ai.callsMatching(PROMPT.finalReport) - calls).toBe(1);
  });

  it('[TC-QA6C-POL-018] QA-BL-433: when the provider fails again, the single attempt is recorded and the report returns to terminal "failed"; the audit row says failed / still_failed', async () => {
    const { id } = await terminalInterview();
    const admin = await superAdmin();
    ai.override({ match: PROMPT.finalReport, status: 400, error: 'QA final report failure' });
    const calls = ai.callsMatching(PROMPT.finalReport);
    const res = await api().post(retryUrl(id)).set(authHeader(admin.token)).send({ reason: REASON });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ outcome: 'still_failed', reportGeneration: { status: 'failed', failedAttempts: REPORT_GENERATION_MAX_AUTOMATIC_ATTEMPTS } });
    expect(ai.callsMatching(PROMPT.finalReport) - calls).toBeGreaterThanOrEqual(1);
    const stored = (await Interview.findById(id).lean())!;
    expect(stored.finalReport).toBeUndefined();
    expect(stored.reportGeneration).toMatchObject({ failedAttempts: REPORT_GENERATION_MAX_AUTOMATIC_ATTEMPTS });
    expect(await InterviewReportRetryAudit.findOne({ interviewId: new Types.ObjectId(id) }).lean()).toMatchObject({ status: 'failed', outcome: 'still_failed' });
  });

  it('[TC-QA6C-POL-019] QA-BL-433: two simultaneous retries of one report — exactly one runs (200), the other is refused (409), and the provider is called for one attempt only', async () => {
    const { id } = await terminalInterview();
    const a = await superAdmin('q6c-retry-a');
    const b = await superAdmin('q6c-retry-b');
    const calls = ai.callsMatching(PROMPT.finalReport);
    const results = await Promise.all([a, b].map((who) => api().post(retryUrl(id)).set(authHeader(who.token)).send({ reason: REASON })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(['REPORT_RETRY_CONFLICT', 'REPORT_RETRY_IN_PROGRESS', 'REPORT_RETRY_NOT_ALLOWED']).toContain(results.find((r) => r.status === 409)!.body.code);
    expect(ai.callsMatching(PROMPT.finalReport) - calls).toBe(1);
    expect((await Interview.findById(id).lean())!.finalReport).toBeDefined();
  });

  it('[TC-QA6C-POL-020] QA-BL-433: the persisted rate limit — a report already retried the daily maximum is 429 REPORT_RETRY_LIMIT_REACHED; an admin at the hourly maximum is 429 REPORT_RETRY_RATE_LIMITED; refused attempts are audited as rejected, are not counted and call no provider', async () => {
    const admin = await superAdmin();
    const calls = ai.callsMatching(PROMPT.finalReport);

    const capped = await terminalInterview();
    const other = await superAdmin('q6c-retry-other');
    await InterviewReportRetryAudit.insertMany(
      Array.from({ length: REPORT_MANUAL_RETRY_PER_REPORT_DAILY_LIMIT }, () => ({ actorUserId: other.user._id, interviewId: new Types.ObjectId(capped.id), reason: REASON, status: 'failed', outcome: 'still_failed' }))
    );
    const perReport = await api().post(retryUrl(capped.id)).set(authHeader(admin.token)).send({ reason: REASON });
    expect(perReport.status).toBe(429);
    expect(perReport.body.code).toBe('REPORT_RETRY_LIMIT_REACHED');

    const busy = await superAdmin('q6c-retry-busy');
    await InterviewReportRetryAudit.insertMany(
      Array.from({ length: REPORT_MANUAL_RETRY_ADMIN_HOURLY_LIMIT }, () => ({ actorUserId: busy.user._id, interviewId: new Types.ObjectId(), reason: REASON, status: 'succeeded', outcome: 'report_ready' }))
    );
    const fresh = await terminalInterview();
    const perAdmin = await api().post(retryUrl(fresh.id)).set(authHeader(busy.token)).send({ reason: REASON });
    expect(perAdmin.status).toBe(429);
    expect(perAdmin.body.code).toBe('REPORT_RETRY_RATE_LIMITED');
    // Refused attempts are recorded as rejected and never consume the allowance: another admin may still retry it.
    const rejected = await InterviewReportRetryAudit.find({ status: 'rejected' }).lean();
    expect(rejected.map((r) => r.outcome).sort()).toEqual(expect.arrayContaining(['rate_limited', 'report_limit']));
    expect(ai.callsMatching(PROMPT.finalReport)).toBe(calls);
    expect((await Interview.findById(fresh.id).lean())!.reportGeneration).toMatchObject({ failedAttempts: REPORT_GENERATION_MAX_AUTOMATIC_ATTEMPTS });

    // Old rows fall out of the window: move the capped report's rows back 25 hours and the retry is accepted.
    await InterviewReportRetryAudit.collection.updateMany({ interviewId: new Types.ObjectId(capped.id) }, { $set: { createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) } });
    expect((await api().post(retryUrl(capped.id)).set(authHeader(admin.token)).send({ reason: REASON })).status).toBe(200);
  });
});
