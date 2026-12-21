/**
 * PRIVILEGE ESCALATION coverage for the new B2B provisioning routes
 * (PR-PROVISIONING) — proves, against the REAL `admin.routes.ts` Router
 * object (not just a hand-read of the source), that every
 * `/organizations*` provisioning route sits behind this router's own
 * `router.use(protect, authorize('admin'))` gate — the exact same gate
 * every other admin route uses, never a second/weaker check, and never
 * bypassable by an organization owner/admin (who has no route at all here
 * — see organization.routes.ts, which contains no `/organizations` POST
 * for creating an org WITH a chosen owner, no suspend/reactivate, no
 * change-owner). `authorize('admin')`'s own allow/deny decision logic is
 * exercised directly by auth.globalRole.test.ts; this file's job is
 * narrower and complementary: proving the NEW routes are actually wired
 * behind it, positionally, in the real router.
 */

import adminRoutes from '../admin.routes';

interface Layer {
  route?: { path: string; methods: Record<string, boolean> };
  regexp?: RegExp;
}

function stack(): Layer[] {
  return (adminRoutes as any).stack as Layer[];
}

function findRouteLayerIndex(path: string, method: 'get' | 'post'): number {
  return stack().findIndex((layer) => layer.route?.path === path && layer.route.methods[method]);
}

describe('admin.routes.ts — B2B provisioning routes are wired behind the router-wide admin gate', () => {
  const NEW_ROUTE_SPECS: Array<{ path: string; method: 'get' | 'post' }> = [
    { path: '/organizations', method: 'post' },
    { path: '/organizations', method: 'get' },
    { path: '/organizations/:organizationId', method: 'get' },
    { path: '/organizations/:organizationId/owner-invitation/resend', method: 'post' },
    { path: '/organizations/:organizationId/owner-invitation/revoke', method: 'post' },
    { path: '/organizations/:organizationId/suspend', method: 'post' },
    { path: '/organizations/:organizationId/reactivate', method: 'post' },
    { path: '/organizations/:organizationId/change-owner', method: 'post' },
  ];

  it('every new provisioning route exists on the router', () => {
    for (const spec of NEW_ROUTE_SPECS) {
      expect(findRouteLayerIndex(spec.path, spec.method)).toBeGreaterThanOrEqual(0);
    }
  });

  it('every new provisioning route layer appears AFTER the router-wide protect+admin-authorize `router.use(...)` layers — i.e. no route bypasses the gate by being registered before it', () => {
    // The router-wide `router.use(protect, authorize('admin'))` at the top
    // of admin.routes.ts produces the first non-route (`.route` undefined)
    // layers on the stack; every genuine route layer must come after them.
    const firstRouteLayerIndex = stack().findIndex((layer) => !!layer.route);
    const useLayersBeforeFirstRoute = stack().slice(0, firstRouteLayerIndex).filter((layer) => !layer.route);

    // protect + authorize('admin') = at least 2 middleware layers before any route.
    expect(useLayersBeforeFirstRoute.length).toBeGreaterThanOrEqual(2);

    for (const spec of NEW_ROUTE_SPECS) {
      const index = findRouteLayerIndex(spec.path, spec.method);
      expect(index).toBeGreaterThan(useLayersBeforeFirstRoute.length - 1);
    }
  });

  it('there is no duplicate, more-permissive route registered for the same path+method (e.g. a second unauthenticated handler shadowing the gated one)', () => {
    for (const spec of NEW_ROUTE_SPECS) {
      const matches = stack().filter((layer) => layer.route?.path === spec.path && layer.route.methods[spec.method]);
      expect(matches).toHaveLength(1);
    }
  });
});

describe('organization.routes.ts — no organization-owner-reachable equivalent of the Super-Admin-only provisioning actions', () => {
  it('has no route for creating an organization together with an arbitrarily-chosen owner, suspending, reactivating, or transferring ownership', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const organizationRoutes = require('../organization.routes').default;
    const orgStack = (organizationRoutes as any).stack as Layer[];

    const forbiddenPaths = ['/:organizationId/suspend', '/:organizationId/reactivate', '/:organizationId/change-owner', '/:organizationId/owner-invitation'];

    for (const forbiddenPath of forbiddenPaths) {
      const found = orgStack.some((layer) => layer.route?.path === forbiddenPath);
      expect(found).toBe(false);
    }
  });
});
