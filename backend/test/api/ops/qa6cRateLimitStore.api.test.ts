/**
 * QA-6C — QA-BL-132 (module M18): the shared MongoDB rate-limit store and the limiter factory.
 *
 * - Store unit behaviour on this file's in-memory MongoDB database: atomic increments, window boundaries,
 *   concurrent first hits, decrement/reset/get, TTL index, no raw key persisted.
 * - Multi-instance property: two separately loaded copies of the real Express app (each with its own module graph,
 *   limiter instances and mongoose connection) pointed at the same database share one counter.
 * - Store-unavailable behaviour: credential limiters fail CLOSED (503 RATE_LIMIT_UNAVAILABLE); the global, export,
 *   public-assessment-action and AI limiters degrade to an in-process FALLBACK store with the same window/max/key
 *   (QA-6C2: never unlimited); both are logged.
 */
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import type { Options } from 'express-rate-limit';
import {
  MongoRateLimitStore,
  RATE_LIMIT_COLLECTION,
  RATE_LIMIT_UNAVAILABLE_CODE,
  createRateLimiter,
} from '../../../src/middleware/rateLimitStore';
import type { RateLimitFailureMode } from '../../../src/middleware/rateLimitStore';
import { createRateLimitHandler } from '../../../src/middleware/rateLimitHandler';
import { winstonLogger } from '../../../src/middleware/logger';

const counters = () => mongoose.connection.db!.collection(RATE_LIMIT_COLLECTION);
const storeFor = (name: string, windowMs: number) => {
  const store = new MongoRateLimitStore({ name });
  store.init({ windowMs } as Options);
  return store;
};
/** The meta objects of `rate_limit_store_unavailable` warnings captured by a winston `warn` spy. */
const storeUnavailableLogs = (warn: jest.SpyInstance): Record<string, unknown>[] =>
  (warn.mock.calls as unknown[][]).filter((args) => args[0] === 'rate_limit_store_unavailable').map((args) => args[1] as Record<string, unknown>);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('QA-BL-132 MongoRateLimitStore', () => {
  it('[TC-QA6C-OPS-001] increments one counter per limiter and key, returns a reset time one window ahead, and never stores the raw key', async () => {
    const store = storeFor('qa-basic', 60_000);
    const before = Date.now();
    const first = await store.increment('203.0.113.5');
    const second = await store.increment('203.0.113.5');
    expect(first.totalHits).toBe(1);
    expect(second.totalHits).toBe(2);
    expect(second.resetTime!.getTime()).toBe(first.resetTime!.getTime());
    expect(first.resetTime!.getTime()).toBeGreaterThanOrEqual(before + 60_000 - 1000);
    expect(first.resetTime!.getTime()).toBeLessThanOrEqual(Date.now() + 60_000 + 1000);

    // Another key and another limiter with the same key are independent.
    expect((await store.increment('198.51.100.7')).totalHits).toBe(1);
    expect((await storeFor('qa-basic-other', 60_000).increment('203.0.113.5')).totalHits).toBe(1);

    const docs = await counters().find({ limiter: 'qa-basic' }).toArray();
    expect(docs).toHaveLength(2);
    expect(JSON.stringify(docs)).not.toContain('203.0.113.5');
    expect(docs.every((d) => /^qa-basic:[a-f0-9]{64}$/.test(String(d._id)))).toBe(true);
  });

  it('[TC-QA6C-OPS-002] at the window boundary the next hit starts a new window at 1 with a later reset time', async () => {
    // QA-BL-503: the window is ended by moving the stored reset time into the past (the store compares against the
    // database clock, $$NOW), instead of sleeping past a short window — deterministic under parallel load.
    const windowMs = 60_000;
    const store = storeFor('qa-window', windowMs);
    await store.increment('k');
    const second = await store.increment('k');
    expect(second.totalHits).toBe(2);
    expect(await store.get('k')).toMatchObject({ totalHits: 2 }); // still inside the window
    const ended = new Date(Date.now() - 1000);
    expect((await counters().updateOne({ limiter: 'qa-window' }, { $set: { resetAt: ended } })).modifiedCount).toBe(1);
    expect(await store.get('k')).toBeUndefined(); // an ended window reads as no hits
    const before = Date.now();
    const fresh = await store.increment('k');
    expect(fresh.totalHits).toBe(1);
    expect(fresh.resetTime!.getTime()).toBeGreaterThan(ended.getTime());
    expect(fresh.resetTime!.getTime()).toBeGreaterThanOrEqual(before + windowMs - 5000); // a full new window
    expect((await store.increment('k')).totalHits).toBe(2);
  });

  it('[TC-QA6C-OPS-003] concurrent increments (including racing first hits on a new key) are all counted exactly once', async () => {
    const store = storeFor('qa-concurrent', 60_000);
    const results = await Promise.all(Array.from({ length: 40 }, () => store.increment('burst')));
    expect(results.map((r) => r.totalHits).sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_v, i) => i + 1));
    expect((await store.get('burst'))!.totalHits).toBe(40);
    expect(await counters().countDocuments({ limiter: 'qa-concurrent' })).toBe(1);
  });

  it('[TC-QA6C-OPS-004] decrement never goes below zero, resetKey clears one key, resetAll clears only its own limiter', async () => {
    const store = storeFor('qa-reset', 60_000);
    const neighbour = storeFor('qa-reset-neighbour', 60_000);
    await store.increment('a');
    await store.increment('a');
    await store.increment('b');
    await neighbour.increment('a');

    await store.decrement('a');
    expect((await store.get('a'))!.totalHits).toBe(1);
    await store.decrement('a');
    await store.decrement('a');
    expect((await store.get('a'))!.totalHits).toBe(0);
    await store.decrement('missing'); // no row, no error

    await store.resetKey('b');
    expect(await store.get('b')).toBeUndefined();
    expect((await store.increment('b')).totalHits).toBe(1);

    await store.resetAll();
    expect(await counters().countDocuments({ limiter: 'qa-reset' })).toBe(0);
    expect((await neighbour.get('a'))!.totalHits).toBe(1);
  });

  it('[TC-QA6C-OPS-005] the counter collection carries a TTL index on resetAt (expired windows are removed by MongoDB)', async () => {
    await storeFor('qa-ttl', 60_000).increment('x');
    let ttl: Record<string, unknown> | undefined;
    for (let i = 0; i < 20 && !ttl; i++) {
      ttl = (await counters().indexes()).find((index) => index.name === 'resetAt_ttl');
      if (!ttl) await sleep(50);
    }
    expect(ttl).toMatchObject({ key: { resetAt: 1 }, expireAfterSeconds: 0 });
  });
});

describe('QA-BL-132 limiter factory with the shared store', () => {
  function appWith(limiterOptions: Partial<Options>, failureMode: RateLimitFailureMode, getDb?: () => any) {
    const app = express();
    app.use(createRateLimiter(limiterOptions, { name: `qa-factory-${failureMode}-${Math.random()}`, failureMode, storeKind: 'mongo', getDb }));
    app.get('/', (_req, res) => res.status(200).json({ ok: true }));
    return app;
  }

  it('[TC-QA6C-OPS-006] keeps the limiter semantics: max per window, the shared 429 JSON handler and Retry-After from the stored reset time', async () => {
    const app = appWith(
      { windowMs: 60_000, max: 3, standardHeaders: true, legacyHeaders: false, handler: createRateLimitHandler({ limiter: 'qaFactory', message: 'Too many QA requests.' }) },
      'closed'
    );
    for (let i = 0; i < 3; i++) expect((await request(app).get('/')).status).toBe(200);
    const limited = await request(app).get('/');
    expect(limited.status).toBe(429);
    expect(limited.body).toMatchObject({ success: false, code: 'RATE_LIMITED', message: expect.stringMatching(/^Too many QA requests\. Please try again in 1 minute\.$/) });
    expect(Number(limited.headers['retry-after'])).toBe(limited.body.retryAfterSeconds);
    expect(limited.body.retryAfterSeconds).toBeGreaterThan(55);
    expect(limited.body.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it('[TC-QA6C-OPS-007] store unavailable: a fail-closed limiter answers 503 RATE_LIMIT_UNAVAILABLE, a fallback limiter still serves (and limits) the request in-process; both are logged; decrement never throws', async () => {
    const warn = jest.spyOn(winstonLogger, 'warn');
    try {
      const options = { windowMs: 60_000, max: 3, standardHeaders: true, legacyHeaders: false };
      const closed = await request(appWith(options, 'closed', () => undefined)).get('/');
      expect(closed.status).toBe(503);
      expect(closed.body).toMatchObject({ success: false, code: RATE_LIMIT_UNAVAILABLE_CODE, retryAfterSeconds: 30 });
      expect(closed.headers['retry-after']).toBe('30');

      // QA-6C2: 'open' no longer exists; the fallback limiter serves the request but keeps counting (max 3).
      const fallbackApp = appWith(options, 'fallback', () => undefined);
      for (let i = 0; i < 3; i++) expect((await request(fallbackApp).get('/')).status).toBe(200);
      expect((await request(fallbackApp).get('/')).status).toBe(429);

      // A driver error (not just "not connected") is treated the same way.
      const failingCollection = {
        findOneAndUpdate: () => Promise.reject(new Error('connection reset')),
        createIndex: () => Promise.reject(new Error('connection reset')),
        updateOne: () => Promise.reject(new Error('connection reset')),
      };
      const brokenDb = () => ({ databaseName: 'broken_qa', collection: () => failingCollection });
      expect((await request(appWith(options, 'closed', brokenDb)).get('/')).status).toBe(503);
      expect((await request(appWith(options, 'fallback', brokenDb)).get('/')).status).toBe(200);
      await expect(new MongoRateLimitStore({ name: 'qa-broken', getDb: brokenDb as never }).decrement('k')).resolves.toBeUndefined();

      const logged = storeUnavailableLogs(warn);
      expect(logged).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ failureMode: 'closed', route: '/' }),
          expect.objectContaining({ failureMode: 'fallback', route: '/' }),
        ])
      );
    } finally {
      warn.mockRestore();
    }
  });
});

describe('QA-BL-132 multi-instance: two app instances, one database', () => {
  type Loaded = { app: express.Application; mongoose: typeof mongoose; logger: typeof winstonLogger };
  const instances: Loaded[] = [];

  /** A fully separate copy of the real app (own module registry, limiters and mongoose connection), shared store selected. */
  function loadInstance(): Loaded {
    const saved = process.env.RATE_LIMIT_STORE;
    process.env.RATE_LIMIT_STORE = 'mongo';
    let loaded: Loaded | undefined;
    try {
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const isolatedMongoose = require('mongoose') as typeof mongoose;
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const app = require('../../../src/app').default as express.Application;
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const logger = require('../../../src/middleware/logger').winstonLogger as typeof winstonLogger;
        loaded = { app, mongoose: isolatedMongoose, logger };
      });
    } finally {
      if (saved === undefined) delete process.env.RATE_LIMIT_STORE;
      else process.env.RATE_LIMIT_STORE = saved;
    }
    instances.push(loaded!);
    return loaded!;
  }

  let a: Loaded;
  let b: Loaded;
  beforeAll(async () => {
    a = loadInstance();
    b = loadInstance();
    expect(a.mongoose).not.toBe(b.mongoose);
    expect(a.app).not.toBe(b.app);
    await a.mongoose.connect(process.env.MONGODB_URI!);
    await b.mongoose.connect(process.env.MONGODB_URI!);
  }, 120000);
  afterAll(async () => {
    for (const instance of instances) await instance.mongoose.disconnect();
  });

  const login = (instance: Loaded) => request(instance.app).post('/api/v1/auth/login').send({});

  it('[TC-QA6C-OPS-008] the login limit (20 per 15 minutes per IP) is enforced across both instances together, not 20 per instance', async () => {
    for (let i = 0; i < 20; i++) {
      const res = await login(i % 2 === 0 ? a : b);
      expect(res.status).toBe(400); // validation, after the limiter counted the attempt
    }
    const onA = await login(a);
    const onB = await login(b);
    expect(onA.status).toBe(429);
    expect(onB.status).toBe(429);
    expect(onA.body.code).toBe('TOO_MANY_LOGIN_ATTEMPTS');
    expect(onB.body.code).toBe('TOO_MANY_LOGIN_ATTEMPTS');

    const login22 = await counters().find({ limiter: 'login' }).toArray();
    expect(login22).toHaveLength(1);
    expect(login22[0].hits).toBe(22);
    const global = await counters().find({ limiter: 'global' }).toArray();
    expect(global).toHaveLength(1);
    expect(global[0].hits).toBe(22);
  });

  it('[TC-QA6C-OPS-009] when an instance loses its database, its credential limiter fails closed (503) and the global limiter falls back to its in-process store (request routed), with a log entry', async () => {
    await b.mongoose.disconnect();
    const warn = jest.spyOn(b.logger, 'warn');
    const unknownRoute = await request(b.app).get('/api/v1/qa-not-a-route');
    expect(unknownRoute.status).toBe(404); // global limiter counted it in its fallback store and let it through
    expect(unknownRoute.headers['ratelimit-limit']).toBe('100'); // still limited (QA-6C2), same max
    const credential = await request(b.app).post('/api/v1/auth/register').send({});
    expect(credential.status).toBe(503);
    expect(credential.body.code).toBe(RATE_LIMIT_UNAVAILABLE_CODE);
    const logged = storeUnavailableLogs(warn);
    warn.mockRestore();
    expect(logged).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ limiter: 'global', failureMode: 'fallback' }),
        expect.objectContaining({ limiter: 'register', failureMode: 'closed', route: '/api/v1/auth/register' }),
      ])
    );
    // The healthy instance is unaffected.
    expect((await request(a.app).post('/api/v1/auth/register').send({})).status).toBe(400);
  });
});

describe('QA-BL-132 abuse limiters on the shared store', () => {
  let isolatedMongoose: typeof mongoose;
  let limiters: typeof import('../../../src/middleware/abuseRateLimits');
  beforeAll(async () => {
    const saved = process.env.RATE_LIMIT_STORE;
    process.env.RATE_LIMIT_STORE = 'mongo';
    try {
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        isolatedMongoose = require('mongoose');
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        limiters = require('../../../src/middleware/abuseRateLimits');
      });
    } finally {
      if (saved === undefined) delete process.env.RATE_LIMIT_STORE;
      else process.env.RATE_LIMIT_STORE = saved;
    }
    await isolatedMongoose.connect(process.env.MONGODB_URI!);
  });
  afterAll(async () => {
    await isolatedMongoose.disconnect();
  });

  it('[TC-QA6C-OPS-013] token guessing keeps its semantics on the shared store (only rejected lookups count, decremented on success), then fails CLOSED when the store is down while AI limiters fall back to an in-process store', async () => {
    const app = express();
    app.use((req, _res, next) => {
      (req as any).user = { id: 'qa-user' };
      next();
    });
    const tokenRouter = express.Router();
    tokenRouter.use(limiters.publicInvitationTokenGuessLimiter);
    tokenRouter.get('/:token', (req, res) => res.status(req.params.token === 'valid' ? 200 : 404).json({}));
    app.post('/start', limiters.aiInterviewStartLimiter, (_req, res) => res.status(201).json({}));
    app.use('/t', tokenRouter);

    for (let i = 0; i < 10; i++) await request(app).get('/t/valid').expect(200);
    for (let i = 0; i < 30; i++) await request(app).get(`/t/guess-${i}`).expect(404);
    // Decrements run on response 'finish'; let the last one land before reading.
    await sleep(100);
    const [doc] = await counters().find({ limiter: 'publicInvitationTokenGuess' }).toArray();
    expect(doc.hits).toBe(30);
    expect((await request(app).get('/t/guess-final')).status).toBe(429);
    expect((await request(app).post('/start')).status).toBe(201);
    expect((await counters().find({ limiter: 'aiInterviewStart' }).toArray())[0].hits).toBe(1);

    await isolatedMongoose.disconnect();
    const closed = await request(app).get('/t/valid');
    expect(closed.status).toBe(503);
    expect(closed.body.code).toBe(RATE_LIMIT_UNAVAILABLE_CODE);
    const degraded = await request(app).post('/start');
    expect(degraded.status).toBe(201);
    expect(degraded.headers['ratelimit-remaining']).toBe('19'); // counted by the fallback store (QA-6C2), max 20
  });
});

describe('QA-6C2 store failure never leaves a limiter unlimited', () => {
  it('[TC-QA6C2-OPS-001] a fallback limiter keeps the same max while the store is down, switches back to the shared counter per request when it recovers, and logs failureMode fallback', async () => {
    let storeUp = true;
    const getDb = () => (storeUp ? mongoose.connection.db : undefined);
    const name = `qa6c2-fallback-${Math.random()}`;
    const app = express();
    app.use(
      createRateLimiter(
        { windowMs: 60_000, max: 3, standardHeaders: true, legacyHeaders: false, handler: createRateLimitHandler({ limiter: 'qa6c2', message: 'Too many QA requests.' }) },
        { name, failureMode: 'fallback', storeKind: 'mongo', getDb }
      )
    );
    app.get('/', (_req, res) => res.status(200).json({ ok: true }));
    const warn = jest.spyOn(winstonLogger, 'warn');
    try {
      for (let i = 0; i < 2; i++) expect((await request(app).get('/')).status).toBe(200);
      expect((await counters().findOne({ limiter: name }))!.hits).toBe(2);

      storeUp = false;
      for (let i = 0; i < 3; i++) expect((await request(app).get('/')).status).toBe(200);
      const limited = await request(app).get('/');
      expect(limited.status).toBe(429);
      expect(limited.body).toMatchObject({ success: false, code: 'RATE_LIMITED' });
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
      const fallbackLogs = storeUnavailableLogs(warn).filter((meta) => meta.limiter === name);
      expect(fallbackLogs).toHaveLength(4);
      expect(fallbackLogs.every((meta) => meta.failureMode === 'fallback' && meta.route === '/')).toBe(true);

      // Store back: the very next request is counted on the shared counter again (2 -> 3 allowed, then 429).
      storeUp = true;
      expect((await request(app).get('/')).status).toBe(200);
      expect((await request(app).get('/')).status).toBe(429);
      expect((await counters().findOne({ limiter: name }))!.hits).toBe(4);
      expect(storeUnavailableLogs(warn).filter((meta) => meta.limiter === name)).toHaveLength(4);
    } finally {
      warn.mockRestore();
    }
  });

  it('[TC-QA6C2-OPS-002] every limiter of the real app, with its store unavailable, either answers 503 or still enforces its own max — none passes requests unlimited', async () => {
    const expected: Record<string, RateLimitFailureMode> = {
      global: 'fallback',
      login: 'closed',
      register: 'closed',
      forgotPassword: 'closed',
      resetPassword: 'closed',
      verifyEmail: 'closed',
      verifyEmailCode: 'closed',
      resendVerification: 'closed',
      activate: 'closed',
      deleteAccount: 'closed',
      exportRequest: 'fallback',
      publicInvitationTokenGuess: 'closed',
      publicAssessmentAction: 'fallback',
      aiInterviewStart: 'fallback',
      aiInterviewAnswer: 'fallback',
      interviewAudio: 'fallback',
    };
    const saved = process.env.RATE_LIMIT_STORE;
    process.env.RATE_LIMIT_STORE = 'mongo';
    let registry: ReturnType<typeof import('../../../src/middleware/rateLimitStore').listRateLimiters> = [];
    try {
      jest.isolateModules(() => {
        // Loads every route module (their limiters register on load); this copy's mongoose is never connected.
        require('../../../src/app');
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        registry = (require('../../../src/middleware/rateLimitStore') as typeof import('../../../src/middleware/rateLimitStore')).listRateLimiters();
      });
    } finally {
      if (saved === undefined) delete process.env.RATE_LIMIT_STORE;
      else process.env.RATE_LIMIT_STORE = saved;
    }

    const names = registry.map((entry) => entry.name);
    expect(new Set(names).size).toBe(names.length); // unique: two limiters never share a counter
    expect(Object.fromEntries(registry.map((entry) => [entry.name, entry.failureMode]))).toEqual(expected);

    for (const entry of registry) {
      expect(entry.storeKind).toBe('mongo');
      expect(typeof entry.max).toBe('number');
      const max = entry.max as number;
      const app = express();
      app.use((req, _res, next) => {
        (req as express.Request & { user?: { id: string } }).user = { id: 'qa6c2-user' };
        next();
      });
      app.use(entry.handler);
      // 404 = a rejected lookup, so even the token-guess limiter (counts only rejections) counts every request.
      app.use((_req, res) => res.status(404).json({}));
      const statuses: number[] = [];
      for (let i = 0; i <= max; i++) statuses.push((await request(app).post('/qa6c2/token-value')).status);
      if (entry.failureMode === 'closed') {
        expect({ limiter: entry.name, statuses: [...new Set(statuses)] }).toEqual({ limiter: entry.name, statuses: [503] });
      } else {
        expect({ limiter: entry.name, passed: statuses.slice(0, max).every((s) => s === 404), last: statuses[max] }).toEqual({
          limiter: entry.name,
          passed: true,
          last: 429,
        });
      }
    }
  }, 120000);

  it('[TC-QA6C2-OPS-003] the factory refuses a failure mode that would let requests through unlimited', () => {
    expect(() => createRateLimiter({ windowMs: 1000, max: 1 }, { name: 'qa6c2-open', failureMode: 'open' as unknown as RateLimitFailureMode })).toThrow(
      /unknown failureMode open/
    );
  });
});
