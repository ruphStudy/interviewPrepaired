/**
 * Fake backend for frontend tests (QA Phase 3), answered over HTTP by MSW so the
 * real axios clients, auth interceptors and React contexts run unchanged.
 *
 * Role permissions come from qa/catalog/roles.json, the catalog copy of
 * backend/src/constants/organizationPermissions.ts that the backend permission
 * test already checks against the source, so the UI is tested against the real matrix.
 */
import { http, HttpResponse, type HttpHandler } from 'msw';
import roles from '../../../qa/catalog/roles.json';
import type {
  OrganizationDetail,
  OrganizationMemberRole,
  OrganizationPermission,
  OrganizationStatus,
  OrganizationType,
} from '../api/organizationApi';
import { API, server } from './server';

export { API, server };

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

export const ok = <T,>(data: T, status = 200) => HttpResponse.json({ success: true, data }, { status });
export const fail = (status: number, message: string, code?: string, extra: Record<string, unknown> = {}) =>
  HttpResponse.json({ success: false, message, ...(code ? { code } : {}), ...extra }, { status });

/** Bearer token sent with a request, or null. */
export const bearerOf = (request: Request) => {
  const m = /^Bearer\s+(.+)$/i.exec(request.headers.get('authorization') || '');
  return m ? m[1] : null;
};

// ---------------------------------------------------------------------------
// Roles and permissions
// ---------------------------------------------------------------------------

const matrix = roles.permissionMatrix as { roles: string[]; permissions: Record<string, boolean[]> };
export const permissionsFor = (role: OrganizationMemberRole): OrganizationPermission[] => {
  const i = matrix.roles.indexOf(role);
  if (i < 0) throw new Error(`Unknown organization role ${role}`);
  return Object.entries(matrix.permissions)
    .filter(([, allowed]) => allowed[i])
    .map(([p]) => p as OrganizationPermission);
};

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

export interface TestUser {
  id: string;
  name: string;
  email: string;
  role: 'user' | 'admin';
  isVerified?: boolean;
}

export const makeUser = (overrides: Partial<TestUser> = {}): TestUser => ({
  id: 'user-1',
  name: 'Asha Rao',
  email: 'asha@qa.example.com',
  role: 'user',
  isVerified: true,
  ...overrides,
});

export const USERS = {
  individual: makeUser({ id: 'u-individual', name: 'Indu Individual', email: 'individual@qa.example.com' }),
  superAdmin: makeUser({ id: 'u-admin', name: 'Sam Superadmin', email: 'admin@qa.example.com', role: 'admin' }),
  companyOwner: makeUser({ id: 'u-company-owner', name: 'Cora Owner', email: 'owner@acme.qa.example.com' }),
  recruiter: makeUser({ id: 'u-recruiter', name: 'Riya Recruiter', email: 'recruiter@acme.qa.example.com' }),
  member: makeUser({ id: 'u-member', name: 'Manoj Member', email: 'member@acme.qa.example.com' }),
  candidate: makeUser({ id: 'u-candidate', name: 'Kabir Candidate', email: 'candidate@qa.example.com' }),
  instituteOwner: makeUser({ id: 'u-institute-owner', name: 'Ines Owner', email: 'owner@sunrise.qa.example.com' }),
  trainer: makeUser({ id: 'u-trainer', name: 'Tara Trainer', email: 'trainer@sunrise.qa.example.com' }),
  student: makeUser({ id: 'u-student', name: 'Asha Student', email: 'student@sunrise.qa.example.com' }),
} as const;

const NOW = '2026-12-01T10:00:00.000Z';
export const makeOrganization = (type: OrganizationType, overrides: Partial<OrganizationDetail> = {}): OrganizationDetail => ({
  id: type === 'company' ? 'org-company' : 'org-institute',
  name: type === 'company' ? 'Acme Hiring' : 'Sunrise Institute',
  slug: type === 'company' ? 'acme-hiring' : 'sunrise-institute',
  type,
  status: 'active' as OrganizationStatus,
  settings: {},
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});
export const COMPANY = makeOrganization('company');
export const INSTITUTE = makeOrganization('institute');

export interface Membership {
  organization: OrganizationDetail;
  role: OrganizationMemberRole;
  membershipId?: string;
}

export interface SessionOptions {
  user: TestUser;
  memberships?: Membership[];
  /** Organizations in which the user is a student (enables the student portal). */
  studentOf?: OrganizationDetail[];
  /** Organizations in which the user is a candidate (enables the candidate portal). */
  candidateOf?: OrganizationDetail[];
  /** Organization to make active (stored like the app does). Defaults to the first membership. */
  activeOrganizationId?: string;
  token?: string;
}

/** Handlers for a signed-out visitor: /auth/me rejects. */
export function guestHandlers(): HttpHandler[] {
  return [http.get(`${API}/auth/me`, () => fail(401, 'Not authorized to access this route'))];
}

/** Signed-out visitor: /auth/me rejects, no token stored. */
export function guestSession() {
  localStorage.removeItem('authToken');
  server.use(...guestHandlers());
}

/**
 * Signed-in session: stores the token like a real login, and answers /auth/me,
 * the organization list, organization detail and access (dashboard), and the
 * student and candidate portal dashboards for the given memberships.
 * Returns the handlers' token so tests can assert which session a request used.
 */
export function signedInSession(opts: SessionOptions) {
  const { token, storage, handlers } = sessionHandlers(opts);
  for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value);
  server.use(...handlers);
  return { token };
}

/**
 * The browser storage and fake-backend handlers of a signed-in session, without applying them.
 * Shared by signedInSession (jsdom + MSW) and the QA Phase 4 browser suite (qa/ui), which writes
 * the storage into the page and answers the same handlers from Playwright's request interception.
 */
export function sessionHandlers(opts: SessionOptions): { token: string; storage: Record<string, string>; handlers: HttpHandler[] } {
  const token = opts.token ?? `qa-token-${opts.user.id}`;
  const memberships = opts.memberships ?? [];
  const storage: Record<string, string> = { authToken: token };
  const active = opts.activeOrganizationId ?? memberships[0]?.organization.id;
  if (active) storage.activeOrganizationId = active;
  const byId = new Map(memberships.map((m) => [m.organization.id, m]));

  const handlers: HttpHandler[] = [
    http.get(`${API}/auth/me`, ({ request }) =>
      bearerOf(request) === token ? ok(opts.user) : fail(401, 'Your session has expired. Please sign in again.', 'AUTH_SESSION_EXPIRED')
    ),
    http.post(`${API}/auth/logout`, () => ok({})),
    http.get(`${API}/organizations`, () =>
      ok({
        organizations: memberships.map((m) => m.organization),
        pagination: { page: 1, limit: 100, total: memberships.length, pages: 1 },
      })
    ),
    http.get(`${API}/organizations/:organizationId`, ({ params }) => {
      const m = byId.get(String(params.organizationId));
      return m ? ok({ organization: m.organization }) : fail(403, 'You do not have access to this organization');
    }),
    http.get(`${API}/organizations/:organizationId/dashboard`, ({ params }) => {
      const m = byId.get(String(params.organizationId));
      if (!m) return fail(403, 'You do not have access to this organization');
      const permissions = permissionsFor(m.role);
      return ok({
        organization: m.organization,
        access: { membershipId: m.membershipId ?? `mem-${m.role}`, role: m.role, permissions },
        interviews: { total: 0, inProgress: 0, completed: 0 },
        questionSets: { total: 0 },
        ...(m.organization.type === 'company' ? { jobs: { total: 0, open: 0, draft: 0, closed: 0 } } : {}),
        memberSummary: null,
        usageSummary: null,
        recentActivity: { recentInterviews: [], recentQuestionSets: [], ...(m.organization.type === 'company' ? { recentJobs: [] } : {}) },
      });
    }),
    http.get(`${API}/student-portal/dashboard`, () =>
      ok({
        dashboards: (opts.studentOf ?? []).map((o) => ({
          organization: { id: o.id, name: o.name },
          student: { id: `stu-${o.id}`, firstName: opts.user.name.split(' ')[0], lastName: opts.user.name.split(' ').slice(1).join(' ') },
          summary: { totalAssignments: 0, pending: 0, inProgress: 0, completed: 0, overdue: 0 },
          upcomingAssignments: [],
        })),
      })
    ),
    http.get(`${API}/candidate-portal/dashboard`, () =>
      ok({
        dashboards: (opts.candidateOf ?? []).map((o) => ({
          organization: { id: o.id, name: o.name },
          candidate: { id: `cand-${o.id}` },
          summary: { total: 0, invited: 0, inProgress: 0, completed: 0 },
          upcoming: [],
        })),
      })
    ),
  ];
  return { token, storage, handlers };
}

/** Session options for each signed-in catalog role (GUEST has none). */
export const SESSION_OPTIONS = {
  INDIVIDUAL_USER: { user: USERS.individual },
  SUPER_ADMIN: { user: USERS.superAdmin },
  COMPANY_OWNER: { user: USERS.companyOwner, memberships: [{ organization: COMPANY, role: 'owner' }] },
  COMPANY_ADMIN: { user: USERS.companyOwner, memberships: [{ organization: COMPANY, role: 'admin' }] },
  RECRUITER: { user: USERS.recruiter, memberships: [{ organization: COMPANY, role: 'recruiter' }] },
  ORG_MEMBER: { user: USERS.member, memberships: [{ organization: COMPANY, role: 'member' }] },
  CANDIDATE: { user: USERS.candidate, candidateOf: [COMPANY] },
  INSTITUTE_OWNER: { user: USERS.instituteOwner, memberships: [{ organization: INSTITUTE, role: 'owner' }] },
  INSTITUTE_ADMIN: { user: USERS.instituteOwner, memberships: [{ organization: INSTITUTE, role: 'admin' }] },
  TRAINER: { user: USERS.trainer, memberships: [{ organization: INSTITUTE, role: 'trainer' }] },
  STUDENT: { user: USERS.student, studentOf: [INSTITUTE] },
} satisfies Record<string, SessionOptions>;

/** Convenience sessions for each catalog role. */
export const SESSIONS = {
  GUEST: () => guestSession(),
  INDIVIDUAL_USER: () => signedInSession(SESSION_OPTIONS.INDIVIDUAL_USER),
  SUPER_ADMIN: () => signedInSession(SESSION_OPTIONS.SUPER_ADMIN),
  COMPANY_OWNER: () => signedInSession(SESSION_OPTIONS.COMPANY_OWNER),
  COMPANY_ADMIN: () => signedInSession(SESSION_OPTIONS.COMPANY_ADMIN),
  RECRUITER: () => signedInSession(SESSION_OPTIONS.RECRUITER),
  ORG_MEMBER: () => signedInSession(SESSION_OPTIONS.ORG_MEMBER),
  CANDIDATE: () => signedInSession(SESSION_OPTIONS.CANDIDATE),
  INSTITUTE_OWNER: () => signedInSession(SESSION_OPTIONS.INSTITUTE_OWNER),
  INSTITUTE_ADMIN: () => signedInSession(SESSION_OPTIONS.INSTITUTE_ADMIN),
  TRAINER: () => signedInSession(SESSION_OPTIONS.TRAINER),
  STUDENT: () => signedInSession(SESSION_OPTIONS.STUDENT),
} as const;
export type RoleCode = keyof typeof SESSIONS;
