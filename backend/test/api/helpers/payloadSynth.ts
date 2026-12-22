/**
 * Synthesizes request inputs that pass a route's REAL express-validator chains (QA Phase 1A, QA-BL-043).
 *
 * On many routes validation runs before the authorization guard, so an empty request is answered 400 by validation and
 * says nothing about the guard. This helper reads each chain's validators (express-validator 7 exposes them through
 * `chain.builder.build()`), proposes candidate values, and keeps the first candidate that the chain itself accepts
 * (`chain.run` on a scratch request, the same code the route runs). Fields are solved one group at a time, so a value
 * is only kept if every chain for that field accepts it.
 *
 * It is best-effort by design: a field whose rules cannot be satisfied from the candidates (custom validators that
 * look things up in the database, regexes without a candidate, cross-field rules) is reported as unsolved, and the
 * matrix keeps that check "inconclusive" instead of guessing.
 */
import { Types } from 'mongoose';

type Location = 'body' | 'query' | 'params';

export interface ValidatorChain {
  (req: unknown, res: unknown, next: unknown): unknown;
  builder: { build(): { fields: string[]; locations: string[]; stack: StackItem[]; optional: unknown } };
  run(req: unknown, options?: { dryRun?: boolean }): Promise<{ isEmpty(): boolean; array(): unknown[] }>;
}

interface StackItem {
  validator?: { name?: string };
  options?: unknown[];
  negated?: boolean;
}

export interface SynthesizedInput {
  body: Record<string, unknown>;
  query: Record<string, unknown>;
  params: Record<string, string>;
  /** "location:field" entries no candidate satisfied. */
  unsolved: string[];
}

export function isValidatorChain(fn: unknown): fn is ValidatorChain {
  return typeof fn === 'function' && !!(fn as { builder?: { build?: unknown } }).builder?.build && typeof (fn as { run?: unknown }).run === 'function';
}

const OBJECT_ID = '64b7f0c2a1b2c3d4e5f60718';
const FUTURE = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
const GENERIC: unknown[] = [
  'QA synthesized value',
  OBJECT_ID,
  1,
  '1',
  true,
  'qa-synth@qa.example.com',
  'https://qa.example.com/path',
  FUTURE,
  FUTURE.slice(0, 10),
  ['QA item'],
  [OBJECT_ID],
  { qa: 'value' },
  'medium',
  'easy',
  'technical',
  'active',
  'en',
  'USD',
  'INR',
  '123456',
  'QA-Passw0rd-Strong-1',
  'a'.repeat(64),
  'ab'.repeat(32),
  0,
  false,
  [],
];

/** Candidates suggested by the chain's own validators first, then the generic pool. */
function candidatesFor(stack: StackItem[]): unknown[] {
  const out: unknown[] = [];
  for (const item of stack) {
    if (item.negated) continue;
    const name = item.validator?.name;
    const opt = (item.options?.[0] ?? {}) as Record<string, number> & unknown[];
    switch (name) {
      case 'isIn':
        if (Array.isArray(item.options?.[0])) out.push(...(item.options![0] as unknown[]));
        break;
      case 'isLength': {
        const min = Math.max(opt.min ?? 1, 1);
        const max = opt.max ?? Math.max(min, 24);
        out.push('Q'.repeat(Math.min(Math.max(min, Math.min(12, max)), max)));
        break;
      }
      case 'isInt':
      case 'isFloat':
      case 'isNumeric': {
        const v = opt.min !== undefined ? opt.min : opt.gt !== undefined ? opt.gt + 1 : 1;
        out.push(v, String(v));
        if (opt.max !== undefined) out.push(opt.max, String(opt.max));
        break;
      }
      case 'isMongoId':
        out.push(OBJECT_ID);
        break;
      case 'isEmail':
        out.push('qa-synth@qa.example.com');
        break;
      case 'isURL':
        out.push('https://qa.example.com/path');
        break;
      case 'isISO8601':
      case 'isDate':
        out.push(FUTURE, FUTURE.slice(0, 10));
        break;
      case 'isBoolean':
        out.push(true, 'true');
        break;
      case 'isArray': {
        const min = (opt as { min?: number }).min ?? 1;
        out.push(Array.from({ length: Math.max(min, 1) }, () => 'QA item'), Array.from({ length: Math.max(min, 1) }, () => ({ qa: 'value' })));
        break;
      }
      case 'isObject':
        out.push({ qa: 'value' });
        break;
      case 'isHexadecimal':
        out.push('ab'.repeat(32));
        break;
      case 'isUUID':
        out.push('3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b');
        break;
      case 'equals':
        if (item.options?.[0] !== undefined) out.push(item.options[0]);
        break;
      default:
        break;
    }
  }
  return [...out, ...GENERIC];
}

/** Sets `value` at an express-validator field path ("a.b", "items.*.name", "answers[0]"), creating arrays for wildcards. */
function setPath(target: Record<string, unknown>, field: string, value: unknown): void {
  const parts = field.replace(/\[(\d+|\*)\]/g, '.$1').split('.').filter(Boolean);
  let node: any = target;
  parts.forEach((part, i) => {
    const last = i === parts.length - 1;
    const key = part === '*' ? 0 : /^\d+$/.test(part) ? Number(part) : part;
    if (last) {
      node[key] = value;
      return;
    }
    const nextIsIndex = parts[i + 1] === '*' || /^\d+$/.test(parts[i + 1]);
    if (node[key] === undefined || typeof node[key] !== 'object') node[key] = nextIsIndex ? [] : {};
    node = node[key];
  });
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

function scratchRequest(input: { body: Record<string, unknown>; query: Record<string, unknown>; params: Record<string, string> }) {
  return { body: clone(input.body), query: clone(input.query), params: { ...input.params }, headers: {}, cookies: {} };
}

/** Runs `chains` against `input`; true when none of them reports an error. */
async function accepts(chains: ValidatorChain[], input: { body: Record<string, unknown>; query: Record<string, unknown>; params: Record<string, string> }): Promise<boolean> {
  const req = scratchRequest(input);
  for (const chain of chains) {
    try {
      const result = await chain.run(req, { dryRun: true });
      if (!result.isEmpty()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

type Group = { location: Location; field: string; chains: ValidatorChain[]; stack: StackItem[] };
type Input = { body: Record<string, unknown>; query: Record<string, unknown>; params: Record<string, string> };

/** For a whole-location rule: tries each named field of that location until one value satisfies both that field's chains and the rule. */
async function fillOneOptionalField(whole: Group, groups: Map<string, Group>, input: Input): Promise<boolean> {
  for (const g of groups.values()) {
    if (g.location !== whole.location || g.field === '' || g.location === 'params') continue;
    for (const candidate of candidatesFor(g.stack)) {
      const trial = clone({ body: input.body, query: input.query }) as { body: Record<string, unknown>; query: Record<string, unknown> };
      setPath(trial[g.location as 'body' | 'query'], g.field, candidate);
      const next = { ...trial, params: input.params };
      if ((await accepts(g.chains, next)) && (await accepts(whole.chains, next))) {
        input.body = trial.body;
        input.query = trial.query;
        return true;
      }
    }
  }
  return false;
}

/**
 * Builds inputs every chain accepts, starting from `params` (the URL values the caller will use). Path params are only
 * changed when the starting value fails; callers substitute changed params back into the URL.
 */
export async function synthesizeInput(chains: ValidatorChain[], params: Record<string, string>, fixedParams: string[] = []): Promise<SynthesizedInput> {
  const input = { body: {} as Record<string, unknown>, query: {} as Record<string, unknown>, params: { ...params } };
  const unsolved: string[] = [];

  // Group chains by (location, field): a value must satisfy every chain that names the field.
  const groups = new Map<string, Group>();
  for (const chain of chains) {
    const built = chain.builder.build();
    for (const location of built.locations as Location[]) {
      if (!['body', 'query', 'params'].includes(location)) continue;
      for (const field of built.fields) {
        const k = `${location}:${field}`;
        const g = groups.get(k) ?? { location, field, chains: [], stack: [] };
        g.chains.push(chain);
        g.stack.push(...built.stack);
        groups.set(k, g);
      }
    }
  }

  // Named fields first; whole-location rules (`body().custom(...)`, field "") last, once the named fields are known.
  const ordered = [...groups.entries()].sort(([, a], [, b]) => Number(a.field === '') - Number(b.field === ''));
  for (const [k, g] of ordered) {
    if (await accepts(g.chains, input)) continue; // already fine (optional field, or a valid URL param)
    if (g.field === '') {
      // e.g. "the body must contain at least one known field": supply one optional named field of this location.
      if (await fillOneOptionalField(g, groups, input)) continue;
      unsolved.push(`${k}(whole ${g.location})`);
      continue;
    }
    if (g.location === 'params' && fixedParams.includes(g.field)) {
      unsolved.push(k);
      continue;
    }
    let solved = false;
    for (const candidate of candidatesFor(g.stack)) {
      const trial = clone({ body: input.body, query: input.query }) as { body: Record<string, unknown>; query: Record<string, unknown> };
      const trialParams = { ...input.params };
      if (g.location === 'params') trialParams[g.field] = String(candidate);
      else setPath(trial[g.location], g.field, candidate);
      if (await accepts(g.chains, { ...trial, params: trialParams })) {
        input.body = trial.body;
        input.query = trial.query;
        input.params = trialParams;
        solved = true;
        break;
      }
    }
    if (!solved) unsolved.push(k);
  }

  // Cross-field rules: re-check everything together; anything still failing stays unsolved.
  for (const [k, g] of groups) {
    if (!unsolved.includes(k) && !(await accepts(g.chains, input))) unsolved.push(k);
  }
  return { ...input, unsolved };
}

export const SYNTH_OBJECT_ID = new Types.ObjectId(OBJECT_ID).toString();
