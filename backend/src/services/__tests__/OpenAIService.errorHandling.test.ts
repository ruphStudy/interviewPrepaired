/**
 * PR-OPS-AI-1 — OpenAIService config/timeout/retry/failure-handling
 * validation. Mocks the `openai` SDK client directly so real network calls
 * never happen. `OpenAIService` reads `process.env.OPENAI_API_KEY` inside
 * its CONSTRUCTOR (not at module-load time), so no module-registry reload
 * is needed here — each test just sets/restores the env var directly
 * around its own `new OpenAIService()` call.
 */

const mockCreate = jest.fn();
jest.mock('openai', () => {
  return jest.fn().mockImplementation(() => ({
    chat: { completions: { create: mockCreate } },
  }));
});

jest.mock('../AIUsageService', () => ({
  __esModule: true,
  recordAIUsage: jest.fn().mockResolvedValue(undefined),
}));

import { OpenAIService } from '../OpenAIService';
import OpenAIClientMock from 'openai';

const ORIGINAL_API_KEY = process.env.OPENAI_API_KEY;
const ORIGINAL_MODEL = process.env.OPENAI_MODEL;

afterAll(() => {
  if (ORIGINAL_API_KEY === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = ORIGINAL_API_KEY;
  if (ORIGINAL_MODEL === undefined) delete process.env.OPENAI_MODEL;
  else process.env.OPENAI_MODEL = ORIGINAL_MODEL;
});

describe('OpenAIService — config validation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.OPENAI_API_KEY = 'sk-test-key';
    delete process.env.OPENAI_MODEL;
  });

  it('missing OPENAI_API_KEY fails clearly at construction time, never silently proceeding with an empty key', () => {
    delete process.env.OPENAI_API_KEY;
    expect(() => new OpenAIService()).toThrow('OPENAI_API_KEY not found in environment variables');
  });

  it('never logs the actual API key value anywhere during construction', () => {
    process.env.OPENAI_API_KEY = 'sk-super-secret-value-12345';
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    new OpenAIService();
    const loggedText = logSpy.mock.calls.flat().map(String).join(' ');
    expect(loggedText).not.toMatch(/sk-super-secret-value-12345/);
    logSpy.mockRestore();
  });

  it('a valid API key constructs successfully and exposes a safe (non-secret) config snapshot', () => {
    process.env.OPENAI_MODEL = 'gpt-4o-mini';
    const service = new OpenAIService();
    const config = service.getConfig();
    expect(config.model).toBe('gpt-4o-mini');
    expect(typeof config.maxRetries).toBe('number');
    expect(typeof config.timeout).toBe('number');
  });

  it('the OpenAI client is constructed with a bounded maxRetries and timeout — never unbounded/infinite retry', () => {
    new OpenAIService();
    const OpenAIMock = OpenAIClientMock as unknown as jest.Mock;
    const lastCallArgs = OpenAIMock.mock.calls[OpenAIMock.mock.calls.length - 1][0];
    expect(lastCallArgs.maxRetries).toBe(3);
    expect(typeof lastCallArgs.timeout).toBe('number');
    expect(lastCallArgs.timeout).toBeGreaterThan(0);
  });
});

describe('OpenAIService.callOpenAI — classified, bounded failure handling', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.OPENAI_API_KEY = 'sk-test-key';
  });

  it('a rate-limit failure (429) throws an AIProviderError with code AI_RATE_LIMITED, never an infinite retry loop', async () => {
    mockCreate.mockRejectedValueOnce({ status: 429, message: 'Rate limit reached for requests' });
    const service = new OpenAIService();
    await expect(service.callOpenAI('prompt', 0.7, 100)).rejects.toMatchObject({ code: 'AI_RATE_LIMITED' });
    expect(mockCreate).toHaveBeenCalledTimes(1); // this service layer never re-calls itself; the SDK's own maxRetries handles that internally.
  });

  it('a quota-exceeded failure (429 + insufficient_quota) throws AI_QUOTA_EXCEEDED distinctly from a plain rate limit', async () => {
    mockCreate.mockRejectedValueOnce({ status: 429, code: 'insufficient_quota', message: 'You exceeded your current quota' });
    const service = new OpenAIService();
    await expect(service.callOpenAI('prompt', 0.7, 100)).rejects.toMatchObject({ code: 'AI_QUOTA_EXCEEDED' });
  });

  it('a timeout failure throws AI_TIMEOUT', async () => {
    mockCreate.mockRejectedValueOnce({ name: 'APIConnectionTimeoutError', message: 'Request timed out' });
    const service = new OpenAIService();
    await expect(service.callOpenAI('prompt', 0.7, 100)).rejects.toMatchObject({ code: 'AI_TIMEOUT' });
  });

  it('a 5xx provider failure throws AI_PROVIDER_ERROR', async () => {
    mockCreate.mockRejectedValueOnce({ status: 500, message: 'Internal server error' });
    const service = new OpenAIService();
    await expect(service.callOpenAI('prompt', 0.7, 100)).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' });
  });

  it('a network/connection failure throws AI_PROVIDER_ERROR', async () => {
    mockCreate.mockRejectedValueOnce({ name: 'APIConnectionError', message: 'Connection error' });
    const service = new OpenAIService();
    await expect(service.callOpenAI('prompt', 0.7, 100)).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' });
  });

  it('an empty/malformed response (no content) throws AI_INVALID_RESPONSE, never silently returning undefined/null as if it succeeded', async () => {
    mockCreate.mockResolvedValueOnce({ choices: [{ message: {} }], usage: undefined });
    const service = new OpenAIService();
    await expect(service.callOpenAI('prompt', 0.7, 100)).rejects.toMatchObject({ code: 'AI_INVALID_RESPONSE' });
  });

  it('a genuinely malformed (non-JSON, non-recoverable) content string throws AI_INVALID_RESPONSE rather than returning garbage', async () => {
    mockCreate.mockResolvedValueOnce({ choices: [{ message: { content: 'this is not json at all {{{' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
    const service = new OpenAIService();
    await expect(service.callOpenAI('prompt', 0.7, 100)).rejects.toMatchObject({ code: 'AI_INVALID_RESPONSE' });
  });

  it('a successful, well-formed response returns the parsed JSON and never throws', async () => {
    mockCreate.mockResolvedValueOnce({
      model: 'gpt-4o-mini',
      choices: [{ message: { content: '{"question":"Explain closures."}' } }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
    const service = new OpenAIService();
    const result = await service.callOpenAI('prompt', 0.7, 100);
    expect(result).toEqual({ question: 'Explain closures.' });
  });

  it('exposes real response metadata via the metadataSink out-param for accurate cost/token attribution', async () => {
    mockCreate.mockResolvedValueOnce({
      model: 'gpt-4o-mini',
      choices: [{ message: { content: '{"ok":true}' } }],
      usage: { prompt_tokens: 42, completion_tokens: 8, total_tokens: 50, prompt_tokens_details: { cached_tokens: 4 } },
    });
    const service = new OpenAIService();
    const sink: any = {};
    await service.callOpenAI('prompt', 0.7, 100, undefined, sink);
    expect(sink.current).toEqual({
      model: 'gpt-4o-mini',
      promptTokens: 42,
      cachedTokens: 4,
      completionTokens: 8,
      totalTokens: 50,
    });
  });

  it('never leaks the API key or full request payload in the thrown error message', async () => {
    mockCreate.mockRejectedValueOnce({ status: 401, message: 'Incorrect API key provided: sk-t***...' });
    const service = new OpenAIService();
    try {
      await service.callOpenAI('a secret candidate answer about their salary', 0.7, 100);
      fail('expected callOpenAI to throw');
    } catch (error: any) {
      expect(error.code).toBe('AI_AUTH_FAILED');
      expect(error.message).not.toMatch(/secret candidate answer about their salary/);
    }
  });
});
