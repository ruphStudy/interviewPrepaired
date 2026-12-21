/**
 * PR-OPS-AI-1 — cost/token tracking correctness. `recordAIUsage` is
 * `AIUsageService`'s single persistence entry point (called by
 * OpenAIService.callOpenAI right after every real response) — these tests
 * verify the actual pricing arithmetic and the "never fabricate a cost for
 * an unpriced model" contract directly, since no existing test exercises
 * this math (interview.regression.creditUsage.test.ts only verifies WHEN
 * recordAIUsage is/isn't called, never what it computes).
 */

jest.mock('../../models/interview.model', () => ({
  __esModule: true,
  default: { updateOne: jest.fn().mockResolvedValue({}) },
}));

import Interview from '../../models/interview.model';
import { recordAIUsage } from '../AIUsageService';

const mockUpdateOne = Interview.updateOne as jest.Mock;

describe('recordAIUsage — pricing arithmetic', () => {
  beforeEach(() => jest.clearAllMocks());

  it('computes a real USD cost for a known/priced model (gpt-4o-mini)', async () => {
    await recordAIUsage({
      interviewId: '507f1f77bcf86cd799439011',
      operation: 'question-generation',
      model: 'gpt-4o-mini',
      promptTokens: 1_000_000,
      cachedTokens: 0,
      completionTokens: 1_000_000,
      totalTokens: 2_000_000,
    });

    const [, update] = mockUpdateOne.mock.calls[0];
    const pushed = update.$push['aiUsage.calls'];
    expect(pushed.pricingStatus).toBe('calculated');
    // 1M input tokens @ $0.15/1M + 1M output tokens @ $0.60/1M = $0.75
    expect(pushed.totalCostUsd).toBeCloseTo(0.75, 6);
    expect(update.$inc['aiUsage.totals.pricingCompleteCallCount']).toBe(1);
  });

  it('accounts for cached input tokens at the cheaper cached rate, never double-billing them as full-price input', async () => {
    await recordAIUsage({
      interviewId: '507f1f77bcf86cd799439011',
      operation: 'answer-evaluation',
      model: 'gpt-4o-mini',
      promptTokens: 1_000_000,
      cachedTokens: 1_000_000, // ALL input tokens were cached
      completionTokens: 0,
      totalTokens: 1_000_000,
    });

    const [, update] = mockUpdateOne.mock.calls[0];
    const pushed = update.$push['aiUsage.calls'];
    // Non-cached input = 0, so inputCostUsd must be 0 — only the cached rate applies.
    expect(pushed.inputCostUsd).toBe(0);
    expect(pushed.cachedInputCostUsd).toBeCloseTo(0.075, 6); // 1M cached @ $0.075/1M
  });

  it('never fabricates a cost for an unpriced/unknown model — cost is exactly 0 with pricingStatus "unknown", not a guess', async () => {
    await recordAIUsage({
      interviewId: '507f1f77bcf86cd799439011',
      operation: 'question-generation',
      model: 'some-future-unpriced-model',
      promptTokens: 500,
      cachedTokens: 0,
      completionTokens: 500,
      totalTokens: 1000,
    });

    const [, update] = mockUpdateOne.mock.calls[0];
    const pushed = update.$push['aiUsage.calls'];
    expect(pushed.pricingStatus).toBe('unknown');
    expect(pushed.totalCostUsd).toBe(0);
    expect(pushed.inputCostUsd).toBe(0);
    expect(pushed.outputCostUsd).toBe(0);
    // Tokens are still tracked even when cost cannot be — the two are independent.
    expect(pushed.inputTokens).toBe(500);
    expect(pushed.outputTokens).toBe(500);
    expect(pushed.totalTokens).toBe(1000);
    expect(update.$inc['aiUsage.totals.pricingCompleteCallCount']).toBe(0);
  });

  it('attributes every call to its operation and (when present) questionIndex', async () => {
    await recordAIUsage({
      interviewId: '507f1f77bcf86cd799439011',
      operation: 'answer-evaluation',
      model: 'gpt-4o-mini',
      questionIndex: 3,
      promptTokens: 100,
      cachedTokens: 0,
      completionTokens: 50,
      totalTokens: 150,
    });

    const [filter, update] = mockUpdateOne.mock.calls[0];
    expect(filter._id.toString()).toBe('507f1f77bcf86cd799439011');
    const pushed = update.$push['aiUsage.calls'];
    expect(pushed.operation).toBe('answer-evaluation');
    expect(pushed.questionIndex).toBe(3);
    expect(pushed.model).toBe('gpt-4o-mini');
  });

  it('always increments the running totals by exactly this one call\'s tokens (additive, never a running recompute)', async () => {
    await recordAIUsage({
      interviewId: '507f1f77bcf86cd799439011',
      operation: 'final-report-generation',
      model: 'gpt-4o-mini',
      promptTokens: 200,
      cachedTokens: 20,
      completionTokens: 80,
      totalTokens: 300,
    });

    const [, update] = mockUpdateOne.mock.calls[0];
    expect(update.$inc['aiUsage.totals.inputTokens']).toBe(200);
    expect(update.$inc['aiUsage.totals.cachedInputTokens']).toBe(20);
    expect(update.$inc['aiUsage.totals.outputTokens']).toBe(80);
    expect(update.$inc['aiUsage.totals.totalTokens']).toBe(300);
    expect(update.$inc['aiUsage.totals.callCount']).toBe(1);
  });

  it('never throws when persistence fails — cost bookkeeping is best-effort and must never fail the underlying AI response', async () => {
    mockUpdateOne.mockRejectedValueOnce(new Error('DB unavailable'));
    await expect(
      recordAIUsage({
        interviewId: '507f1f77bcf86cd799439011',
        operation: 'question-generation',
        model: 'gpt-4o-mini',
        promptTokens: 10,
        cachedTokens: 0,
        completionTokens: 10,
        totalTokens: 20,
      })
    ).resolves.toBeUndefined();
  });
});
