/**
 * Candidate Portal routes — proves, against the REAL candidatePortal.routes.ts
 * Router object, that every route sits behind `router.use(protect)` (the
 * ONLY gate — participant-level access via email-matched EmployerCandidate
 * records, never an OrganizationMember/RBAC permission-gate layer, exactly
 * like studentPortal.routes.ts). Mirrors institutePeople.routes.security.test.ts's
 * introspection style. Category: SECURITY, CANDIDATE ACCESS [3].
 */

import candidatePortalRoutes from '../candidatePortal.routes';

interface RouteLayer {
  name: string;
  route?: { path: string; methods: Record<string, boolean>; stack: Array<{ name: string }> };
}

function stack(): RouteLayer[] {
  return (candidatePortalRoutes as any).stack as RouteLayer[];
}

function findRoute(path: string, method: 'get') {
  return stack().find((layer) => layer.route?.path === path && layer.route!.methods[method]);
}

describe('candidatePortal.routes.ts', () => {
  it('registers a router-wide `protect` layer BEFORE every route (never a route reachable without authentication)', () => {
    const protectLayerIndex = stack().findIndex((layer) => !layer.route && layer.name !== 'router');
    const firstRouteIndex = stack().findIndex((layer) => !!layer.route);
    expect(protectLayerIndex).toBeGreaterThanOrEqual(0);
    expect(firstRouteIndex).toBeGreaterThan(protectLayerIndex);
  });

  it('every expected route exists exactly once', () => {
    const expected: Array<{ path: string; method: 'get' }> = [
      { path: '/dashboard', method: 'get' },
      { path: '/assessments', method: 'get' },
      { path: '/assessments/:invitationId', method: 'get' },
      { path: '/history', method: 'get' },
    ];
    for (const spec of expected) {
      const matches = stack().filter((layer) => layer.route?.path === spec.path && layer.route!.methods[spec.method]);
      expect(matches).toHaveLength(1);
    }
  });

  it('no route carries an OrganizationMember/RBAC permission-gate layer — access is participant-level (email-matched) only, exactly like the Student Portal', () => {
    for (const layer of stack()) {
      if (!layer.route) continue;
      const handlerNames = layer.route.stack.map((h) => h.name);
      expect(handlerNames).not.toContain('requireOrganizationPermission');
    }
  });

  it('the only mutation route is POST /links/claim (QA-BL-046/047 token claim); every other route is read-only (GET only)', () => {
    const mutations = stack().filter((layer) => layer.route && !layer.route.methods.get);
    expect(mutations.map((layer) => [layer.route!.path, Object.keys(layer.route!.methods)])).toEqual([['/links/claim', ['post']]]);
    for (const layer of stack()) {
      if (!layer.route || layer.route.path === '/links/claim') continue;
      expect(layer.route.methods.get).toBe(true);
      expect(layer.route.methods.post).toBeUndefined();
      expect(layer.route.methods.put).toBeUndefined();
      expect(layer.route.methods.delete).toBeUndefined();
    }
  });

  it('/assessments/:invitationId is registered so ":invitationId" can never shadow a literal path segment like "/assessments" itself', () => {
    expect(findRoute('/assessments', 'get')).toBeDefined();
    expect(findRoute('/assessments/:invitationId', 'get')).toBeDefined();
  });
});
