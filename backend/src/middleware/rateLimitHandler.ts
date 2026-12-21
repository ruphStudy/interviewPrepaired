import { Request, Response, NextFunction } from 'express';
import type { Options } from 'express-rate-limit';
import { logWarn } from './logger';

/**
 * Shared HTTP 429 handler for every express-rate-limit limiter (BUG-001).
 *
 * Only changes HOW a rejection is reported — never whether one happens:
 * each limiter keeps its own windowMs/max. Responds with the same JSON
 * envelope as errorHandler (`success`/`message`/`code`/`requestId`) plus
 * `retryAfterSeconds`, and the human-readable message itself carries the
 * retry duration so every existing frontend `response.data.message`
 * consumer shows it without further changes.
 */

export const DEFAULT_RATE_LIMIT_CODE = 'RATE_LIMITED';

/** "45 seconds" / "1 minute" / "14 minutes" / "2 hours" — always rounded UP so we never tell a user to retry too early. */
export function formatRetryAfter(seconds: number): string {
  const safe = Math.max(1, Math.ceil(seconds));
  if (safe < 60) return `${safe} second${safe === 1 ? '' : 's'}`;
  const minutes = Math.ceil(safe / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.ceil(minutes / 60);
  return `${hours} hour${hours === 1 ? '' : 's'}`;
}

/** Seconds until this client's window resets, falling back to the full window when the store gives no reset time. */
export function computeRetryAfterSeconds(req: Request, windowMs: number, now: number = Date.now()): number {
  const resetTime = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime;
  const ms = resetTime instanceof Date ? resetTime.getTime() - now : windowMs;
  return Math.max(1, Math.ceil(ms / 1000));
}

/**
 * Path for logs with opaque values masked — several rate-limited routes
 * carry secrets in the URL (verify-email/:token, reset-password/:token,
 * organization-invitations/:token). Query strings are dropped entirely;
 * an opaque-looking segment (long and containing a digit — tokens,
 * ObjectIds — or very long) is replaced, so route names like
 * `organization-invitations` and `v1` stay readable.
 */
export function sanitizePathForLog(originalUrl: string): string {
  const path = (originalUrl || '').split('?')[0];
  return path
    .split('/')
    .map((segment) => ((segment.length >= 16 && /\d/.test(segment)) || segment.length >= 32 ? ':param' : segment))
    .join('/');
}

export interface RateLimitHandlerConfig {
  /** Short limiter name for logs, e.g. 'global', 'login'. */
  limiter: string;
  /** Sentence shown to the user, WITHOUT the retry clause — appended automatically. */
  message: string;
  code?: string;
}

export function createRateLimitHandler(config: RateLimitHandlerConfig) {
  const code = config.code || DEFAULT_RATE_LIMIT_CODE;

  return (req: Request, res: Response, _next: NextFunction, options: Options): void => {
    const retryAfterSeconds = computeRetryAfterSeconds(req, options.windowMs);
    const requestId = req.requestId;

    // Never the IP, headers, body or raw URL — only what's needed to see
    // which limiter fired, on what route, and for how long.
    logWarn('rate_limited', {
      limiter: config.limiter,
      code,
      method: req.method,
      route: sanitizePathForLog(req.originalUrl),
      retryAfterSeconds,
      ...(requestId ? { requestId } : {}),
    });

    if (res.headersSent) return;

    // express-rate-limit already sets Retry-After/RateLimit-* when
    // standardHeaders is on; set Retry-After here too so it is always present.
    res.setHeader('Retry-After', String(retryAfterSeconds));
    res.status(options.statusCode).json({
      success: false,
      message: `${config.message} Please try again in ${formatRetryAfter(retryAfterSeconds)}.`,
      code,
      retryAfterSeconds,
      ...(requestId ? { requestId } : {}),
    });
  };
}
