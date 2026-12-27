/**
 * Deterministic race barriers for concurrency defect regressions (QA Phase 2A).
 *
 * A race regression fires concurrent requests and asserts the correct outcome. Left to the scheduler, whether the
 * requests actually interleave at the product's check-then-act point depends on machine load, so an open defect can
 * pass by luck. A barrier removes the luck: it intercepts the product's step at the Mongoose boundary (a query, or a
 * document save / Model.create) and holds every matching call until `parties` calls have arrived, then lets them all
 * run. Gating the WRITE that follows a check means every party has already passed its check before any party writes —
 * the worst-case interleaving the product must survive.
 *
 * Timeout fallback: if fewer than `parties` calls arrive within `timeoutMs` (measured from the first arrival), the gate
 * opens anyway. A correctly fixed implementation — an atomic findOneAndUpdate with a precondition, an upsert, a unique
 * index, a claim/lock — typically lets only one request reach the gated step (or never calls it), so the gate simply
 * times out and the test proceeds normally: a fix passes, and nothing ever hangs.
 *
 * Mongoose 8 boundary (verified against 8.24): `await query` calls Query.prototype.then, which calls `this.exec()`, so
 * every awaited query (find/findOne/findById/exists/countDocuments/updateOne/findOneAndUpdate/...) goes through
 * Query.prototype.exec. Model.create and doc.save() both go through Model.prototype.save / $save (two separate
 * properties referencing the same function; both are intercepted). Model-specific hooks wrap the internal $__save, so
 * intercepting the public method never bypasses product middleware.
 *
 * Interceptors are installed with jest.spyOn and must be removed after each test: call `restoreRaceBarriers()` in
 * afterEach. A barrier only gates its FIRST round of `parties` arrivals; later matching calls pass straight through.
 */
import mongoose from 'mongoose';

export const DEFAULT_BARRIER_TIMEOUT_MS = 2500;

/** A one-shot gate: opens when `parties` callers have arrived, when open() is called, or `timeoutMs` after the first arrival. */
export class Gate {
  private arrivedCount = 0;
  private isOpen = false;
  private didTimeOut = false;
  private timer: NodeJS.Timeout | undefined;
  private release!: () => void;
  private readonly opened: Promise<void>;

  constructor(
    readonly parties: number,
    readonly timeoutMs: number = DEFAULT_BARRIER_TIMEOUT_MS
  ) {
    this.opened = new Promise<void>((resolve) => {
      this.release = resolve;
    });
  }

  /** Counts the caller and waits for the gate to open. Callers arriving after it opened pass immediately. */
  arrive(): Promise<void> {
    if (this.isOpen) return Promise.resolve();
    this.arrivedCount += 1;
    if (this.arrivedCount >= this.parties) {
      this.open();
    } else if (!this.timer) {
      this.timer = setTimeout(() => {
        this.didTimeOut = true;
        this.open();
      }, this.timeoutMs);
    }
    return this.opened;
  }

  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    if (this.timer) clearTimeout(this.timer);
    this.release();
  }

  /** Diagnostics only — never assert on these (a fixed implementation legitimately changes them). */
  get arrived(): number {
    return this.arrivedCount;
  }
  get timedOut(): boolean {
    return this.didTimeOut;
  }
}

type QueryOp =
  | 'find'
  | 'findOne'
  | 'countDocuments'
  | 'distinct'
  | 'updateOne'
  | 'updateMany'
  | 'replaceOne'
  | 'findOneAndUpdate'
  | 'findOneAndReplace'
  | 'findOneAndDelete'
  | 'deleteOne'
  | 'deleteMany';

interface InterceptBase {
  /** Mongoose model name, e.g. 'PaymentOrder'. */
  model: string;
}
/** Intercept Query.prototype.exec for one model and operation(s). `where` receives the query filter (getFilter()). Note: findById is op 'findOne', exists is 'findOne'. */
export interface QueryIntercept extends InterceptBase {
  op: QueryOp | QueryOp[];
  where?: (filter: Record<string, unknown>) => boolean;
}
/** Intercept document saves (doc.save(), Model.create) for one model. `isNew: true` restricts to inserts. `where` receives the document. */
export interface SaveIntercept extends InterceptBase {
  op: 'save';
  isNew?: boolean;
  where?: (doc: mongoose.Document) => boolean;
}
export type InterceptSpec = QueryIntercept | SaveIntercept;

type Proceed = () => Promise<unknown>;
type Handler = (proceed: Proceed) => Promise<unknown>;
interface Interceptor {
  matches: (self: unknown) => boolean;
  handler: Handler;
}

// One dispatcher spy per intercepted method; several interceptors may share it.
interface PatchedMethod {
  target: Record<string, unknown>;
  method: string;
  spy?: jest.SpyInstance;
  original?: (...args: unknown[]) => Promise<unknown>;
  interceptors: Interceptor[];
}
const queryExec: PatchedMethod = { target: mongoose.Query.prototype as unknown as Record<string, unknown>, method: 'exec', interceptors: [] };
const modelSave: PatchedMethod = { target: mongoose.Model.prototype as unknown as Record<string, unknown>, method: 'save', interceptors: [] };
const modelDollarSave: PatchedMethod = { target: mongoose.Model.prototype as unknown as Record<string, unknown>, method: '$save', interceptors: [] };

function ensurePatched(p: PatchedMethod): void {
  if (p.spy && jest.isMockFunction(p.target[p.method])) return;
  const original = p.target[p.method] as (...args: unknown[]) => Promise<unknown>;
  p.original = original;
  p.spy = jest.spyOn(p.target as never, p.method as never).mockImplementation(function (this: unknown, ...args: unknown[]) {
    const interceptor = p.interceptors.find((i) => i.matches(this));
    const proceed: Proceed = () => original.apply(this, args);
    return interceptor ? interceptor.handler(proceed) : proceed();
  } as never);
}

function modelNameOf(self: unknown, kind: 'query' | 'doc'): string | undefined {
  if (kind === 'query') return (self as { model?: { modelName?: string } }).model?.modelName;
  return (self as { constructor?: { modelName?: string } }).constructor?.modelName;
}

/** Low-level: route matching calls through `handler(proceed)`. Prefer raceBarrier(). */
export function intercept(spec: InterceptSpec, handler: Handler): void {
  if (spec.op === 'save') {
    const s = spec;
    const matches = (self: unknown) => {
      if (modelNameOf(self, 'doc') !== s.model) return false;
      const doc = self as mongoose.Document;
      if (s.isNew !== undefined && doc.isNew !== s.isNew) return false;
      return s.where ? s.where(doc) : true;
    };
    for (const p of [modelSave, modelDollarSave]) {
      ensurePatched(p);
      p.interceptors.push({ matches, handler });
    }
    return;
  }
  const q = spec;
  const ops = Array.isArray(q.op) ? q.op : [q.op];
  const matches = (self: unknown) => {
    if (modelNameOf(self, 'query') !== q.model) return false;
    const query = self as mongoose.Query<unknown, unknown> & { op?: string };
    if (!ops.includes(query.op as QueryOp)) return false;
    return q.where ? q.where(query.getFilter() as Record<string, unknown>) : true;
  };
  ensurePatched(queryExec);
  queryExec.interceptors.push({ matches, handler });
}

/**
 * Holds the first `parties` matching calls until all have arrived (or `timeoutMs` passed since the first), then runs
 * them. Returns the gate for optional diagnostics (never assert on it).
 */
export function raceBarrier(spec: InterceptSpec & { parties?: number; timeoutMs?: number }): Gate {
  const gate = new Gate(spec.parties ?? 2, spec.timeoutMs ?? DEFAULT_BARRIER_TIMEOUT_MS);
  intercept(spec, async (proceed) => {
    await gate.arrive();
    return proceed();
  });
  return gate;
}

/** Removes every interceptor and restores the original Mongoose methods. Call in afterEach. */
export function restoreRaceBarriers(): void {
  for (const p of [queryExec, modelSave, modelDollarSave]) {
    p.interceptors = [];
    if (p.spy && jest.isMockFunction(p.target[p.method])) p.spy.mockRestore();
    p.spy = undefined;
    p.original = undefined;
  }
}

/** ObjectId-safe equality for `where` predicates. */
export const sameId = (a: unknown, b: unknown): boolean => a != null && b != null && String(a) === String(b);
