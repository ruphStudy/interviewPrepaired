export class ApiError extends Error {
  statusCode: number;
  errors?: any;
  /** Optional stable machine-readable code (e.g. billing error codes) — additive, never required. */
  code?: string;

  constructor(statusCode: number, message: string, errors?: any, code?: string) {
    super(message);
    this.statusCode = statusCode;
    this.errors = errors;
    this.code = code;
    this.name = 'ApiError';
    Error.captureStackTrace(this, this.constructor);
  }
}

/**
 * QA-BL-317 (QA-5B, approved): the ONE application error code of every insufficient-credit refusal, always with
 * HTTP 402 — a personal practice start, an organization/institute assignment start, a student-portal start and a
 * Super Admin removal larger than the balance (user or organization). It is the code clients already handled
 * (InterviewSetupPage); the message still says whose credits are missing.
 */
export const INSUFFICIENT_CREDITS_CODE = 'INSUFFICIENT_INTERVIEW_CREDITS' as const;

/** QA-BL-317: a personal credit debit (consume or admin removal) that would take the balance below zero — 402. */
export function insufficientPersonalCreditsError(message = 'Insufficient interview credit balance'): ApiError {
  return new ApiError(402, message, undefined, INSUFFICIENT_CREDITS_CODE);
}

/**
 * Thrown when a user tries to start a new interview without enough
 * interview credits. Caught explicitly by the interview-start controller
 * (the global error handler doesn't inspect ApiError.statusCode, so a
 * generic ApiError here would surface only as a generic 500) so the client
 * gets a distinguishable, structured response.
 */
export class InsufficientCreditsError extends Error {
  readonly code = INSUFFICIENT_CREDITS_CODE;
  balance: number;

  constructor(balance: number, message = 'You do not have enough interview credits.') {
    super(message);
    this.name = 'InsufficientCreditsError';
    this.balance = balance;
    Error.captureStackTrace(this, this.constructor);
  }
}

/**
 * Thrown when an institute organization tries to consume an interview
 * credit without enough balance. Unlike the B2C InsufficientCreditsError
 * (a plain Error requiring an explicit controller-level catch), this
 * extends ApiError so the global error handler alone produces a correct
 * structured 402 response — there is no institute-credit controller yet
 * (15D is foundation-only), so no bespoke catch site exists to translate it.
 */
export class OrganizationInsufficientCreditsError extends ApiError {
  /** QA-BL-317: the shared code (was INSUFFICIENT_ORGANIZATION_INTERVIEW_CREDITS); the class still tells callers it is organization credit. */
  readonly code = INSUFFICIENT_CREDITS_CODE;
  balance: number;

  constructor(balance: number, message = 'This organization does not have enough interview credits.') {
    super(402, message);
    this.name = 'OrganizationInsufficientCreditsError';
    this.balance = balance;
  }
}
