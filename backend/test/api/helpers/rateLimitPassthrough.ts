/**
 * Test-only stand-in for `express-rate-limit` (QA Phase 1).
 *
 * Used ONLY by suites that must send far more requests than any real limit
 * allows from one client (the generated permission matrix sends thousands).
 * Rate limiting itself is tested against the real limiter configuration in
 * test/api/auth/rateLimit.api.test.ts, and no product limit is changed.
 *
 * Usage, at the top of a test file:
 *   jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));
 */
import type { RequestHandler } from 'express';

const passthrough = (): RequestHandler => (_req, _res, next) => next();

module.exports = { __esModule: true, default: passthrough, rateLimit: passthrough };
