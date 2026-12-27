/**
 * Phase 2D (QA-BL-030) — behavioural companion to the "app.ts middleware order (structural)" source-text
 * checks in src/middleware/__tests__/rateLimitHandler.test.ts: the request logger is mounted before the global
 * /api limiter, so a request the limiter rejects is still logged (with its 429 status), and the rejection uses
 * the shared JSON handler. Real limiters (no pass-through mock), real HTTP app, in-memory database.
 */
import { api } from '../helpers/app';
import { winstonLogger } from '../../../src/middleware/logger';

describe('M18 Global /api limiter rejections are logged (behavioural)', () => {
  it('[TC-SEC-P2D-009] the request rejected by the global /api limiter is answered with the shared JSON 429 and still produces a request log entry with statusCode 429', async () => {
    for (let i = 0; i < 100; i++) {
      expect((await api().get('/api/v1/subscription/plans')).status).toBe(200);
    }
    const warn = jest.spyOn(winstonLogger, 'warn');
    try {
      const limited = await api().get('/api/v1/subscription/plans');
      expect(limited.status).toBe(429);
      expect(limited.body).toMatchObject({ success: false, code: 'RATE_LIMITED' });
      expect(Number(limited.headers['retry-after'])).toBe(limited.body.retryAfterSeconds);

      const entries = warn.mock.calls.map((args) => args[0] as unknown as Record<string, unknown>);
      expect(entries).toContainEqual(expect.objectContaining({ message: 'request', method: 'GET', route: '/api/v1/subscription/plans', statusCode: 429 }));
    } finally {
      warn.mockRestore();
    }
  });
});
