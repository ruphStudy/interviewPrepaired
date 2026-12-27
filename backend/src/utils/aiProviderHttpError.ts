import { AIProviderError } from '../ai/errorClassification';
import { ApiError } from './ApiError';

/** Fixed, provider-neutral message for an AI stage that failed because of the AI provider (never the provider's text). */
export const AI_PROVIDER_UNAVAILABLE_MESSAGE = 'The AI service is temporarily unavailable. Please try again shortly.';

/**
 * QA-BL-098 — AIProviderError is a plain Error, so the global error handler would answer it as an unknown 500 and,
 * outside production, echo the provider's raw message ("OpenAI API error: ..."). An AI stage that fails because of the
 * provider is an upstream failure: answer 502 with a fixed safe message and the classified code (AI_TIMEOUT,
 * AI_RATE_LIMITED, ...) so a client can branch on it. Anything else (an ApiError the stage threw on purpose, e.g. a
 * structurally invalid AI result, or a genuine application fault) is returned unchanged.
 *
 * Call it where a stage rethrows after releasing its claim (`throw toClientSafeAIError(error)`), so the failed-row
 * release and retry behaviour stay exactly as before.
 */
export function toClientSafeAIError(error: unknown): unknown {
  if (error instanceof ApiError) return error;
  if (error instanceof AIProviderError || (error as { name?: unknown } | null)?.name === 'AIProviderError') {
    const code = (error as AIProviderError).code;
    return new ApiError(502, AI_PROVIDER_UNAVAILABLE_MESSAGE, undefined, typeof code === 'string' ? code : 'AI_PROVIDER_ERROR');
  }
  return error;
}
