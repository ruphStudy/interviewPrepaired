/**
 * Builds the route inventory from the live Express 4 stack (QA Phase 1).
 *
 * Every (method, path) the app actually serves is listed with the guards that
 * run before its handler, in order, as labelled by taggedGuards.ts. Router-level
 * `router.use(protect, ...)` guards are carried onto every later route of that
 * router, exactly as Express applies them.
 */
import { GuardTag, readTag } from './taggedGuards';
import { isValidatorChain, ValidatorChain } from './payloadSynth';

export type ChainStep = GuardTag | { kind: 'validate' };

export interface RouteEntry {
  method: string;
  path: string;
  /** Guards only, in execution order. */
  guards: GuardTag[];
  /** Guards plus the request-validation step, in execution order (validation can answer 400 before a later guard runs). */
  chain: ChainStep[];
  /** The route's own express-validator chains, in order (used to synthesize valid inputs — QA-BL-043). */
  validators: ValidatorChain[];
}

interface Layer {
  name: string;
  handle: any;
  regexp: RegExp & { fast_slash?: boolean };
  keys: { name: string }[];
  route?: { path: string | string[]; methods: Record<string, boolean>; stack: Layer[] };
}

/** Recovers the mount path Express 4 compiled into a router layer's regexp. */
export function mountPath(layer: Layer): string {
  if (layer.regexp.fast_slash) return '';
  let src = layer.regexp.source
    .replace(/^\^/, '')
    .replace(/\\\/\?\(\?=\\\/\|\$\)$/, '') // trailing "\/?(?=\/|$)"
    .replace(/\(\?:\(\[\^\\\/\]\+\?\)\)/g, () => ':param'); // ":param" segments
  let i = 0;
  src = src.replace(/:param/g, () => `:${layer.keys[i++]?.name ?? 'param'}`);
  return src.replace(/\\\//g, '/').replace(/\\(.)/g, '$1');
}

function walk(stack: Layer[], prefix: string, inherited: GuardTag[], out: RouteEntry[]): void {
  const guards = [...inherited];
  for (const layer of stack) {
    if (layer.route) {
      const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      const own: ChainStep[] = layer.route.stack
        .map((l): ChainStep | undefined => readTag(l.handle) ?? (l.handle?.name === 'validate' ? { kind: 'validate' } : undefined))
        .filter((t): t is ChainStep => !!t);
      const ownGuards = own.filter((t): t is GuardTag => t.kind !== 'validate');
      const methods = Object.keys(layer.route.methods).filter((m) => layer.route!.methods[m] && m !== '_all');
      for (const p of paths) {
        for (const method of methods) {
          out.push({
            method: method.toUpperCase(),
            path: `${prefix}${p === '/' && prefix ? '' : p}`,
            guards: [...guards, ...ownGuards],
            chain: [...guards, ...own],
            validators: layer.route.stack.map((l) => l.handle).filter(isValidatorChain),
          });
        }
      }
    } else if (layer.name === 'router' && layer.handle?.stack) {
      walk(layer.handle.stack, `${prefix}${mountPath(layer)}`, guards, out);
    } else {
      const t = readTag(layer.handle);
      if (t) guards.push(t); // router.use(guard): applies to every later layer of this router
    }
  }
}

/** Routes in the order Express tries them (declaration order) — what route-shadowing analysis needs. */
export function buildRouteInventoryInOrder(app: any): RouteEntry[] {
  // Express 4 builds the router lazily.
  const stack: Layer[] = app._router.stack;
  const out: RouteEntry[] = [];
  walk(stack, '', [], out);
  return out;
}

export function buildRouteInventory(app: any): RouteEntry[] {
  const out = buildRouteInventoryInOrder(app);
  return out.sort((a, b) => (a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path)));
}

export function describeGuards(guards: GuardTag[]): string {
  if (!guards.length) return 'public';
  return guards
    .map((g) => {
      switch (g.kind) {
        case 'protect':
          return 'auth';
        case 'verifiedEmail':
          return 'verified-email';
        case 'role':
          return `role:${g.roles.join('|')}`;
        case 'orgPermission':
          return `org:${g.permission}`;
        case 'orgContext':
          return 'org:member';
        case 'orgOwner':
          return 'org:owner';
        case 'mockAuth':
          return 'MOCK-AUTH';
      }
    })
    .join(' + ');
}
