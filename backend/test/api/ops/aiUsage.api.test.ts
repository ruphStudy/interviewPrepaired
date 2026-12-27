/**
 * QA Phase 2, group A: AI usage and cost tracking. Real OpenAIService calls go to this file's own local OpenAI mock
 * (no paid call); the recorder (AIUsageService.recordAIUsage) persists actual token usage on the interview, and the
 * Super Admin usage endpoints must report exact totals, breakdowns and date filters for it.
 * Mock token counts are deterministic: prompt_tokens = ceil(prompt.length / 4), completion = ceil(content.length / 4).
 */
import OpenAIService from '../../../src/services/OpenAIService';
import { Interview } from '../../../src/models/interview.model';
import { OPENAI_MODEL_PRICING } from '../../../src/config/openaiPricing';
import { api } from '../helpers/app';
import { createUser, authHeader } from '../helpers/factories';
import { ADMIN_BASE, createSuperAdmin, seedInterview, oid } from '../admin/fixtures';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { startOpenAIMock } = require('../../../../qa/mocks/openai-server');

interface MockServer {
  baseURL: string;
  calls: Array<{ path: string }>;
  addFixture(f: Record<string, unknown>): void;
  reset(): void;
  close(): Promise<void>;
}

let mock: MockServer;
let previousBase: string | undefined;
let service: OpenAIService;

const REPLY = '{"answer":"QA deterministic reply"}';
const tokensFor = (text: string) => Math.ceil(text.length / 4);
const round8 = (v: number) => Math.round(v * 1e8) / 1e8;
const INR_PER_USD = 95;

beforeAll(async () => {
  mock = await startOpenAIMock({ port: 0 });
  previousBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL = mock.baseURL;
  service = new OpenAIService();
});
afterAll(async () => {
  process.env.OPENAI_BASE_URL = previousBase;
  await mock.close();
});
beforeEach(() => {
  mock.reset();
  mock.addFixture({ match: /QA usage prompt/, content: REPLY });
});

/** Expected USD cost of one mock call on a priced model (no cached tokens). */
function expectedCost(model: string, prompt: string): { input: number; output: number; total: number; tokensIn: number; tokensOut: number } {
  const pricing = OPENAI_MODEL_PRICING[model];
  const tokensIn = tokensFor(prompt);
  const tokensOut = tokensFor(REPLY);
  const input = round8((tokensIn / 1_000_000) * pricing.inputPerMillionUsd);
  const output = round8((tokensOut / 1_000_000) * pricing.outputPerMillionUsd);
  return { input, output, total: round8(input + output), tokensIn, tokensOut };
}

describe('Recording actual AI usage', () => {
  it('[TC-AIUSE-001] each successful call appends one priced call record and increments the interview totals exactly', async () => {
    const user = await createUser({ label: 'ai-record' });
    const interview = await seedInterview(user);
    const id = interview._id.toString();
    const p1 = 'QA usage prompt: generate question one';
    const p2 = 'QA usage prompt: evaluate the answer to question one, longer prompt text here';

    expect(await service.callOpenAI(p1, 0.2, 200, { interviewId: id, operation: 'question-generation', questionIndex: 0 })).toEqual({ answer: 'QA deterministic reply' });
    await service.callOpenAI(p2, 0.2, 200, { interviewId: id, operation: 'answer-evaluation', questionIndex: 0 });
    expect(mock.calls).toHaveLength(2);

    const stored = await Interview.findById(id).lean();
    const calls = stored!.aiUsage!.calls;
    expect(calls).toHaveLength(2);
    const model = calls[0].model;
    expect(OPENAI_MODEL_PRICING[model]).toBeDefined();
    const c1 = expectedCost(model, p1);
    const c2 = expectedCost(model, p2);
    expect(calls[0]).toMatchObject({
      operation: 'question-generation',
      questionIndex: 0,
      inputTokens: c1.tokensIn,
      cachedInputTokens: 0,
      outputTokens: c1.tokensOut,
      totalTokens: c1.tokensIn + c1.tokensOut,
      inputCostUsd: c1.input,
      outputCostUsd: c1.output,
      totalCostUsd: c1.total,
      pricingStatus: 'calculated',
    });
    expect(stored!.aiUsage!.totals).toMatchObject({
      callCount: 2,
      pricingCompleteCallCount: 2,
      inputTokens: c1.tokensIn + c2.tokensIn,
      outputTokens: c1.tokensOut + c2.tokensOut,
      totalTokens: c1.tokensIn + c1.tokensOut + c2.tokensIn + c2.tokensOut,
    });
    expect(stored!.aiUsage!.totals.totalCostUsd).toBeCloseTo(c1.total + c2.total, 10);
  });

  it('[TC-AIUSE-002] an unpriced model is recorded with its tokens, zero cost and pricingStatus unknown (never guessed)', async () => {
    const user = await createUser({ label: 'ai-unpriced' });
    const interview = await seedInterview(user);
    const prompt = 'QA usage prompt: unpriced model';
    await service.callOpenAI(prompt, 0.2, 100, { interviewId: interview._id.toString(), operation: 'memory-extraction' }, undefined, 'qa-unpriced-model');
    const stored = await Interview.findById(interview._id).lean();
    expect(stored!.aiUsage!.calls[0]).toMatchObject({ model: 'qa-unpriced-model', pricingStatus: 'unknown', totalCostUsd: 0, inputTokens: tokensFor(prompt) });
    expect(stored!.aiUsage!.totals).toMatchObject({ callCount: 1, pricingCompleteCallCount: 0, totalCostUsd: 0 });
  });

  it('[TC-AIUSE-003] a failed provider call records nothing, and a call without an interview context is not attributed anywhere', async () => {
    const user = await createUser({ label: 'ai-fail' });
    const interview = await seedInterview(user);
    mock.addFixture({ match: /QA failing prompt/, status: 400, error: 'QA forced provider rejection' });
    await expect(
      service.callOpenAI('QA failing prompt', 0.2, 100, { interviewId: interview._id.toString(), operation: 'answer-evaluation' })
    ).rejects.toMatchObject({ message: expect.stringContaining('QA forced provider rejection') });
    await service.callOpenAI('QA usage prompt: no context', 0.2, 100);
    expect((await Interview.findById(interview._id).lean())!.aiUsage).toBeUndefined();
  });

  it('[TC-AIUSE-004] concurrent calls on one interview are all counted (atomic increments, no lost update)', async () => {
    const user = await createUser({ label: 'ai-concurrent' });
    const interview = await seedInterview(user);
    const id = interview._id.toString();
    const prompts = [1, 2, 3, 4, 5].map((i) => `QA usage prompt: concurrent call ${i}`);
    await Promise.all(prompts.map((p, i) => service.callOpenAI(p, 0.2, 100, { interviewId: id, operation: 'coverage-tracking', questionIndex: i })));
    const stored = await Interview.findById(id).lean();
    expect(stored!.aiUsage!.calls).toHaveLength(5);
    const sumIn = prompts.reduce((s, p) => s + tokensFor(p), 0);
    expect(stored!.aiUsage!.totals).toMatchObject({ callCount: 5, inputTokens: sumIn, outputTokens: 5 * tokensFor(REPLY) });
  });
});

describe('Super Admin AI usage endpoints', () => {
  it('[TC-AIUSE-005] per-interview usage reports totals, INR conversion and breakdowns by operation and model', async () => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'ai-admin-interview' });
    const interview = await seedInterview(user);
    const id = interview._id.toString();
    const pa = 'QA usage prompt: first question generation';
    const pb = 'QA usage prompt: second question generation';
    const pc = 'QA usage prompt: final report generation for the interview';
    await service.callOpenAI(pa, 0.2, 100, { interviewId: id, operation: 'question-generation' });
    await service.callOpenAI(pb, 0.2, 100, { interviewId: id, operation: 'question-generation' });
    await service.callOpenAI(pc, 0.2, 100, { interviewId: id, operation: 'final-report-generation' });
    const model = (await Interview.findById(id).lean())!.aiUsage!.calls[0].model;
    const [a, b, c] = [expectedCost(model, pa), expectedCost(model, pb), expectedCost(model, pc)];

    const res = await api().get(`${ADMIN_BASE}/usage/interview/${id}`).set(authHeader(token));
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d).toMatchObject({
      interviewId: id,
      userId: user._id.toString(),
      callCount: 3,
      totalInputTokens: a.tokensIn + b.tokensIn + c.tokensIn,
      totalOutputTokens: 3 * a.tokensOut,
      cachedInputTokens: 0,
      pricingComplete: true,
    });
    expect(d.totalEstimatedCostUsd).toBeCloseTo(a.total + b.total + c.total, 10);
    expect(d.totalEstimatedCostInr).toBeCloseTo(d.totalEstimatedCostUsd * INR_PER_USD, 6);
    const qg = d.breakdownByOperation.find((e: { key: string }) => e.key === 'question-generation');
    expect(qg).toMatchObject({ callCount: 2, inputTokens: a.tokensIn + b.tokensIn });
    expect(qg.costUsd).toBeCloseTo(a.total + b.total, 10);
    expect(d.breakdownByOperation.find((e: { key: string }) => e.key === 'final-report-generation')).toMatchObject({ callCount: 1 });
    expect(d.breakdownByModel).toEqual([expect.objectContaining({ key: model, callCount: 3 })]);
  });

  it('[TC-AIUSE-006] per-user and global usage aggregate only the right interviews, count users, and honour from/to on call time', async () => {
    const { token } = await createSuperAdmin();
    const before = (await api().get(`${ADMIN_BASE}/usage`).set(authHeader(token))).body.data;
    const alice = await createUser({ label: 'ai-alice' });
    const bob = await createUser({ label: 'ai-bob' });
    const a1 = await seedInterview(alice);
    const a2 = await seedInterview(alice);
    const b1 = await seedInterview(bob);
    const p = 'QA usage prompt: aggregation';
    await service.callOpenAI(p, 0.2, 100, { interviewId: a1._id.toString(), operation: 'question-generation' });
    await service.callOpenAI(p, 0.2, 100, { interviewId: a2._id.toString(), operation: 'answer-evaluation' });
    await service.callOpenAI(p, 0.2, 100, { interviewId: b1._id.toString(), operation: 'answer-evaluation' });
    // Move a2's call into the past so the date filter can exclude it.
    await Interview.updateOne({ _id: a2._id }, { $set: { 'aiUsage.calls.0.timestamp': new Date('2026-01-15T00:00:00Z') } });

    const perCall = tokensFor(p) + tokensFor(REPLY);
    const aliceAll = await api().get(`${ADMIN_BASE}/usage/user/${alice._id}`).set(authHeader(token));
    expect(aliceAll.status).toBe(200);
    expect(aliceAll.body.data).toMatchObject({ userId: alice._id.toString(), interviewCount: 2, callCount: 2, totalTokens: 2 * perCall });
    expect(aliceAll.body.data).not.toHaveProperty('userCount');

    const aliceRecent = await api().get(`${ADMIN_BASE}/usage/user/${alice._id}?from=2026-06-01T00:00:00Z`).set(authHeader(token));
    expect(aliceRecent.body.data).toMatchObject({ interviewCount: 1, callCount: 1, totalTokens: perCall });
    expect(aliceRecent.body.data.breakdownByOperation).toEqual([expect.objectContaining({ key: 'question-generation', callCount: 1 })]);

    const aliceJanuary = await api().get(`${ADMIN_BASE}/usage/user/${alice._id}?from=2026-01-01&to=2026-01-31`).set(authHeader(token));
    expect(aliceJanuary.body.data).toMatchObject({ callCount: 1, interviewCount: 1 });
    expect(aliceJanuary.body.data.breakdownByOperation).toEqual([expect.objectContaining({ key: 'answer-evaluation' })]);

    const after = (await api().get(`${ADMIN_BASE}/usage`).set(authHeader(token))).body.data;
    expect(after.callCount - before.callCount).toBe(3);
    expect(after.interviewCount - before.interviewCount).toBe(3);
    expect(after.userCount - before.userCount).toBe(2);
    expect(after.totalTokens - before.totalTokens).toBe(3 * perCall);

    const nobody = await createUser({ label: 'ai-nobody' });
    const empty = await api().get(`${ADMIN_BASE}/usage/user/${nobody._id}`).set(authHeader(token));
    expect(empty.body.data).toMatchObject({ interviewCount: 0, callCount: 0, totalTokens: 0, estimatedCostUsd: 0, breakdownByOperation: [], breakdownByModel: [] });
  });

  it('[TC-AIUSE-007] an interview without AI usage reports zeros; unknown is 404; malformed ids and dates are 400', async () => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'ai-none' });
    const interview = await seedInterview(user);
    const zero = await api().get(`${ADMIN_BASE}/usage/interview/${interview._id}`).set(authHeader(token));
    expect(zero.status).toBe(200);
    expect(zero.body.data).toMatchObject({ callCount: 0, totalTokens: 0, totalEstimatedCostUsd: 0, pricingComplete: false, breakdownByOperation: [] });
    expect((await api().get(`${ADMIN_BASE}/usage/interview/${oid()}`).set(authHeader(token))).status).toBe(404);
    expect((await api().get(`${ADMIN_BASE}/usage/interview/xyz`).set(authHeader(token))).status).toBe(400);
    expect((await api().get(`${ADMIN_BASE}/usage/user/xyz`).set(authHeader(token))).status).toBe(400);
    expect((await api().get(`${ADMIN_BASE}/usage?from=yesterday`).set(authHeader(token))).status).toBe(400);
    expect((await api().get(`${ADMIN_BASE}/usage/user/${user._id}?to=31-12-2026`).set(authHeader(token))).status).toBe(400);
  });
});
