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
 *    never depends on mutating anything. A suspended and an ARCHIVED
 *    organization are targets too: both must refuse every mutating
 *    organization route with 409 and keep reads open (D6, QA-BL-007).
 * 4. Validation-first routes (QA-BL-043): when validation answers 400 before
 *    the guard could run, the request is repeated with inputs synthesized from
 *    the route's own validation chains (helpers/payloadSynth.ts), so the GUARD
 *    answers. Only checks whose inputs cannot be synthesized stay
 *    "inconclusive", and those are listed by name.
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
import { synthesizeInput, SynthesizedInput } from '../helpers/payloadSynth';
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
 * more, never less) but the route and service disagree, so each entry needs a backlog item. The listed roles
 * must get exactly this denial, so any change in behaviour is caught. Empty since QA-BL-038 aligned the
 * recruiter and trainer invitation-list routes with their service (members:manage).
 */
const SERVICE_STRICTER_THAN_ROUTE: Record<string, { target: string; roles: OrganizationMemberRole[]; reason: string }> = {
  // Phase 2C: management batch readiness is owner/admin only in the service (QA-BL-077); trainers use the
  // assignment-scoped /trainer-batches/:batchId/readiness route. No owner/admin-only view permission exists to
  // express this at the route (organization:update would wrongly block archived-organization reads).
  'GET /api/v1/organizations/:organizationId/batches/:batchId/readiness': {
    target: 'institute',
    roles: [OrganizationMemberRole.TRAINER, OrganizationMemberRole.RECRUITER],
    reason: 'QA-BL-077: management batch readiness is owner/admin only (InstituteBatchReadinessService)',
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
  // QA-6B student consent flow: only the preview is public (accept/decline require a verified sign-in).
  /^GET \/api\/v1\/student-link-invitations\/:token$/,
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
  orgArchived?: boolean;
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
let archived: Target;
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

  const archivedOwner = await createUser({ label: 'archived-owner' });
  const { organization: archivedOrg } = await createOrganization({ owner: archivedOwner, status: OrganizationStatus.ARCHIVED });
  const archivedAdmin = await createUser({ label: 'archived-admin' });
  await addMember(archivedOrg, archivedAdmin, OrganizationMemberRole.ADMIN);
  archived = {
    key: 'archived',
    orgId: archivedOrg._id.toString(),
    identities: [
      { key: 'archived:owner', token: await tokenFor(archivedOwner), userRole: 'user', verified: true, orgRole: OrganizationMemberRole.OWNER, orgArchived: true },
      { key: 'archived:admin', token: await tokenFor(archivedAdmin), userRole: 'user', verified: true, orgRole: OrganizationMemberRole.ADMIN, orgArchived: true },
    ],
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
  archived: { status: 409, message: /^Organization is archived$/ },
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
        if (who.orgArchived && !g.permission.endsWith(':view')) return deny(DENY.archived);
        break;
      case 'orgContext':
        if (!who.orgRole) return deny(DENY.noAccess);
        break;
      case 'orgOwner':
        if (!who.orgRole) return deny(DENY.noAccess);
        if (who.orgRole !== OrganizationMemberRole.OWNER) return deny(DENY.notOwner);
        if (who.orgSuspended) return deny(DENY.suspended);
        if (who.orgArchived) return deny(DENY.archived);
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
    (res.status === 409 && (DENY.suspended.message!.test(msg) || DENY.archived.message!.test(msg))) ||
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

function concreteParams(route: RouteEntry, orgId: string): Record<string, string> {
  const orgParam = orgParamOf(route);
  const params: Record<string, string> = {};
  for (const [, name] of route.path.matchAll(/:([A-Za-z0-9_]+)/g)) {
    params[name] = name === orgParam ? orgId : /token/i.test(name) ? 'ab'.repeat(32) : new Types.ObjectId().toString();
  }
  return params;
}

function urlFor(route: RouteEntry, params: Record<string, string>, query: Record<string, unknown> = {}): string {
  const path = route.path.replace(/:([A-Za-z0-9_]+)/g, (_m, name: string) => encodeURIComponent(params[name]));
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) qs.append(k, typeof v === 'string' ? v : JSON.stringify(v));
  const q = qs.toString();
  return q ? `${path}?${q}` : path;
}

function concreteUrl(route: RouteEntry, orgId: string): string {
  return urlFor(route, concreteParams(route, orgId));
}

async function call(route: RouteEntry, url: string, who: Identity, body: Record<string, unknown> = {}) {
  const method = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
  let req = api()[method](url);
  if (who.token) req = req.set(authHeader(who.token));
  if (method !== 'get' && method !== 'delete') req = req.send(body);
  return req;
}

/** Inputs that pass the route's own validation, per (route, target) — computed once (QA-BL-043). */
const synthCache = new Map<string, Promise<SynthesizedInput>>();
function synthesizedFor(route: RouteEntry, orgId: string): Promise<SynthesizedInput> {
  const k = `${key(route)}@${orgId}`;
  if (!synthCache.has(k)) {
    const orgParam = orgParamOf(route);
    synthCache.set(k, synthesizeInput(route.validators, concreteParams(route, orgId), orgParam ? [orgParam] : []));
  }
  return synthCache.get(k)!;
}

const isValidationError = (res: { status: number; body: any }) => res.status === 400 && res.body?.message === 'Validation Error';

const key = (r: RouteEntry) => `${r.method} ${r.path}`;

// ---------------------------------------------------------------------------
// Results shared with the summary test
// ---------------------------------------------------------------------------
const findings = {
  checked: 0,
  deniedOk: 0,
  allowedOk: 0,
  /** Denials first hidden by validation, then confirmed against the guard with synthesized valid inputs (QA-BL-043). */
  deniedViaSynthesizedInput: 0,
  /** Still inconclusive: no valid input could be synthesized, so validation answered again. Listed with the unsolved fields. */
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
    if (r.guards.some((g) => g.kind === 'orgPermission' || g.kind === 'orgOwner')) targets.push(suspended, archived);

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
          // QA-BL-043: validation answered before the guard. Retry with inputs the route's validation accepts.
          const synth = await synthesizedFor(r, target.orgId);
          const retry = await call(r, urlFor(r, synth.params, synth.query), who, synth.body);
          findings.checked += 1;
          if (retry.status >= 500) findings.serverErrors.push(`${label} (synthesized input) -> ${retry.status} ${retry.body?.message ?? retry.body?.error ?? ''}`);
          if (matchesDenial(retry, expected.denial)) {
            findings.deniedViaSynthesizedInput += 1;
          } else if (isValidationError(retry)) {
            findings.maskedByValidation.push(`${label} [unsolved: ${synth.unsolved.join(', ') || 'cross-field rule'}]`);
          } else {
            findings.violations.push(`${label} (synthesized valid input): expected ${expected.denial.status}${expected.denial.code ? ` ${expected.denial.code}` : ''}, got ${retry.status} ${retry.body?.message ?? ''}`);
          }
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
    // Phase 1B: every check is conclusive (the guard itself answered) and no request produced a server error.
    expect(findings.maskedByValidation).toEqual([]);
    expect(findings.serverErrors).toEqual([]);
  });
});
