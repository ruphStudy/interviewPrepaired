/**
 * Generic persistent job system (PR-OPS-1/2). Mirrors the exact
 * claim/backoff/attempt-tracking pattern already proven by
 * EmailRetryService/EmailDelivery (PR-COMM-6) — deliberately NOT a second
 * competing queue technology (no Redis/BullMQ). Only job types with a
 * genuine current caller are defined below.
 */
export enum OperationalJobType {
  /** Wraps BillingAdminService.reconcileOrder (already idempotent/read-only) — for future scheduled reconciliation when a webhook never arrives. */
  PAYMENT_RECONCILIATION = 'PAYMENT_RECONCILIATION',
  /** Wraps FileStorageService.deleteFile — retries an orphaned-object delete that failed on the first (best-effort) attempt. */
  STORAGE_DELETE_RETRY = 'STORAGE_DELETE_RETRY',
  /** Sweeps a single user's subscription for currentPeriodEnd expiry via UserSubscriptionService.refreshSubscriptionStatus. */
  SUBSCRIPTION_EXPIRY = 'SUBSCRIPTION_EXPIRY',
  /** Sweeps a single organization's subscription for currentPeriodEnd expiry via OrganizationSubscriptionService.expire. */
  ORGANIZATION_SUBSCRIPTION_EXPIRY = 'ORGANIZATION_SUBSCRIPTION_EXPIRY',
  /** Wraps PrivacyExportService.generateExport — builds + uploads a user's data-export archive. */
  PRIVACY_EXPORT_GENERATION = 'PRIVACY_EXPORT_GENERATION',
  /** Wraps AccountDeletionService.processAccountDeletion — the slower/cross-collection cleanup after the synchronous delete-account request handler already revoked sessions and anonymized the User row. */
  ACCOUNT_DELETION = 'ACCOUNT_DELETION',
  /**
   * Phase 6 — STAR analysis + model-answer generation for one already-
   * answered/evaluated interview question, moved OFF InterviewService
   * .submitAnswer's synchronous critical path. Neither output is consumed
   * by NextQuestionDecisionEngine or returned in submitAnswer's response
   * (STAR was never part of that response even before Phase 6; the report
   * DTO's modelAnswer is independently self-healed by getInterviewReport's
   * own existing backfill loop) — purely additive enrichment, safe to run
   * late. Payload: {interviewId, questionIndex}. Idempotency key:
   * `deferred-enrichment:<interviewId>:<questionIndex>`.
   */
  INTERVIEW_DEFERRED_ENRICHMENT = 'INTERVIEW_DEFERRED_ENRICHMENT',
  /**
   * QA-BL-130 (QA-6B) — releases the AI evaluation/report work held while an interview's organization was suspended,
   * once it is reactivated (InterviewService.releaseHeldEvaluation). Payload: {interviewId, holdId}. Idempotency key:
   * `held-evaluation-release:<interviewId>:<holdId>`.
   */
  INTERVIEW_HELD_EVALUATION_RELEASE = 'INTERVIEW_HELD_EVALUATION_RELEASE',
}

export type OperationalJobStatus = 'pending' | 'active' | 'completed' | 'dead_letter' | 'cancelled';

export const DEFAULT_MAX_ATTEMPTS = 5;

/**
 * QA-BL-070 — how long a worker's claim on a job stays valid without renewal. The running worker renews it every
 * OPERATIONAL_JOB_LEASE_RENEW_MS while the handler executes, so only a crashed/killed worker's job ever outlives it.
 */
export const OPERATIONAL_JOB_LEASE_MS = 15 * 60_000;
export const OPERATIONAL_JOB_LEASE_RENEW_MS = 60_000;

/**
 * Backoff schedule — ms to wait AFTER attempt N fails before attempt N+1 is
 * eligible. Index 0 is unused (a job's first attempt is always immediate,
 * scheduled at enqueue time via `nextAttemptAt`); index 1 is the delay
 * after the 1st failure, etc. Bounded at 5 entries to match
 * DEFAULT_MAX_ATTEMPTS.
 */
export const DEFAULT_BACKOFF_SCHEDULE_MS = [0, 60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000];

/**
 * Payment reconciliation is read-only against the provider and cheap to
 * retry sooner — a tighter schedule reads as more correct than storage/
 * subscription sweeps, which can comfortably wait longer between attempts.
 */
export const PAYMENT_RECONCILIATION_BACKOFF_SCHEDULE_MS = [0, 30_000, 2 * 60_000, 10 * 60_000, 60 * 60_000];

export function getBackoffScheduleMs(jobType: OperationalJobType): number[] {
  return jobType === OperationalJobType.PAYMENT_RECONCILIATION
    ? PAYMENT_RECONCILIATION_BACKOFF_SCHEDULE_MS
    : DEFAULT_BACKOFF_SCHEDULE_MS;
}

/** Bounded batch size per `runOnce()` poll tick — mirrors EmailRetryService's BATCH_SIZE. */
export const OPERATIONAL_JOB_BATCH_SIZE = 20;

/** Shared in-process poller tick interval — used by both the email retry poller and the OperationalJobService poller (server.ts/worker.ts), and by the readiness computation's "is the poller still ticking" check. */
export const JOB_POLL_INTERVAL_MS = 30 * 1000;
