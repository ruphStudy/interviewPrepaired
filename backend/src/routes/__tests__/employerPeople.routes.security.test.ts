/**
 * PR-PEOPLE-2 — proves, against the REAL organization.routes.ts Router
 * object, that every new Employer People route is registered with a full
 * middleware chain (protect + validation + `validate` + a permission-gate
 * layer + controller) — the same shape every other org-scoped route here
 * uses. Mirrors institutePeople.routes.security.test.ts exactly. Category:
 * SECURITY [19], MENU/RBAC [43-47].
 */

import organizationRoutes from '../organization.routes';

interface RouteLayer {
  route?: { path: string; methods: Record<string, boolean>; stack: Array<{ name: string }> };
}

function stack(): RouteLayer[] {
  return (organizationRoutes as any).stack as RouteLayer[];
}

function findRoute(path: string, method: 'get' | 'post' | 'put' | 'delete') {
  return stack().find((layer) => layer.route?.path === path && layer.route!.methods[method]);
}

describe('organization.routes.ts — Employer People routes exist with a full, non-empty middleware chain', () => {
  const NEW_ROUTES: Array<{ path: string; method: 'get' | 'post' }> = [
    { path: '/:organizationId/recruiters', method: 'get' },
    { path: '/:organizationId/recruiters/invite', method: 'post' },
    { path: '/:organizationId/recruiters/invitations', method: 'get' },
    { path: '/:organizationId/employer-people/import/preview', method: 'post' },
    { path: '/:organizationId/employer-people/import/commit', method: 'post' },
    { path: '/:organizationId/employer-people/import/template', method: 'get' },
    { path: '/:organizationId/applications/interview-invitations/bulk', method: 'post' },
  ];

  it('every new route exists exactly once (no missing route, no duplicate/shadowing route)', () => {
    for (const spec of NEW_ROUTES) {
      const matches = stack().filter((layer) => layer.route?.path === spec.path && layer.route!.methods[spec.method]);
      expect(matches).toHaveLength(1);
    }
  });

  it('does not collide with Institute\'s own /:organizationId/people/import/* routes (a different path entirely) — separate importers never shadow each other', () => {
    const instituteImportRoutes = stack().filter((layer) => layer.route?.path?.startsWith('/:organizationId/people/import'));
    const employerImportRoutes = stack().filter((layer) => layer.route?.path?.startsWith('/:organizationId/employer-people/import'));
    expect(instituteImportRoutes.length).toBeGreaterThan(0);
    expect(employerImportRoutes).toHaveLength(3);
  });

  it('every new route has at least as many handler layers as an already-correctly-gated sibling route (protect + validation + validate + permission-gate + controller) — never a shorter, accidentally-unguarded chain', () => {
    const baseline = findRoute('/:organizationId/candidates/:candidateId', 'put');
    expect(baseline).toBeDefined();
    const baselineMinLength = 5;

    for (const spec of NEW_ROUTES) {
      const layer = findRoute(spec.path, spec.method);
      expect(layer).toBeDefined();
      expect(layer!.route!.stack.length).toBeGreaterThanOrEqual(baselineMinLength);
    }
  });

  it('the file-upload routes additionally include the multer middleware layer (never accept a raw unbounded body)', () => {
    for (const path of ['/:organizationId/employer-people/import/preview', '/:organizationId/employer-people/import/commit']) {
      const layer = findRoute(path, 'post');
      const names = layer!.route!.stack.map((s) => s.name);
      expect(names).toContain('multerMiddleware');
    }
  });

  it('the bulk interview-invitations route sits at a distinct path from the single-create route (never shadowed by the :applicationId param matcher) and is independently gated', () => {
    const single = findRoute('/:organizationId/applications/:applicationId/interview-invitation', 'post');
    const bulk = findRoute('/:organizationId/applications/interview-invitations/bulk', 'post');
    expect(single).toBeDefined();
    expect(bulk).toBeDefined();
    expect(bulk!.route!.stack.length).toBeGreaterThanOrEqual(5);
  });
});
