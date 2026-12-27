/**
 * User-facing message for a failed API request (QA-BL-143).
 *
 * The backend's validate middleware answers
 * `400 { success:false, message:"Validation Error", errors:[{ field, message }] }`.
 * The envelope `message` alone tells the user nothing, so when the body
 * carries field reasons they are shown instead. Only `errors[].message` is
 * read — never a submitted value (QA-BL-176: the backend does not echo it).
 *
 * Precedence: a 429 rate-limit message (with the backend wait time), then
 * the validation field reasons, then the envelope `message`, then `fallback`.
 */
import { getRateLimitMessage } from './rateLimit';

interface ApiErrorBody {
  message?: unknown;
  errors?: unknown;
}

function responseBody(error: unknown): ApiErrorBody | null {
  if (!error || typeof error !== 'object') return null;
  const response = (error as { response?: { data?: unknown } }).response;
  const data = response?.data;
  return data && typeof data === 'object' ? (data as ApiErrorBody) : null;
}

/** The distinct, non-empty `errors[].message` reasons of a backend validation error body, in order. */
export function getValidationErrorMessages(error: unknown): string[] {
  const errors = responseBody(error)?.errors;
  if (!Array.isArray(errors)) return [];
  const messages: string[] = [];
  for (const item of errors) {
    const message = item && typeof item === 'object' ? (item as { message?: unknown }).message : undefined;
    if (typeof message === 'string' && message.trim() && !messages.includes(message.trim())) {
      messages.push(message.trim());
    }
  }
  return messages;
}

/** A readable message for an axios error from the backend; `fallback` when the response says nothing useful. */
export function getApiErrorMessage(error: unknown, fallback: string): string {
  const rateLimited = getRateLimitMessage(error);
  if (rateLimited) return rateLimited;

  const reasons = getValidationErrorMessages(error);
  if (reasons.length === 1) return reasons[0];
  if (reasons.length > 1) return reasons.map((r) => (/[.!?]$/.test(r) ? r : `${r}.`)).join(' ');

  const message = responseBody(error)?.message;
  if (typeof message === 'string' && message.trim()) return message;
  return fallback;
}
