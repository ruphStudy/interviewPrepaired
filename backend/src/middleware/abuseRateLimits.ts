import crypto from 'crypto';
import type { Request, Response } from 'express';
import { createRateLimitHandler } from './rateLimitHandler';
import { createRateLimiter } from './rateLimitStore';

/**
 * QA-BL-005 — focused abuse limits for the public candidate-assessment and AI interview endpoints, which previously
 * relied on the global `/api` limiter alone. Each limiter keeps its own window/max and reports through the shared 429
 * handler (same JSON envelope and Retry-After as every other limiter).
 *
 * Limits are deliberately conservative — far above what one honest candidate or learner produces — and are a product
 * setting to be confirmed (see the Phase 2C report):
 *   - token guessing: 30 failed token lookups (401/403/404/410) per IP per 15 minutes; successful requests by a
 *     candidate holding a valid link are never counted;
 *   - public assessment actions that create sessions, materialise questions, record answers or run code: 100 per
 *     invitation token per 15 minutes;
 *   - authenticated AI practice interviews: 20 starts per user per hour and 120 answers per user per 15 minutes.
 *
 * QA-BL-132: counters use the shared store in production. If it is unreachable, token guessing fails CLOSED (503);
 * the assessment-action and AI limiters (paid AI calls, session creation) degrade to an in-process fallback store with
 * the same window/max/key — still limited per instance, never unlimited (QA-6C2) — and are logged.
 */

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;

/** Statuses that mean "this token does not give you access" — the signal of token enumeration. */
const TOKEN_REJECTION_STATUSES = new Set([401, 403, 404, 410]);

/** Opaque limiter key for a raw invitation token: the token itself is never held in the limiter store. */
function hashedTokenKey(req: Request): string {
  const token = typeof req.params?.token === 'string' ? req.params.token : '';
  return `token:${crypto.createHash('sha256').update(token).digest('hex')}`;
}

/** Authenticated limiters run after `protect`; fall back to the client IP only if no user is attached. */
function userKey(req: Request): string {
  const userId = (req as Request & { user?: { id?: string; _id?: { toString(): string } } }).user;
  const id = userId?.id ?? userId?._id?.toString();
  return id ? `user:${id}` : `ip:${req.ip}`;
}

/** Public invitation routes: counts only rejected-token responses per IP, so valid candidates are never throttled. */
export const publicInvitationTokenGuessLimiter = createRateLimiter(
  {
    windowMs: FIFTEEN_MINUTES_MS,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    requestWasSuccessful: (_req: Request, res: Response) => !TOKEN_REJECTION_STATUSES.has(res.statusCode),
    handler: createRateLimitHandler({ limiter: 'publicInvitationTokenGuess', message: 'Too many invalid invitation link attempts.' }),
  },
  { name: 'publicInvitationTokenGuess', failureMode: 'closed' }
);

/** Public assessment actions with server-side cost (session creation, question materialisation, answers, code runs), per invitation token. */
export const publicAssessmentActionLimiter = createRateLimiter(
  {
    windowMs: FIFTEEN_MINUTES_MS,
    max: 100,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: hashedTokenKey,
    handler: createRateLimitHandler({ limiter: 'publicAssessmentAction', message: 'Too many assessment requests.' }),
  },
  { name: 'publicAssessmentAction', failureMode: 'fallback' }
);

/** POST /interview/start — every start creates an AI-generated session. */
export const aiInterviewStartLimiter = createRateLimiter(
  {
    windowMs: ONE_HOUR_MS,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: userKey,
    handler: createRateLimitHandler({ limiter: 'aiInterviewStart', message: 'Too many interviews started.' }),
  },
  { name: 'aiInterviewStart', failureMode: 'fallback' }
);

/** POST /interview/answer and /interview/:id/warmup-answer — every answer is evaluated by the AI provider. */
export const aiInterviewAnswerLimiter = createRateLimiter(
  {
    windowMs: FIFTEEN_MINUTES_MS,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: userKey,
    handler: createRateLimitHandler({ limiter: 'aiInterviewAnswer', message: 'Too many answers submitted.' }),
  },
  { name: 'aiInterviewAnswer', failureMode: 'fallback' }
);

/**
 * POST /interview/:id/audio — interviewer audio (Interview Experience 2.0). A cache miss is a paid TTS
 * synthesis, so the store-unavailable mode is 'fallback'. ~25-40 requests per interview; 200 per user
 * per 15 minutes leaves ample headroom for honest use (prefetch, retries, several interviews).
 */
export const interviewAudioLimiter = createRateLimiter(
  {
    windowMs: FIFTEEN_MINUTES_MS,
    max: 200,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: userKey,
    handler: createRateLimitHandler({ limiter: 'interviewAudio', message: 'Too many interviewer audio requests.' }),
  },
  { name: 'interviewAudio', failureMode: 'fallback' }
);
