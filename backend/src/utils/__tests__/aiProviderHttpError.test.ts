import { AIProviderError } from '../../ai/errorClassification';
import { ApiError } from '../ApiError';
import { AI_PROVIDER_UNAVAILABLE_MESSAGE, toClientSafeAIError } from '../aiProviderHttpError';

describe('toClientSafeAIError (QA-BL-098)', () => {
  it('[TC-AI-P2CE-001] QA-BL-098: an AIProviderError becomes a 502 ApiError with a fixed message and the classified code, never the provider text', () => {
    for (const code of ['AI_TIMEOUT', 'AI_RATE_LIMITED', 'AI_PROVIDER_ERROR', 'AI_UNKNOWN'] as const) {
      const mapped = toClientSafeAIError(new AIProviderError(code, 'OpenAI API error: 400 secret provider detail'));
      expect(mapped).toBeInstanceOf(ApiError);
      expect(mapped).toMatchObject({ statusCode: 502, message: AI_PROVIDER_UNAVAILABLE_MESSAGE, code });
      expect((mapped as ApiError).message).not.toContain('secret provider detail');
    }
  });

  it('[TC-AI-P2CE-002] QA-BL-098: an intentional ApiError (e.g. a structurally invalid AI result) and a non-AI error pass through unchanged', () => {
    const intentional = new ApiError(502, 'Follow-up routing decision was structurally invalid');
    expect(toClientSafeAIError(intentional)).toBe(intentional);
    const notFound = new ApiError(404, 'Interview session not found');
    expect(toClientSafeAIError(notFound)).toBe(notFound);
    const bug = new TypeError('Cannot read properties of undefined');
    expect(toClientSafeAIError(bug)).toBe(bug);
  });
});
