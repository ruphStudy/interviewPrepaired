import { Request, Response, NextFunction } from 'express';
import { validationResult } from 'express-validator';
import { ApiError } from '../utils/ApiError';
import { logWarn } from './logger';

/**
 * Middleware to check validation results after validation chains have run.
 *
 * QA-BL-176: a rejected value is never echoed — not in the 400 response and not
 * in the logs. Submitted values can be passwords, tokens or other secrets, so
 * errors[] carries only the field and the validator's message, and the log
 * records the field names only.
 */
export const validate = async (req: Request, _res: Response, next: NextFunction) => {
  const errors = validationResult(req);

  if (errors.isEmpty()) {
    return next();
  }

  const extractedErrors = errors.array().map((err: { path?: string; param?: string; msg: unknown }) => ({
    field: err.path ?? err.param,
    message: err.msg,
  }));

  logWarn('Request validation failed', {
    requestId: req.requestId,
    route: req.originalUrl,
    fields: extractedErrors.map((e) => e.field),
  });

  // Pass error to next() instead of throwing to prevent unhandled rejection
  return next(new ApiError(400, 'Validation Error', extractedErrors));
};
