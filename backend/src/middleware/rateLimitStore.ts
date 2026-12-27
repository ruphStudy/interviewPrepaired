import crypto from 'crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import rateLimit from 'express-rate-limit';
import type { ClientRateLimitInfo, IncrementResponse, Options, Store } from 'express-rate-limit';
import mongoose from 'mongoose';
import { env } from '../config/environment';
import { logWarn } from './logger';
import { sanitizePathForLog } from './rateLimitHandler';

/**
 * QA-BL-132 — shared rate-limit store for running more than one API instance.
 *
 * Every express-rate-limit limiter is created through `createRateLimiter`, which picks the store from configuration
 * (`env.rateLimitStore`, RATE_LIMIT_STORE=memory|mongo): local development and tests keep express-rate-limit's
 * in-process MemoryStore; production defaults to `MongoRateLimitStore`, so every API instance counts against the same
 * window. Each limiter keeps its own windowMs/max/keys/handler/skip options — only the counter storage changes.
 *
 * Store-unavailable behaviour is explicit per limiter (`failureMode`), and no limiter is ever unlimited (QA-6C2,
 * approved: authentication, sensitive mutations and paid operations must not become unlimited when the store fails):
 *  - 'closed' answers 503 RATE_LIMIT_UNAVAILABLE (credential, token-guessing, account deletion and invitation
 *    activation endpoints, which need the same database anyway);
 *  - 'fallback' counts the request in an in-process MemoryStore with the SAME window, max, key, skip and handler
 *    options, so the client is still limited (per instance) while the shared store is down. The choice is made per
 *    request: as soon as the shared store answers again, the shared counter is used again.
 * Both are logged as `rate_limit_store_unavailable` with the limiter name and failureMode.
 */

export const RATE_LIMIT_COLLECTION = 'rate_limit_counters';
export const RATE_LIMIT_UNAVAILABLE_CODE = 'RATE_LIMIT_UNAVAILABLE';
/** Bound on each store round trip, so a slow database fails fast instead of holding requests. */
const STORE_OPERATION_TIMEOUT_MS = 2000;
const UNAVAILABLE_RETRY_AFTER_SECONDS = 30;

export type RateLimitStoreKind = 'memory' | 'mongo';
export type RateLimitFailureMode = 'closed' | 'fallback';

/** Raised for every store failure, so the limiter wrapper can tell a store outage from any other error. */
export class RateLimitStoreError extends Error {
  constructor(message: string, readonly originalError?: unknown) {
    super(message);
    this.name = 'RateLimitStoreError';
  }
}

interface CounterDocument {
  _id: string;
  limiter: string;
  hits: number;
  resetAt: Date;
}

type MongoDb = mongoose.mongo.Db;

export interface MongoRateLimitStoreOptions {
  /** Limiter name; namespaces this limiter's counters (two limiters never share a counter). */
  name: string;
  /** Database to use; defaults to the app's mongoose connection while it is connected (undefined = unavailable). */
  getDb?: () => MongoDb | undefined;
  collectionName?: string;
}

const defaultGetDb = (): MongoDb | undefined =>
  mongoose.connection.readyState === 1 ? (mongoose.connection.db as MongoDb | undefined) : undefined;

/** One TTL index build per database and collection per process; retried after a failure. */
const indexBuilds = new Map<string, Promise<void>>();

function ensureIndexes(db: MongoDb, collectionName: string): Promise<void> {
  const cacheKey = `${db.databaseName}/${collectionName}`;
  let build = indexBuilds.get(cacheKey);
  if (!build) {
    build = (async () => {
      const collection = db.collection<CounterDocument>(collectionName);
      // Expired windows are deleted by MongoDB's TTL monitor; correctness never depends on it (resetAt is compared).
      await collection.createIndex({ resetAt: 1 }, { name: 'resetAt_ttl', expireAfterSeconds: 0 });
      await collection.createIndex({ limiter: 1 }, { name: 'limiter_1' });
    })().catch((error) => {
      indexBuilds.delete(cacheKey);
      logWarn('rate_limit_store_index_failed', { collection: collectionName, error: error instanceof Error ? error.message : String(error) });
    });
    indexBuilds.set(cacheKey, build);
  }
  return build;
}

/**
 * Builds the counter collection's indexes at startup (server.ts, after connecting), so the first rate-limited requests
 * of a fresh deployment never wait on — or time out behind — the implicit collection creation. No-op for 'memory'.
 */
export async function prepareRateLimitStore(): Promise<void> {
  if (env.rateLimitStore !== 'mongo') return;
  const db = defaultGetDb();
  if (db) await ensureIndexes(db, RATE_LIMIT_COLLECTION);
}

/**
 * express-rate-limit Store on MongoDB (no extra dependency). One document per limiter and client key:
 * `{ _id: '<limiter>:<sha256(key)>', limiter, hits, resetAt }`. The raw key (an IP, token hash or user id) is never
 * stored. `increment` is a single atomic findOneAndUpdate (pipeline update with upsert) that either adds one hit to
 * the current window or, when the window has ended, starts a new one at 1 — evaluated with the database clock
 * (`$$NOW`), so instances with skewed clocks agree on window boundaries.
 */
export class MongoRateLimitStore implements Store {
  readonly localKeys = false;
  readonly prefix: string;
  private windowMs = 60_000;
  private readonly getDb: () => MongoDb | undefined;
  private readonly collectionName: string;

  constructor(private readonly options: MongoRateLimitStoreOptions) {
    this.prefix = `${options.name}:`;
    this.getDb = options.getDb ?? defaultGetDb;
    this.collectionName = options.collectionName ?? RATE_LIMIT_COLLECTION;
  }

  init(options: Options): void {
    this.windowMs = options.windowMs;
  }

  private id(key: string): string {
    return `${this.prefix}${crypto.createHash('sha256').update(key).digest('hex')}`;
  }

  /** Waits for the (once per process) index build: a first upsert racing the implicit collection creation can fail. */
  private async collection() {
    const db = this.getDb();
    if (!db) throw new RateLimitStoreError('Rate-limit store unavailable: database not connected');
    await ensureIndexes(db, this.collectionName);
    return db.collection<CounterDocument>(this.collectionName);
  }

  async increment(key: string): Promise<IncrementResponse> {
    const _id = this.id(key);
    const windowEnded = { $or: [{ $eq: [{ $type: '$resetAt' }, 'missing'] }, { $lte: ['$resetAt', '$$NOW'] }] };
    const update = [
      {
        $set: {
          limiter: this.options.name,
          hits: { $cond: [windowEnded, 1, { $add: ['$hits', 1] }] },
          resetAt: { $cond: [windowEnded, { $add: ['$$NOW', this.windowMs] }, '$resetAt'] },
        },
      },
    ];
    for (let attempt = 0; ; attempt++) {
      try {
        const doc = await (await this.collection()).findOneAndUpdate({ _id }, update, {
          upsert: true,
          returnDocument: 'after',
          maxTimeMS: STORE_OPERATION_TIMEOUT_MS,
        });
        if (!doc) throw new RateLimitStoreError('Rate-limit store returned no counter');
        return { totalHits: doc.hits, resetTime: doc.resetAt };
      } catch (error: any) {
        // Two first hits racing to insert the same new counter: the loser retries and increments the winner's row.
        if (error?.code === 11000 && attempt === 0) continue;
        throw error instanceof RateLimitStoreError ? error : new RateLimitStoreError('Rate-limit store increment failed', error);
      }
    }
  }

  /** Called by express-rate-limit from response listeners (skipSuccessfulRequests): never throws, only logs. */
  async decrement(key: string): Promise<void> {
    try {
      await (await this.collection()).updateOne(
        { _id: this.id(key), hits: { $gt: 0 }, $expr: { $gt: ['$resetAt', '$$NOW'] } },
        { $inc: { hits: -1 } },
        { maxTimeMS: STORE_OPERATION_TIMEOUT_MS }
      );
    } catch (error) {
      logWarn('rate_limit_store_unavailable', { limiter: this.options.name, operation: 'decrement', error: error instanceof Error ? error.message : String(error) });
    }
  }

  async get(key: string): Promise<ClientRateLimitInfo | undefined> {
    try {
      const doc = await (await this.collection()).findOne({ _id: this.id(key) }, { maxTimeMS: STORE_OPERATION_TIMEOUT_MS });
      if (!doc || doc.resetAt.getTime() <= Date.now()) return undefined;
      return { totalHits: doc.hits, resetTime: doc.resetAt };
    } catch (error) {
      throw error instanceof RateLimitStoreError ? error : new RateLimitStoreError('Rate-limit store read failed', error);
    }
  }

  async resetKey(key: string): Promise<void> {
    try {
      await (await this.collection()).deleteOne({ _id: this.id(key) });
    } catch (error) {
      throw error instanceof RateLimitStoreError ? error : new RateLimitStoreError('Rate-limit store reset failed', error);
    }
  }

  async resetAll(): Promise<void> {
    try {
      await (await this.collection()).deleteMany({ limiter: this.options.name });
    } catch (error) {
      throw error instanceof RateLimitStoreError ? error : new RateLimitStoreError('Rate-limit store reset failed', error);
    }
  }
}

export interface RateLimiterConfig {
  /** Limiter name (store namespace and log label). Must be unique per limiter. */
  name: string;
  /** What happens when the shared store cannot be reached. */
  failureMode: RateLimitFailureMode;
  /** Overrides `env.rateLimitStore` (tests). */
  storeKind?: RateLimitStoreKind;
  /** Overrides the store's database (tests). */
  getDb?: () => MongoDb | undefined;
}

export type SharedRateLimiter = RequestHandler & {
  resetKey?: (key: string) => void | Promise<void>;
  getKey?: (key: string) => unknown;
};

export interface RegisteredRateLimiter {
  name: string;
  failureMode: RateLimitFailureMode;
  storeKind: RateLimitStoreKind;
  windowMs: number | undefined;
  max: Options['max'] | undefined;
  handler: SharedRateLimiter;
}

/** Every limiter built in this module instance, in creation order (tests enumerate it: none may be unlimited). */
const registeredLimiters: RegisteredRateLimiter[] = [];

export function listRateLimiters(): readonly RegisteredRateLimiter[] {
  return registeredLimiters;
}

/** The one place limiters are built. `options` are passed to express-rate-limit unchanged, except for `store`. */
export function createRateLimiter(options: Partial<Options>, config: RateLimiterConfig): SharedRateLimiter {
  if (config.failureMode !== 'closed' && config.failureMode !== 'fallback') {
    throw new Error(`Rate limiter ${config.name}: unknown failureMode ${String(config.failureMode)}`);
  }
  const kind = config.storeKind ?? (env.rateLimitStore === 'mongo' ? 'mongo' : 'memory');
  const store = kind === 'mongo' ? new MongoRateLimitStore({ name: config.name, getDb: config.getDb }) : undefined;
  const limiter = rateLimit({ ...options, ...(store ? { store } : {}), passOnStoreError: false }) as SharedRateLimiter;
  // Same options on express-rate-limit's default in-process MemoryStore: used only for requests whose shared-store
  // call failed. Only needed when there is a shared store to fail.
  const fallbackLimiter =
    store && config.failureMode === 'fallback' ? (rateLimit({ ...options, passOnStoreError: false }) as SharedRateLimiter) : undefined;

  const wrapped: SharedRateLimiter = (req: Request, res: Response, next: NextFunction) =>
    limiter(req, res, (error?: unknown) => {
      if (!(error instanceof RateLimitStoreError)) return next(error as never);
      logWarn('rate_limit_store_unavailable', {
        limiter: config.name,
        failureMode: config.failureMode,
        method: req.method,
        route: sanitizePathForLog(req.originalUrl),
        error: error.message,
        ...(req.requestId ? { requestId: req.requestId } : {}),
      });
      // 'fallback': this request is counted (and, over the limit, refused with the usual 429) by the in-process store.
      if (fallbackLimiter) return fallbackLimiter(req, res, next);
      return respondUnavailable(req, res);
    });
  wrapped.resetKey = async (key: string) => {
    await limiter.resetKey?.(key);
    await fallbackLimiter?.resetKey?.(key);
  };
  wrapped.getKey = limiter.getKey;
  registeredLimiters.push({
    name: config.name,
    failureMode: config.failureMode,
    storeKind: kind,
    windowMs: options.windowMs,
    max: options.max ?? options.limit,
    handler: wrapped,
  });
  return wrapped;
}

/** Fail-closed answer while the shared store is unavailable. */
function respondUnavailable(req: Request, res: Response): void {
  if (res.headersSent) return;
  res.setHeader('Retry-After', String(UNAVAILABLE_RETRY_AFTER_SECONDS));
  res.status(503).json({
    success: false,
    message: 'This action is temporarily unavailable. Please try again shortly.',
    code: RATE_LIMIT_UNAVAILABLE_CODE,
    retryAfterSeconds: UNAVAILABLE_RETRY_AFTER_SECONDS,
    ...(req.requestId ? { requestId: req.requestId } : {}),
  });
}
