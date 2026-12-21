/**
 * PR-OPS-AI-1 — classification of OpenAI SDK errors into stable internal
 * codes, and the ApiError-mapping helper used by InterviewService/
 * InterviewAnswerOrchestratorService's catch blocks.
 */

import { ApiError } from '../../utils/ApiError';
import {
  AIProviderError,
  classifyOpenAIError,
  toAIAwareApiError,
  AI_ERROR_USER_MESSAGES,
  AI_ERROR_HTTP_STATUS,
} from '../errorClassification';

describe('classifyOpenAIError', () => {
  it('classifies an empty/no-content response as AI_INVALID_RESPONSE', () => {
    expect(classifyOpenAIError(new Error('No response from OpenAI'))).toBe('AI_INVALID_RESPONSE');
  });

  it('classifies a JSON-parse failure as AI_INVALID_RESPONSE', () => {
    expect(classifyOpenAIError(new Error('Failed to parse AI response as JSON'))).toBe('AI_INVALID_RESPONSE');
  });

  it('classifies an APIConnectionTimeoutError as AI_TIMEOUT', () => {
    const error = { name: 'APIConnectionTimeoutError', message: 'Request timed out.' };
    expect(classifyOpenAIError(error)).toBe('AI_TIMEOUT');
  });

  it('classifies a generic APIConnectionError (network failure) as AI_PROVIDER_ERROR', () => {
    const error = { name: 'APIConnectionError', message: 'Connection error.' };
    expect(classifyOpenAIError(error)).toBe('AI_PROVIDER_ERROR');
  });

  it('classifies a 429 with insufficient_quota as AI_QUOTA_EXCEEDED, not a plain rate limit', () => {
    const error = { status: 429, code: 'insufficient_quota', message: 'You exceeded your current quota.' };
    expect(classifyOpenAIError(error)).toBe('AI_QUOTA_EXCEEDED');
  });

  it('classifies a plain 429 (no insufficient_quota code) as AI_RATE_LIMITED', () => {
    const error = { status: 429, message: 'Rate limit reached.' };
    expect(classifyOpenAIError(error)).toBe('AI_RATE_LIMITED');
  });

  it('classifies a 401 as AI_AUTH_FAILED (invalid/missing API key)', () => {
    const error = { status: 401, message: 'Incorrect API key provided.' };
    expect(classifyOpenAIError(error)).toBe('AI_AUTH_FAILED');
  });

  it('classifies a 403 as AI_AUTH_FAILED too', () => {
    const error = { status: 403, message: 'Forbidden.' };
    expect(classifyOpenAIError(error)).toBe('AI_AUTH_FAILED');
  });

  it('classifies any 5xx as AI_PROVIDER_ERROR', () => {
    expect(classifyOpenAIError({ status: 500, message: 'Internal server error.' })).toBe('AI_PROVIDER_ERROR');
    expect(classifyOpenAIError({ status: 503, message: 'Service unavailable.' })).toBe('AI_PROVIDER_ERROR');
  });

  it('falls back to AI_UNKNOWN for anything unrecognized (e.g. an unsupported/invalid model config, 400/404)', () => {
    expect(classifyOpenAIError({ status: 404, message: 'model not found' })).toBe('AI_UNKNOWN');
    expect(classifyOpenAIError(new Error('totally unrelated error'))).toBe('AI_UNKNOWN');
    expect(classifyOpenAIError(null)).toBe('AI_UNKNOWN');
    expect(classifyOpenAIError(undefined)).toBe('AI_UNKNOWN');
  });
});

describe('AIProviderError', () => {
  it('carries the classified code and the original message, and is a real Error', () => {
    const err = new AIProviderError('AI_TIMEOUT', 'OpenAI API error: timed out');
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('AI_TIMEOUT');
    expect(err.message).toBe('OpenAI API error: timed out');
    expect(err.name).toBe('AIProviderError');
  });
});

describe('toAIAwareApiError', () => {
  it('maps an AIProviderError to a 503 ApiError with the SAME code and a safe, non-technical user-facing message (never the raw provider text)', () => {
    const raw = new AIProviderError('AI_RATE_LIMITED', 'OpenAI API error: Rate limit reached for requests');
    const mapped = toAIAwareApiError(raw, 'Failed to submit answer');

    expect(mapped).toBeInstanceOf(ApiError);
    expect(mapped.statusCode).toBe(AI_ERROR_HTTP_STATUS);
    expect(mapped.code).toBe('AI_RATE_LIMITED');
    expect(mapped.message).toBe(AI_ERROR_USER_MESSAGES.AI_RATE_LIMITED);
    expect(mapped.message).not.toMatch(/Rate limit reached for requests/);
  });

  it('every AI error code maps to a 503, never a 500 — always retryable, never conflated with a genuine app bug', () => {
    for (const code of ['AI_TIMEOUT', 'AI_RATE_LIMITED', 'AI_QUOTA_EXCEEDED', 'AI_AUTH_FAILED', 'AI_PROVIDER_ERROR', 'AI_INVALID_RESPONSE', 'AI_UNKNOWN'] as const) {
      const mapped = toAIAwareApiError(new AIProviderError(code, 'x'), 'fallback');
      expect(mapped.statusCode).toBe(503);
      expect(mapped.code).toBe(code);
    }
  });

  it('passes an ALREADY-shaped ApiError through completely unchanged — never downgrades/mangles a nested 409/404/etc. into a generic 500', () => {
    const original = new ApiError(409, 'This question is no longer the active interview question', undefined, 'INTERVIEW_QUESTION_STALE');
    const mapped = toAIAwareApiError(original, 'Failed to submit answer');
    expect(mapped).toBe(original);
    expect(mapped.statusCode).toBe(409);
    expect(mapped.code).toBe('INTERVIEW_QUESTION_STALE');
  });

  it('falls back to the existing 500 + message convention for a plain, non-AI, non-ApiError failure — completely unchanged behavior', () => {
    const mapped = toAIAwareApiError(new Error('Unexpected DB write failure'), 'Failed to submit answer');
    expect(mapped.statusCode).toBe(500);
    expect(mapped.message).toBe('Failed to submit answer: Unexpected DB write failure');
    expect(mapped.code).toBeUndefined();
  });

  it('handles a non-Error thrown value safely', () => {
    const mapped = toAIAwareApiError('a string was thrown', 'Failed to submit answer');
    expect(mapped.statusCode).toBe(500);
    expect(mapped.message).toBe('Failed to submit answer: Unknown error');
  });
});
