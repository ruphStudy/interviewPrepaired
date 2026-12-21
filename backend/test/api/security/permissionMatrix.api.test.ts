/**
 * Route permission matrix, generated from the live Express stack (QA Phase 1).
 *
 * 1. Inventory: every (method, path) the app serves, with the guard chain that
 *    runs before its handler (read from the real route stack; guards are only
 *    labelled, never replaced). Snapshotted to qa/catalog/route-inventory.json;
 *    a route or guard change fails this suite until the snapshot is regenerated
 *    with QA_UPDATE_ROUTE_INVENTORY=1 and reviewed.
 * 2. Static rules: admin routes need role:admin, organization-scoped routes need
 *    an organization guard, nothing uses the dev mock-auth middleware, the
 *    catalogued role matrix equals the source matrix.
 * 3. Live requests: every route is called as every identity below. Denials are
 *    checked on every method; "allowed" is checked on GET only, so the suite
 *    never depends on mutating anything.
 *
 * Route limiters are a pass-through in THIS file only (one request per route
 * per identity would otherwise trip them); the real limiters are tested in
 * auth/rateLimits.api.test.ts.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));
// jest.mock factories are hoisted above imports, so they can only load helpers with require().
/* eslint-disable @typescript-eslint/no-var-requires */
jest.mock('../../../src/middleware/auth', () => require('../helpers/taggedGuards').taggedAuth());
jest.mock('../../../src/middleware/organizationAccess', () => require('../helpers/taggedGuards').taggedOrgAccess());
jest.mock('../../../src/middleware/mockAuth', () => require('../helpers/taggedGuards').taggedMockAuth());
/* eslint-enable @typescript-eslint/no-var-requires */

import fs from 'fs';
import path from 'path';
import { Types } from 'mongoose';
import { api, app } from '../helpers/app';
import { buildRouteInventory, describeGuards, RouteEntry, ChainStep } from '../helpers/routeInventory';
import { GuardTag } from '../helpers/taggedGuards';
import { createUser, tokenFor, createOrganization, addMember, authHeader } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import { ORGANIZATION_ROLE_PERMISSIONS } from '../../../src/constants/organizationPermissions';
import { OrganizationMemberRole, OrganizationMemberStatus } from '../../../src/constants/organizationMember';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import Organization from '../../../src/models/Organization.model';

const REPO = path.resolve(__dirname, '../../../..');
const INVENTORY_FILE = path.join(REPO, 'qa/catalog/route-inventory.json');
const ROLES_FILE = path.join(REPO, 'qa/catalog/roles.json');

/** Routes whose path names an organization but that are authorized in the service instead of by an organization guard. Each needs a reason and a dedicated test. */
const SERVICE_AUTHORIZED_ORG_ROUTES: Record<string, string> = {
  'DELETE /api/v1/organizations/:id': 'OrganizationService.deleteOrganization matches ownerUserId itself (TC-SEC-ORG-DEL-001).',
};

/**
 * Routes whose service re-checks a STRICTER permission than the route guard. Not a security hole (it denies
 * more, never less) but the route and service disagree; logged as a backlog item for a product decision.
 * The listed roles must get exactly this denial, so any change in behaviour is caught.
 */
const SERVICE_STRICTER_THAN_ROUTE: Record<string, { target: string; roles: OrganizationMemberRole[]; reason: string }> = {
  'GET /api/v1/organizations/:organizationId/recruiters/invitations': {
    target: 'company', // an institute gets 400 from the service's company-only check first
    roles: [OrganizationMemberRole.TRAINER, OrganizationMemberRole.RECRUITER],
    reason: 'Route requires members:view; OrganizationInvitationService.getInvitations requires members:manage (QA-BL-038).',
  },
};

/** Public path patterns that are intentionally unauthenticated. Anything else without `auth` fails. */
const PUBLIC_ALLOWED: RegExp[] = [
  /^GET \/(health|live|ready)$/,
  /^POST \/api\/v1\/auth\/(register|login|forgot-password)$/,
  /^PUT \/api\/v1\/auth\/reset-password\/:token$/,
  /^GET \/api\/v1\/auth\/verify-email\/:token$/,
  /^(GET|POST|PUT) \/api\/v1\/public\/employer-interview-invitations\/:token(\/.*)?$/,
  /^GET \/api\/v1\/organization-invitations\/:token$/,
  /^POST \/api\/v1\/organization-invitations\/:token\/activate$/,
  /^POST \/api\/v1\/(billing\/webhooks\/razorpay|webhooks\/email\/resend)$/,
  /^GET \/api\/v1\/(subscription\/plans|billing\/credit-packs|privacy\/policy-config)$/,
  /^GET \/api\/v1\/dev-storage\/read$/,
];

// ---------------------------------------------------------------------------
// Identities
// ---------------------------------------------------------------------------
interface Identity {
  key: string;
  token?: string;
  userRole?: 'user' | 'admin';
  verified?: boolean;
  /** Active membership role in the target organization, if any. */
  orgRole?: OrganizationMemberRole;
  orgSuspended?: boolean;
}

interface Target {
  key: string;
  orgId: string;
  identities: Identity[];
}

const ORG_ROLES = [OrganizationMemberRole.OWNER, OrganizationMemberRole.ADMIN, OrganizationMemberRole.TRAINER, OrganizationMemberRole.RECRUITER, OrganizationMemberRole.MEMBER];

let routes: RouteEntry[] = [];
let company: Target;
let institute: Target;
let suspended: Target;
let mail: EmailSink;

beforeAll(async () => {
  mail = captureEmails();
  routes = buildRouteInventory(app);

  const identity = async (key: string, opts: Pick<Identity, 'userRole' | 'verified'> = {}): Promise<Identity> => {
    const userRole = opts.userRole ?? 'user';
    const verified = opts.verified ?? true;
    const user = await createUser({ label: key, role: userRole, isVerified: verified });
    return { key, token: await tokenFor(user), userRole, verified };
  };

  const build = async (type: OrganizationType, prefix: string): Promise<Target> => {
    const ownerUser = await createUser({ label: `${prefix}-owner` });
    const { organization } = await createOrganization({ type, owner: ownerUser });
    const ids: Identity[] = [{ key: `${prefix}:owner`, token: await tokenFor(ownerUser), userRole: 'user', verified: true, orgRole: OrganizationMemberRole.OWNER }];
    for (const role of ORG_ROLES.slice(1)) {
      const user = await createUser({ label: `${prefix}-${role}` });
      await addMember(organization, user, role);
      ids.push({ key: `${prefix}:${role}`, token: await tokenFor(user), userRole: 'user', verified: true, orgRole: role });
    }
    return { key: prefix, orgId: organization._id.toString(), identities: ids };
  };

  company = await build(OrganizationType.COMPANY, 'company');
  institute = await build(OrganizationType.INSTITUTE, 'institute');

  // Identities with no usable membership in the company organization.
  const outsider = await identity('outsider');
  const superAdmin = await identity('super-admin', { userRole: 'admin' });
  const unverified = await identity('unverified', { verified: false });
  const otherOrgOwner = await createUser({ label: 'other-org-owner' });
  await createOrganization({ owner: otherOrgOwner });
  const inactiveAdminUser = await createUser({ label: 'inactive-admin' });
  const companyOrg = await Organization.findById(company.orgId);
  await addMember(companyOrg!, inactiveAdminUser, OrganizationMemberRole.ADMIN, OrganizationMemberStatus.INACTIVE);
  company.identities.push(
    { key: 'guest' },
    outsider,
    superAdmin,
    unverified,
    { key: 'other-org-owner', token: await tokenFor(otherOrgOwner), userRole: 'user', verified: true },
    { key: 'inactive-admin-member', token: await tokenFor(inactiveAdminUser), userRole: 'user', verified: true }
  );

  const suspendedOwner = await createUser({ label: 'suspended-owner' });
  const { organization: suspendedOrg } = await createOrganization({ owner: suspendedOwner, status: OrganizationStatus.SUSPENDED });
  suspended = {
    key: 'suspended',
    orgId: suspendedOrg._id.toString(),
    identities: [{ key: 'suspended:owner', token: await tokenFor(suspendedOwner), userRole: 'user', verified: true, orgRole: OrganizationMemberRole.OWNER, orgSuspended: true }],
  };
}, 120000);

afterAll(() => mail.restore());

// ---------------------------------------------------------------------------
// Expected outcome from the guard chain
// ---------------------------------------------------------------------------
type Denial = { status: number; message?: RegExp; code?: string };
type Expectation = { allowed: true } | { allowed: false; denial: Denial; stepIndex: number };

const DENY = {
  auth: { status: 401 },
  role: { status: 403, message: /^User role '\w+' is not authorized to access this route$/ },
  verified: { status: 403, code: 'EMAIL_NOT_VERIFIED' },
  noAccess: { status: 403, message: /^You do not have access to this organization$/ },
  noPermission: { status: 403, message: /^You do not have permission to perform this action$/ },
  notOwner: { status: 403, message: /^Only the organization owner may perform this action$/ },
  suspended: { status: 409, message: /^Organization is suspended$/ },
};

function expectationFor(route: RouteEntry, who: Identity): Expectation {
  for (let i = 0; i < route.chain.length; i++) {
    const g = route.chain[i] as ChainStep;
    const deny = (denial: Denial): Expectation => ({ allowed: false, denial, stepIndex: i });
    switch (g.kind) {
      case 'protect':
        if (!who.token) return deny(DENY.auth);
        break;
      case 'role':
        if (!who.userRole || !g.roles.includes(who.userRole)) return deny(DENY.role);
        break;
      case 'verifiedEmail':
        if (!who.verified) return deny(DENY.verified);
        break;
      case 'orgPermission':
        if (!who.orgRole) return deny(DENY.noAccess);
        if (!ORGANIZATION_ROLE_PERMISSIONS[who.orgRole].includes(g.permission as never)) return deny(DENY.noPermission);
        if (who.orgSuspended && !g.permission.endsWith(':view')) return deny(DENY.suspended);
        break;
      case 'orgContext':
        if (!who.orgRole) return deny(DENY.noAccess);
        break;
      case 'orgOwner':
        if (!who.orgRole) return deny(DENY.noAccess);
        if (who.orgRole !== OrganizationMemberRole.OWNER) return deny(DENY.notOwner);
        if (who.orgSuspended) return deny(DENY.suspended);
        break;
      default:
        break;
    }
  }
  return { allowed: true };
}

/** True when the response is one of the gate denials above (i.e. a guard, not the handler, answered). */
function isGateDenial(res: { status: number; body: any }, route: RouteEntry): boolean {
  if (res.status === 401) return true;
  if (res.body?.code === 'EMAIL_NOT_VERIFIED') return true;
  const msg = String(res.body?.message ?? '');
  return (
    (res.status === 403 && [DENY.role, DENY.noAccess, DENY.noPermission, DENY.notOwner].some((d) => d.message!.test(msg))) ||
    (res.status === 409 && DENY.suspended.message!.test(msg)) ||
    (res.status === 404 && msg === 'Organization not found' && !!orgParamOf(route))
  );
}

function matchesDenial(res: { status: number; body: any }, d: Denial): boolean {
  if (res.status !== d.status) return false;
  if (d.code && res.body?.code !== d.code) return false;
  if (d.message && !d.message.test(String(res.body?.message ?? ''))) return false;
  return true;
}

function orgParamOf(route: RouteEntry): string | undefined {
  const g = route.guards.find((x): x is Extract<GuardTag, { param: string }> => 'param' in x);
  return g?.param;
}

function concreteUrl(route: RouteEntry, orgId: string): string {
  const orgParam = orgParamOf(route);
  return route.path.replace(/:([A-Za-z0-9_]+)/g, (_m, name: string) => {
    if (name === orgParam) return orgId;
    if (/token/i.test(name)) return 'ab'.repeat(32);
    return new Types.ObjectId().toString();
  });
}

async function call(route: RouteEntry, url: string, who: Identity) {
  const method = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
  let req = api()[method](url);
  if (who.token) req = req.set(authHeader(who.token));
  if (method !== 'get' && method !== 'delete') req = req.send({});
  return req;
}

const key = (r: RouteEntry) => `${r.method} ${r.path}`;

// ---------------------------------------------------------------------------
// Results shared with the summary test
// ---------------------------------------------------------------------------
const findings = {
  checked: 0,
  deniedOk: 0,
  allowedOk: 0,
  maskedByValidation: [] as string[],
  serviceStricter: [] as string[],
  serverErrors: [] as string[],
  violations: [] as string[],
};

describe('Route inventory', () => {
  it('[TC-SEC-MATRIX-001] matches the reviewed snapshot in qa/catalog/route-inventory.json', () => {
    const current = {
      $comment: 'Generated by backend/test/api/security/permissionMatrix.api.test.ts from the live Express stack. Regenerate with QA_UPDATE_ROUTE_INVENTORY=1 npm run test:api, then review the diff.',
      totalRoutes: routes.length,
      routes: routes.map((r) => ({ method: r.method, path: r.path, guards: describeGuards(r.guards) })),
    };
    if (process.env.QA_UPDATE_ROUTE_INVENTORY === '1') {
      fs.writeFileSync(INVENTORY_FILE, `${JSON.stringify(current, null, 2)}\n`);
    }
    const saved = JSON.parse(fs.readFileSync(INVENTORY_FILE, 'utf8'));
    expect(current.routes).toEqual(saved.routes);
  });

  it('[TC-SEC-MATRIX-002] the catalogued role matrix equals the source of truth in organizationPermissions.ts', () => {
    const catalog = JSON.parse(fs.readFileSync(ROLES_FILE, 'utf8')).permissionMatrix;
    for (const [permission, flags] of Object.entries<boolean[]>(catalog.permissions)) {
      catalog.roles.forEach((role: OrganizationMemberRole, i: number) => {
        expect([permission, role, ORGANIZATION_ROLE_PERMISSIONS[role].includes(permission as never)]).toEqual([permission, role, flags[i]]);
      });
    }
    const allSource = new Set(Object.values(ORGANIZATION_ROLE_PERMISSIONS).flat());
    expect(new Set(Object.keys(catalog.permissions))).toEqual(allSource);
  });

  it('[TC-SEC-MATRIX-003] static guard rules hold for every route', () => {
    const problems: string[] = [];
    for (const r of routes) {
      const k = key(r);
      const kinds = r.guards.map((g) => g.kind);
      if (kinds.includes('mockAuth')) problems.push(`${k}: uses the dev mock-auth middleware`);
      if (!kinds.includes('protect') && !PUBLIC_ALLOWED.some((re) => re.test(k))) problems.push(`${k}: unauthenticated but not on the public allow-list`);
      if (kinds.length && kinds[0] !== 'protect' && kinds.includes('protect')) problems.push(`${k}: a guard runs before authentication`);
      if (r.path.startsWith('/api/v1/admin/') && !r.guards.some((g) => g.kind === 'role' && g.roles.length === 1 && g.roles[0] === 'admin')) {
        problems.push(`${k}: admin route without role:admin`);
      }
      const orgScoped = /\/organizations\/:(organizationId|id)(\/|$)/.test(r.path) && !r.path.startsWith('/api/v1/admin/');
      const hasOrgGuard = r.guards.some((g) => g.kind === 'orgPermission' || g.kind === 'orgContext' || g.kind === 'orgOwner');
      if (orgScoped && !hasOrgGuard && !SERVICE_AUTHORIZED_ORG_ROUTES[k]) problems.push(`${k}: organization-scoped route without an organization guard`);
      const orgGuard = r.guards.find((g): g is Extract<GuardTag, { param: string }> => 'param' in g);
      if (orgGuard && !r.path.includes(`:${orgGuard.param}`)) problems.push(`${k}: organization guard reads :${orgGuard.param}, which is not in the path`);
    }
    expect(problems).toEqual([]);
  });
});

describe('Live authorization of every route', () => {
  const routeList: RouteEntry[] = buildRouteInventory(app);

  it.each(routeList.map((r) => [key(r), r] as const))('[TC-SEC-MATRIX-004] %s', async (_k, r) => {
    const targets: Target[] = [company];
    if (r.method === 'GET') targets.push(institute);
    if (r.guards.some((g) => g.kind === 'orgPermission' || g.kind === 'orgOwner')) targets.push(suspended);

    for (const target of targets) {
      for (const who of target.identities) {
        const expected = expectationFor(r, who);
        if (expected.allowed && r.method !== 'GET') continue; // allowed mutations are not exercised here
        const url = concreteUrl(r, target.orgId);
        const res = await call(r, url, who);
        findings.checked += 1;
        const label = `${r.method} ${url.replace(target.orgId, `<${target.key}>`)} as ${who.key}`;

        if (res.status >= 500) findings.serverErrors.push(`${label} -> ${res.status} ${res.body?.message ?? res.body?.error ?? ''}`);

        const stricter = SERVICE_STRICTER_THAN_ROUTE[key(r)];
        if (expected.allowed && stricter && stricter.target === target.key && who.orgRole && stricter.roles.includes(who.orgRole)) {
          if (matchesDenial(res, DENY.noPermission)) findings.serviceStricter.push(`${label}: ${stricter.reason}`);
          else findings.violations.push(`${label}: expected the service-level denial (${stricter.reason}), got ${res.status}`);
          continue;
        }

        if (expected.allowed) {
          if (isGateDenial(res, r)) findings.violations.push(`${label}: expected access, got ${res.status} ${res.body?.message}`);
          else findings.allowedOk += 1;
          continue;
        }

        if (matchesDenial(res, expected.denial)) {
          findings.deniedOk += 1;
          continue;
        }
        const validationFirst = r.chain.slice(0, expected.stepIndex).some((s) => s.kind === 'validate');
        if (res.status === 400 && validationFirst) {
          findings.maskedByValidation.push(label);
          continue;
        }
        findings.violations.push(`${label}: expected ${expected.denial.status}${expected.denial.code ? ` ${expected.denial.code}` : ''}, got ${res.status} ${res.body?.message ?? ''}`);
      }
    }
  });

  afterAll(() => {
    const out = process.env.QA_MATRIX_REPORT;
    if (out) fs.writeFileSync(out, JSON.stringify(findings, null, 2));
  });
});

describe('Matrix results', () => {
  it('[TC-SEC-MATRIX-005] no identity was granted or denied differently from the guard chain', () => {
    expect(findings.checked).toBeGreaterThan(1000);
    expect(findings.violations).toEqual([]);
  });
});
