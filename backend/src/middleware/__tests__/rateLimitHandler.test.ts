// Catalog: TC-AUTH-RL-001 (BUG-001 rate-limit regression). See qa/catalog/test-cases.json.
import fs from 'fs';
import path from 'path';
import http from 'http';
import { AddressInfo } from 'net';
import express, { Request } from 'express';
import rateLimit from 'express-rate-limit';

jest.mock('../logger', () => ({ logWarn: jest.fn() }));

import { logWarn } from '../logger';
import {
  createRateLimitHandler,
  computeRetryAfterSeconds,
  formatRetryAfter,
  sanitizePathForLog,
} from '../rateLimitHandler';

describe('formatRetryAfter', () => {
  it.each([
    [0, '1 second'],
    [1, '1 second'],
    [45, '45 seconds'],
    [60, '1 minute'],
    [61, '2 minutes'],
    [14 * 60, '14 minutes'],
    [3600, '1 hour'],
    [3601, '2 hours'],
  ])('%s seconds → %s', (seconds, expected) => {
    expect(formatRetryAfter(seconds)).toBe(expected);
  });
});

describe('computeRetryAfterSeconds', () => {
  it('uses the limiter reset time when present, rounded up', () => {
    const now = 1_000_000;
    const req = { rateLimit: { resetTime: new Date(now + 90_500) } } as unknown as Request;
    expect(computeRetryAfterSeconds(req, 900_000, now)).toBe(91);
  });

  it('falls back to the full window when no reset time is known', () => {
    expect(computeRetryAfterSeconds({} as Request, 900_000)).toBe(900);
  });

  it('never returns less than 1 second', () => {
    const now = 1_000_000;
    const req = { rateLimit: { resetTime: new Date(now - 5000) } } as unknown as Request;
    expect(computeRetryAfterSeconds(req, 900_000, now)).toBe(1);
  });
});

describe('sanitizePathForLog', () => {
  it('keeps route names readable', () => {
    expect(sanitizePathForLog('/api/v1/organization-invitations')).toBe('/api/v1/organization-invitations');
    expect(sanitizePathForLog('/api/v1/subscription/me')).toBe('/api/v1/subscription/me');
  });

  it('masks tokens and ids in the path and drops the query string', () => {
    const token = 'a3f9c1d2e4b5a6f7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3';
    expect(sanitizePathForLog(`/api/v1/auth/verify-email/${token}?email=x@example.com`)).toBe('/api/v1/auth/verify-email/:param');
    expect(sanitizePathForLog('/api/v1/organizations/6a293e42de1577d101bd8106/members')).toBe(
      '/api/v1/organizations/:param/members'
    );
  });
});

describe('createRateLimitHandler with express-rate-limit (HTTP 429 regression, BUG-001)', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = express();
    app.use((req, _res, next) => {
      req.requestId = 'test-request-id';
      next();
    });
    app.use(
      '/api',
      rateLimit({
        windowMs: 15 * 60 * 1000,
        max: 2,
        standardHeaders: true,
        legacyHeaders: false,
        handler: createRateLimitHandler({ limiter: 'global', message: 'Too many requests.' }),
      })
    );
    app.get('/api/ping', (_req, res) => {
      res.json({ ok: true });
    });
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('still enforces the configured limit, then returns a structured JSON 429', async () => {
    expect((await fetch(`${baseUrl}/api/ping`)).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/ping`)).status).toBe(200);

    const limited = await fetch(`${baseUrl}/api/ping?token=secret-value`);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('content-type')).toMatch(/application\/json/);

    const retryAfter = Number(limited.headers.get('retry-after'));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(900);

    const body = await limited.json();
    expect(body).toEqual({
      success: false,
      code: 'RATE_LIMITED',
      message: expect.stringMatching(/^Too many requests\. Please try again in \d+ minutes?\.$/),
      retryAfterSeconds: retryAfter,
      requestId: 'test-request-id',
    });
  });

  it('logs the rejection with the limiter name and no sensitive data', () => {
    const warn = logWarn as jest.Mock;
    expect(warn).toHaveBeenCalledWith('rate_limited', {
      limiter: 'global',
      code: 'RATE_LIMITED',
      method: 'GET',
      route: '/api/ping',
      retryAfterSeconds: expect.any(Number),
      requestId: 'test-request-id',
    });
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain('secret-value');
    expect(logged).not.toContain('127.0.0.1');
  });

  it('keeps a limiter-specific code (login)', async () => {
    const app = express();
    app.post(
      '/login',
      rateLimit({
        windowMs: 60_000,
        max: 1,
        standardHeaders: true,
        legacyHeaders: false,
        handler: createRateLimitHandler({ limiter: 'login', message: 'Too many login attempts.', code: 'TOO_MANY_LOGIN_ATTEMPTS' }),
      }),
      (_req, res) => {
        res.json({ ok: true });
      }
    );
    const loginServer = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const url = `http://127.0.0.1:${(loginServer.address() as AddressInfo).port}/login`;
      expect((await fetch(url, { method: 'POST' })).status).toBe(200);
      const res = await fetch(url, { method: 'POST' });
      expect(res.status).toBe(429);
      const body = (await res.json()) as { code: string; message: string };
      expect(body.code).toBe('TOO_MANY_LOGIN_ATTEMPTS');
      expect(body.message).toMatch(/^Too many login attempts\. Please try again in /);
    } finally {
      await new Promise<void>((resolve) => loginServer.close(() => resolve()));
    }
  });
});

describe('app.ts middleware order (structural)', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', '..', 'app.ts'), 'utf8');

  it('mounts the request logger before the global /api limiter so 429s are logged', () => {
    const loggerIndex = source.indexOf('app.use(logger)');
    const limiterIndex = source.indexOf("app.use('/api', limiter)");
    expect(loggerIndex).toBeGreaterThan(-1);
    expect(limiterIndex).toBeGreaterThan(-1);
    expect(loggerIndex).toBeLessThan(limiterIndex);
  });

  it('uses the shared JSON handler for the global limiter', () => {
    expect(source).toMatch(/handler: createRateLimitHandler\(\{ limiter: 'global'/);
  });
});
