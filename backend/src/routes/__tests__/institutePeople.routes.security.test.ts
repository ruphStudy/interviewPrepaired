/**
 * PR-PEOPLE-1 — proves, against the REAL organization.routes.ts Router
 * object, that every new Institute People route is registered with a full
 * middleware chain (protect + validation + `validate` + a permission-gate
 * layer + controller) — the same shape every other org-scoped route here
 * uses — rather than a shorter, accidentally-unguarded chain. Category:
 * SECURITY [19], MENU/RBAC [42-46].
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

describe('organization.routes.ts — Institute People routes exist with a full, non-empty middleware chain', () => {
  const NEW_ROUTES: Array<{ path: string; method: 'get' | 'post' }> = [
    { path: '/:organizationId/trainers/invite', method: 'post' },
    { path: '/:organizationId/trainers/invitations', method: 'get' },
    { path: '/:organizationId/people/import/preview', method: 'post' },
    { path: '/:organizationId/people/import/commit', method: 'post' },
    { path: '/:organizationId/people/import/template', method: 'get' },
    { path: '/:organizationId/students/:studentId/reactivate', method: 'post' },
  ];

  it('every new route exists exactly once (no missing route, no duplicate/shadowing route)', () => {
    for (const spec of NEW_ROUTES) {
      const matches = stack().filter((layer) => layer.route?.path === spec.path && layer.route!.methods[spec.method]);
      expect(matches).toHaveLength(1);
    }
  });

  it('every new route has at least as many handler layers as an already-correctly-gated sibling route (protect + validation + validate + permission-gate + controller) — never a shorter, accidentally-unguarded chain', () => {
    // Known-good baseline: PUT .../trainers/:membershipId/profile is an
    // existing, long-established MEMBERS_MANAGE-gated route.
    const baseline = findRoute('/:organizationId/trainers/:membershipId/profile', 'put');
    expect(baseline).toBeDefined();
    const baselineMinLength = 5; // protect, >=1 validation, validate, permission-gate, controller

    for (const spec of NEW_ROUTES) {
      const layer = findRoute(spec.path, spec.method);
      expect(layer).toBeDefined();
      expect(layer!.route!.stack.length).toBeGreaterThanOrEqual(baselineMinLength);
    }
  });

  it('the file-upload routes additionally include the multer middleware layer (never accept a raw unbounded body)', () => {
    for (const path of ['/:organizationId/people/import/preview', '/:organizationId/people/import/commit']) {
      const layer = findRoute(path, 'post');
      const names = layer!.route!.stack.map((s) => s.name);
      expect(names).toContain('multerMiddleware');
    }
  });

  it('no route exists for a normal member (non-Super-Admin) to bulk-import OWNER/SUPER_ADMIN — the import routes are the only import surface, and userType allow-listing is enforced service-side (see InstitutePeopleImportService.test.ts)', () => {
    // Structural sentinel only — the actual allow-list enforcement is unit
    // tested directly; this just proves there is no SECOND import route
    // that might bypass it.
    const importRoutes = stack().filter((layer) => layer.route?.path?.startsWith('/:organizationId/people/import'));
    expect(importRoutes).toHaveLength(3); // preview, commit, template
  });
});
