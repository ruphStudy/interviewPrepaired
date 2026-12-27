/**
 * Organization, candidate-portal and public-token fake-API fixtures for the QA Phase 4 browser suite.
 *
 * Shapes follow the Vitest fixtures in frontend/src/__tests__/ws4 (helpers.ts dashboardFor, OrganizationMembers,
 * OrganizationPages, CandidatePortal, AcceptInvitation, EmployerInterviewInvite) and ws1 (PasswordRecovery,
 * VerifyEmailPage), typed with the app's own API types. Those test files import vitest, so the data is mirrored
 * here. Every value is fixed, so screenshots are deterministic.
 */
import { http, delay, type HttpHandler } from '../msw';
import { API, COMPANY, INSTITUTE, ok, fail, permissionsFor } from '../../../../frontend/src/test/fakeBackend';
import type {
  InvitationPreview,
  OrganizationDashboard,
  OrganizationDetail,
  OrganizationInvitation,
  OrganizationMember,
  OrganizationMemberRole,
  OrganizationSettingsDetail,
} from '../../../../frontend/src/api/organizationApi';
import type { CandidateAssessmentRow, CandidateDashboardBlock } from '../../../../frontend/src/api/candidatePortalApi';
import type {
  PublicConsentDisclosure,
  PublicEmployerInterviewInvitation,
  PublicInterviewSession,
} from '../../../../frontend/src/api/publicEmployerInterviewInvitationApi';

const T = '2026-12-01T10:00:00.000Z';

export const hang = (method: 'get' | 'post' | 'put', url: string): HttpHandler =>
  http[method](`${API}${url}`, async () => {
    await delay('infinite');
    return ok({});
  });

// ---------------------------------------------------------------------------
// Organization dashboard
// ---------------------------------------------------------------------------

export function dashboardFor(organization: OrganizationDetail, role: OrganizationMemberRole, overrides: Partial<OrganizationDashboard> = {}): OrganizationDashboard {
  const isCompany = organization.type === 'company';
  return {
    organization: {
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      type: organization.type,
      status: organization.status,
      description: organization.description,
    },
    access: { membershipId: `mem-${role}`, role, permissions: permissionsFor(role) },
    interviews: { total: 0, inProgress: 0, completed: 0 },
    questionSets: { total: 0 },
    ...(isCompany ? { jobs: { total: 0, draft: 0, open: 0, paused: 0, closed: 0, archived: 0 } } : {}),
    memberSummary: null,
    usageSummary: null,
    recentActivity: { recentInterviews: [], recentQuestionSets: [], ...(isCompany ? { recentJobs: [] } : {}) },
    ...overrides,
  };
}

/** A populated dashboard: counts, member summary, AI usage and recent activity (only what `role` may see). */
export function richDashboard(organization: OrganizationDetail, role: OrganizationMemberRole): OrganizationDashboard {
  const isCompany = organization.type === 'company';
  const perms = permissionsFor(role);
  return dashboardFor(organization, role, {
    interviews: { total: 48, inProgress: 6, completed: 42 },
    questionSets: { total: 12 },
    ...(isCompany ? { jobs: { total: 21, draft: 2, open: 7, paused: 1, closed: 5, archived: 6 } } : {}),
    memberSummary: perms.includes('members:view')
      ? {
          total: 9,
          active: 8,
          inactive: 1,
          byRole: isCompany ? { owner: 1, admin: 1, trainer: 0, recruiter: 5, member: 2 } : { owner: 1, admin: 1, trainer: 5, recruiter: 0, member: 2 },
          pendingInvitations: 2,
        }
      : null,
    usageSummary:
      role === 'owner' || role === 'admin'
        ? {
            interviews: { total: 48, tracked: 46, untracked: 2, trackingComplete: false },
            ai: { callCount: 312, inputTokens: 820000, cachedInputTokens: 0, outputTokens: 414567, totalTokens: 1234567, inputCostUsd: 2.05, cachedInputCostUsd: 0, outputCostUsd: 4.1456, totalCostUsd: 6.1956, pricingComplete: false },
          }
        : null,
    recentActivity: {
      recentInterviews: [
        { id: 'i1', topic: 'React fundamentals', status: 'evaluated', createdAt: T, updatedAt: T },
        { id: 'i2', topic: 'System design basics', status: 'in-progress', createdAt: T, updatedAt: T },
      ],
      recentQuestionSets: [{ id: 'q1', name: isCompany ? 'Backend screen' : 'Placement drill', source: 'uploaded', createdAt: T, updatedAt: T }],
      ...(isCompany ? { recentJobs: [{ id: 'job-9', title: 'Platform Engineer', status: 'open', department: 'Engineering', updatedAt: T }] } : {}),
    },
  } as Partial<OrganizationDashboard>);
}

/** Overrides the session's organization detail and dashboard for one organization. */
export const actAs = (organization: OrganizationDetail, dashboard: OrganizationDashboard): HttpHandler[] => [
  http.get(`${API}/organizations/${organization.id}`, () => ok({ organization })),
  http.get(`${API}/organizations/${organization.id}/dashboard`, () => ok(dashboard)),
];

export const PROFILED_COMPANY: OrganizationDetail = {
  ...COMPANY,
  description: 'We hire engineers for product and platform teams.',
  website: 'https://acme.qa.example.com',
  contactEmail: 'hr@acme.qa.example.com',
  contactPhone: '+91 90000 00000',
};
export const PROFILED_INSTITUTE: OrganizationDetail = {
  ...INSTITUTE,
  description: 'Placement training for engineering students.',
  website: 'https://sunrise.qa.example.com',
  contactEmail: 'office@sunrise.qa.example.com',
  contactPhone: '+91 80000 00000',
};

// ---------------------------------------------------------------------------
// Members and invitations
// ---------------------------------------------------------------------------

const member = (orgId: string, id: string, name: string, role: OrganizationMember['role'], status: OrganizationMember['status'] = 'active'): OrganizationMember => ({
  id,
  organizationId: orgId,
  user: { id: `u-${id}`, name, email: `${id}@qa.example.com` },
  role,
  status,
  joinedAt: '2026-11-01T10:00:00.000Z',
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-01T10:00:00.000Z',
});

export const membersOf = (orgId: string): OrganizationMember[] =>
  orgId === INSTITUTE.id
    ? [
        member(orgId, 'm-owner', 'Ines Owner', 'owner'),
        member(orgId, 'm-admin', 'Arjun Admin', 'admin'),
        member(orgId, 'm-trainer', 'Tara Trainer', 'trainer'),
        member(orgId, 'm-old', 'Olga Former', 'member', 'inactive'),
      ]
    : [
        member(orgId, 'm-owner', 'Cora Owner', 'owner'),
        member(orgId, 'm-admin', 'Arjun Admin', 'admin'),
        member(orgId, 'm-rec', 'Riya Recruiter', 'recruiter'),
        member(orgId, 'm-old', 'Olga Former', 'member', 'inactive'),
      ];

const invitation = (orgId: string, id: string, email: string, status: OrganizationInvitation['status'], role: OrganizationInvitation['role'] = 'recruiter'): OrganizationInvitation => ({
  id,
  organizationId: orgId,
  email,
  role,
  status,
  invitedByUserId: 'u-company-owner',
  expiresAt: '2026-12-31T10:00:00.000Z',
  createdAt: T,
  updatedAt: T,
});

export const invitationsOf = (orgId: string): OrganizationInvitation[] => [
  invitation(orgId, 'inv-1', 'new.hire@qa.example.com', 'pending'),
  invitation(orgId, 'inv-2', 'past.hire@qa.example.com', 'accepted', 'member'),
  invitation(orgId, 'inv-3', 'late.hire@qa.example.com', 'expired', 'admin'),
];

const pagination = (total: number) => ({ page: 1, limit: 20, total, pages: Math.max(1, Math.ceil(total / 20)) });

export const membersHandlers = (orgId: string, members = membersOf(orgId), invitations = invitationsOf(orgId)): HttpHandler[] => [
  http.get(`${API}/organizations/${orgId}/members`, () => ok({ members, pagination: pagination(members.length) })),
  http.get(`${API}/organizations/${orgId}/invitations`, () => ok({ invitations, pagination: pagination(invitations.length) })),
];

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export const SETTINGS: OrganizationSettingsDetail = { timezone: 'Asia/Kolkata', locale: 'en-IN', dateFormat: 'DD/MM/YYYY', timeFormat: '12h', defaultInterviewLanguage: 'en-IN' };
export const settingsHandlers = (orgId: string): HttpHandler[] => [http.get(`${API}/organizations/${orgId}/settings`, () => ok({ settings: SETTINGS }))];

// ---------------------------------------------------------------------------
// Candidate portal
// ---------------------------------------------------------------------------

const row = (id: string, org: { id: string; name: string }, title: string, status: CandidateAssessmentRow['status'], extra: Partial<CandidateAssessmentRow> = {}): CandidateAssessmentRow => ({
  invitationId: id,
  organization: org,
  job: { id: `job-${id}`, title },
  status,
  invitedAt: T,
  expiresAt: '2026-12-31T10:00:00.000Z',
  ...extra,
});
const ACME = { id: COMPANY.id, name: COMPANY.name };
const GLOBEX = { id: 'org-globex', name: 'Globex Talent' };

export const CANDIDATE_DASHBOARDS: CandidateDashboardBlock[] = [
  {
    organization: ACME,
    candidate: { id: 'c1' },
    summary: { total: 3, invited: 1, inProgress: 1, completed: 1 },
    upcoming: [row('i1', ACME, 'Backend Engineer', 'invited'), row('i2', ACME, 'API Designer', 'in_progress')],
  },
  { organization: GLOBEX, candidate: { id: 'c2' }, summary: { total: 1, invited: 0, inProgress: 0, completed: 1 }, upcoming: [] },
];

export const candidatePortalHandlers = (dashboards: CandidateDashboardBlock[] = CANDIDATE_DASHBOARDS, withHistory = true): HttpHandler[] => [
  http.get(`${API}/candidate-portal/dashboard`, () => ok({ dashboards })),
  http.get(`${API}/candidate-portal/history`, () =>
    ok({
      history: withHistory
        ? [row('h1', ACME, 'Data Engineer', 'completed', { completedAt: '2026-11-20T10:00:00.000Z' }), row('h2', GLOBEX, 'QA Analyst', 'expired')]
        : [],
      pagination: { page: 1, limit: 50, total: withHistory ? 2 : 0, pages: 1 },
    })
  ),
];

// ---------------------------------------------------------------------------
// Public token pages
// ---------------------------------------------------------------------------

export const INVITE_PREVIEW: InvitationPreview = {
  organization: { id: COMPANY.id, name: 'Acme Hiring', slug: 'acme-hiring' },
  role: 'recruiter',
  email: 'r***@qa.example.com',
  expiresAt: '2026-12-30T10:00:00.000Z',
};
export const acceptInviteHandlers = (): HttpHandler[] => [http.get(`${API}/organization-invitations/:token`, () => ok(INVITE_PREVIEW))];

const INVITE_BASE = `${API}/public/employer-interview-invitations/:token`;
export const INTERVIEW_INVITATION: PublicEmployerInterviewInvitation = {
  status: 'active',
  invitedName: 'Kabir Mehta',
  organization: { name: 'Acme Hiring' },
  job: { title: 'Senior Backend Engineer', jobCode: 'BE-101' },
  interview: { blueprintTitle: 'Backend Loop', estimatedDurationMinutes: 45, totalSections: 3, totalPlannedQuestions: 9 },
  expiresAt: '2027-01-15T10:00:00.000Z',
  message: 'Looking forward to it',
};
const ACCEPTED: PublicEmployerInterviewInvitation = { ...INTERVIEW_INVITATION, status: 'accepted', acceptedAt: '2026-12-10T10:00:00.000Z' };
export const CONSENT: PublicConsentDisclosure = {
  organizationName: 'Acme Hiring',
  jobTitle: 'Senior Backend Engineer',
  disclosure: 'Your answers will be reviewed by the Acme Hiring team and stored for 180 days.',
  privacyPolicyUrl: 'https://acme.example.com/privacy',
  consentVersion: 'v1',
  alreadyConsented: false,
};
const SESSION: PublicInterviewSession = {
  sessionId: 'sess-1',
  status: 'created',
  interviewPurpose: 'hiring_assessment',
  organizationName: 'Acme Hiring',
  jobTitle: 'Senior Backend Engineer',
  blueprintTitle: 'Backend Loop',
  estimatedDurationMinutes: 45,
  createdAt: '2026-12-10T10:00:00.000Z',
};

export interface InviteState {
  invitation?: PublicEmployerInterviewInvitation | 'accepted';
  consent?: PublicConsentDisclosure;
  session?: boolean;
  invitationResponse?: () => Response;
}

export const interviewInviteHandlers = (s: InviteState = {}): HttpHandler[] => {
  const invitation = s.invitation === 'accepted' ? ACCEPTED : s.invitation ?? INTERVIEW_INVITATION;
  return [
    http.get(INVITE_BASE, () => (s.invitationResponse ? s.invitationResponse() : ok({ invitation }))),
    http.get(`${INVITE_BASE}/consent`, () => ok(s.consent ?? CONSENT)),
    http.get(`${INVITE_BASE}/session`, () => ok({ session: s.session ? SESSION : null })),
    http.get(`${INVITE_BASE}/session/questions`, () => ok({ session: null })),
    http.get(`${INVITE_BASE}/session/assessment`, () => ok({ session: null })),
    http.get(`${INVITE_BASE}/session/scenarios`, () => ok({ scenarios: [] })),
    http.get(`${INVITE_BASE}/session/coding`, () => ok({ configured: false })),
    http.get(`${INVITE_BASE}/session/proctoring-disclosure`, () => ok({ enabled: false })),
  ];
};

export { fail };
