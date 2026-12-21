/**
 * Test-only instrumentation for the permission matrix (QA Phase 1).
 *
 * The REAL guard functions run unchanged; each one is only labelled with a
 * non-enumerable `__qa` property describing what it enforces, so the route
 * inventory can read each route's guard chain straight from the Express stack.
 *
 * Usage, at the top of a test file (before the app is imported):
 *   jest.mock('../../../src/middleware/auth', () => require('../helpers/taggedGuards').taggedAuth());
 *   jest.mock('../../../src/middleware/organizationAccess', () => require('../helpers/taggedGuards').taggedOrgAccess());
 */
export type GuardTag =
  | { kind: 'protect' }
  | { kind: 'verifiedEmail' }
  | { kind: 'role'; roles: string[] }
  | { kind: 'orgPermission'; permission: string; param: string }
  | { kind: 'orgContext'; param: string }
  | { kind: 'orgOwner'; param: string }
  | { kind: 'mockAuth' };

type Fn = (...args: any[]) => any;

export function tag<T extends Fn>(fn: T, meta: GuardTag): T {
  Object.defineProperty(fn, '__qa', { value: meta, enumerable: false });
  return fn;
}

export function readTag(fn: unknown): GuardTag | undefined {
  return (fn as { __qa?: GuardTag } | undefined)?.__qa;
}

export function taggedAuth() {
  const actual = jest.requireActual('../../../src/middleware/auth');
  return {
    ...actual,
    protect: tag(actual.protect, { kind: 'protect' }),
    requireVerifiedEmail: tag(actual.requireVerifiedEmail, { kind: 'verifiedEmail' }),
    requireGlobalSuperAdmin: tag(actual.requireGlobalSuperAdmin, { kind: 'role', roles: ['admin'] }),
    authorize: (...roles: string[]) => tag(actual.authorize(...roles), { kind: 'role', roles }),
  };
}

export function taggedOrgAccess() {
  const actual = jest.requireActual('../../../src/middleware/organizationAccess');
  return {
    ...actual,
    requireOrganizationPermission: (permission: string, options: { paramName?: string } = {}) =>
      tag(actual.requireOrganizationPermission(permission, options), {
        kind: 'orgPermission',
        permission,
        param: options.paramName ?? 'organizationId',
      }),
    loadOrganizationContext: (options: { paramName?: string } = {}) =>
      tag(actual.loadOrganizationContext(options), { kind: 'orgContext', param: options.paramName ?? 'organizationId' }),
    requireOrganizationOwner: (options: { paramName?: string } = {}) =>
      tag(actual.requireOrganizationOwner(options), { kind: 'orgOwner', param: options.paramName ?? 'organizationId' }),
  };
}

export function taggedMockAuth() {
  const actual = jest.requireActual('../../../src/middleware/mockAuth');
  return { ...actual, mockAuthForDev: tag(actual.mockAuthForDev, { kind: 'mockAuth' }) };
}
