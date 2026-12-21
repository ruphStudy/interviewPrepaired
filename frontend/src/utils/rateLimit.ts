/**
 * HTTP 429 helpers (BUG-001). The backend's 429 body is
 * `{ success:false, message, code, retryAfterSeconds }` and `message`
 * already includes the retry duration; these helpers only build a
 * readable message when that body is missing (e.g. an older backend, a
 * proxy-generated 429, or a non-JSON body), so the UI never shows axios's
 * raw "Request failed with status code 429".
 */

/** "45 seconds" / "1 minute" / "14 minutes" / "2 hours" — rounded up, matching the backend. */
export function formatRetryAfter(seconds: number): string {
  const safe = Math.max(1, Math.ceil(seconds));
  if (safe < 60) return `${safe} second${safe === 1 ? '' : 's'}`;
  const minutes = Math.ceil(safe / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.ceil(minutes / 60);
  return `${hours} hour${hours === 1 ? '' : 's'}`;
}

function readRetryAfterSeconds(error: any): number | null {
  const fromBody = Number(error?.response?.data?.retryAfterSeconds);
  if (Number.isFinite(fromBody) && fromBody > 0) return fromBody;

  const headers = error?.response?.headers;
  const raw = typeof headers?.get === 'function' ? headers.get('retry-after') : headers?.['retry-after'];
  const fromHeader = Number(raw);
  if (Number.isFinite(fromHeader) && fromHeader > 0) return fromHeader;

  return null;
}

/** A user-facing message for an axios 429 error, or null when `error` is not a 429. */
export function getRateLimitMessage(error: any): string | null {
  if (error?.response?.status !== 429) return null;

  const data = error.response.data;
  if (data && typeof data === 'object' && typeof data.message === 'string' && data.message.trim()) {
    return data.message;
  }

  const seconds = readRetryAfterSeconds(error);
  return seconds
    ? `Too many requests. Please try again in ${formatRetryAfter(seconds)}.`
    : 'Too many requests. Please wait a few minutes and try again.';
}
