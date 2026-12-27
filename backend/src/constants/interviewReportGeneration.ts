/**
 * QA-BL-074 follow-up (Phase 2D) — bounded automatic retry of the lazily generated final interview report.
 *
 * A final report is generated on the first report view of a COMPLETED interview. When that provider call fails, the
 * failure is persisted on the interview (`reportGeneration`) and further automatic attempts are spaced out by an
 * exponential backoff (BASE, doubling, capped at MAX_DELAY) and stopped altogether after MAX_AUTOMATIC_ATTEMPTS
 * failures. While a retry is not yet due, a report view returns the persisted interview state and never calls the
 * provider. One request at a time holds a time-limited claim on the interview document (CLAIM_TTL), so concurrent
 * views never run parallel provider calls; the TTL lets a claim abandoned by a crashed process expire.
 */
export const REPORT_GENERATION_RETRY_BASE_DELAY_MS = 60 * 1000; // 1 minute
export const REPORT_GENERATION_RETRY_MAX_DELAY_MS = 60 * 60 * 1000; // 1 hour
export const REPORT_GENERATION_MAX_AUTOMATIC_ATTEMPTS = 5;
/** Longer than one provider call including the client's own retries (60s timeout x up to 4 tries). */
export const REPORT_GENERATION_CLAIM_TTL_MS = 5 * 60 * 1000;

/**
 * QA-BL-433 (QA-6C approved policy) — Super Admin manual retry of a terminal ('failed') report. Each retry is one
 * paid provider call, so it is rate-limited from the persisted audit rows (multi-instance safe): at most
 * ADMIN_HOURLY_LIMIT accepted retries per Super Admin per rolling hour, and PER_REPORT_DAILY_LIMIT per interview per
 * rolling 24 hours (all admins together).
 */
export const REPORT_MANUAL_RETRY_ADMIN_HOURLY_LIMIT = 10;
export const REPORT_MANUAL_RETRY_PER_REPORT_DAILY_LIMIT = 3;

/** Exposed on GET /interview/report/:id as `reportStatus` (additive). */
export enum ReportGenerationStatus {
  /** The final report exists. */
  READY = 'ready',
  /** The interview is not finished yet: no report is expected. */
  NOT_READY = 'not_ready',
  /** Finished, no failure recorded, generation is due on the next view. */
  PENDING = 'pending',
  /** Another request currently holds the generation claim. */
  GENERATING = 'generating',
  /** A previous attempt failed; the next automatic attempt is allowed at `retryAfter`. */
  PENDING_RETRY = 'pending_retry',
  /** MAX_AUTOMATIC_ATTEMPTS failures: automatic retries have stopped. */
  FAILED = 'failed',
  /**
   * QA-BL-130: the organization is suspended (or archived), so AI evaluation and report generation are held. The
   * answers are saved; results are produced after the organization is reactivated.
   */
  HELD = 'held',
}

/** Delay before the next automatic attempt after `failedAttempts` consecutive failures (1-based). */
export function reportRetryDelayMs(failedAttempts: number): number {
  const exponent = Math.max(0, failedAttempts - 1);
  return Math.min(REPORT_GENERATION_RETRY_BASE_DELAY_MS * 2 ** exponent, REPORT_GENERATION_RETRY_MAX_DELAY_MS);
}

/**
 * QA-BL-073 follow-up (Phase 2D) — which of the caller's interviews the personal history/statistics endpoints cover.
 * `personal` (default): only the user's own B2C practice interviews (no organizationId). `all`: the explicit combined
 * view that also includes organization-owned attempts (institute assignments) where the user is the candidate.
 */
export const INTERVIEW_SCOPE_VALUES = ['personal', 'all'] as const;
export type InterviewScope = (typeof INTERVIEW_SCOPE_VALUES)[number];
export const DEFAULT_INTERVIEW_SCOPE: InterviewScope = 'personal';
