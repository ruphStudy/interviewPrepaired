/**
 * QA Phase 4 workstream C: deterministic employer fixtures (company organization org-company).
 *
 * Data shapes come from the QA-3 Vitest suites (frontend/src/__tests__/ws4 and ws5); the plain data
 * factories of ws4/fixtures.ts are imported directly (they do not pull in vitest). Every builder returns
 * MSW handlers for app.api.use(), so a screen states exactly which API answers it gets.
 */
import { http, delay, type HttpHandler } from '../msw';
import { API, COMPANY, USERS, makeOrganization, ok, fail } from '../../../../frontend/src/test/fakeBackend';
import { makeCandidate, makeJob } from '../../../../frontend/src/__tests__/ws4/fixtures';
import { dashboardFor } from '../../../../frontend/src/__tests__/ws4/helpers';
import type {
  CandidateResume,
  CompanyProfile,
  EmployerCandidate,
  EmployerCodingQuestion,
  EmployerCodingQuestionSummary,
  EmployerCodingTestCase,
  EmployerCollaborationMentionItem,
  EmployerCollaborationNotificationItem,
  EmployerIntegrationConnection,
  EmployerIntegrationDelivery,
  EmployerJob,
  EmployerJobApplication,
  EmployerJobStatusHistoryRow,
  EmployerOutcomeQualityAnalytics,
  EmployerRecruiter,
  EmployerTalentIntelligenceDashboard,
  EmployerTalentSearchResults,
  EmployerTalentSkillMap,
  HiringTeamMember,
  JobDescriptionSource,
  OrganizationKnowledgeBase,
  OrganizationKnowledgeDocument,
  RecruiterInvitation,
} from '../../../../frontend/src/api/employerApi';
import type { OrgBillingPlan, OrgPaymentOrder, OrgSubscriptionStatusResponse } from '../../../../frontend/src/api/organizationBillingApi';
import type { OrganizationMemberRole } from '../../../../frontend/src/api/organizationApi';
import type { App } from '../test';

export { API, ok, fail, delay, http, makeJob, makeCandidate };

export const ORG = COMPANY.id;
export const NOW = '2026-12-01T10:00:00.000Z';
export const EMP = `/organizations/${ORG}/employer`;
export const pagination = (total: number, page = 1, limit = 20) => ({ page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) });

/** A handler that never answers: keeps a screen in its loading state (open it with settle: false). */
export const pending = (path: string): HttpHandler =>
  http.get(`${API}${path}`, async () => {
    await delay('infinite');
    return ok({});
  });

// ---------------------------------------------------------------------------
// Sessions: archived company, alternative roles
// ---------------------------------------------------------------------------

export const ARCHIVED_COMPANY = makeOrganization('company', { status: 'archived' });

/** Overrides the session's organization list, detail and dashboard with an archived company (role kept). */
export const archivedCompany = (role: OrganizationMemberRole = 'owner'): HttpHandler[] => [
  http.get(`${API}/organizations`, () => ok({ organizations: [ARCHIVED_COMPANY], pagination: pagination(1, 1, 100) })),
  http.get(`${API}/organizations/${ORG}`, () => ok({ organization: ARCHIVED_COMPANY })),
  http.get(`${API}/organizations/${ORG}/dashboard`, () => ok(dashboardFor(ARCHIVED_COMPANY, role))),
];

/** Sidebar unread-notification badge (fetched with limit=1 by the layout on every employer page). */
export const sidebarBadge = (unreadCount = 0): HttpHandler =>
  http.get(`${API}/organizations/:organizationId/collaboration/notifications`, () =>
    ok({ notifications: [], unreadCount, pagination: { page: 1, limit: 1, total: unreadCount, pages: 1 } })
  );

/** Defaults every employer screen needs regardless of its own content. */
export const employerBase = (app: App) => {
  app.api.use(sidebarBadge());
};

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

export const JOBS: EmployerJob[] = [
  makeJob(),
  makeJob({ id: 'job-2', title: 'Data Analyst', jobCode: 'DA-204', department: 'Analytics', location: 'Remote', workplaceType: 'remote', employmentType: 'contract', openings: 1, status: 'draft' }),
  makeJob({ id: 'job-3', title: 'Engineering Manager, Platform Reliability and Developer Experience', jobCode: 'EM-310', department: 'Engineering', location: 'Bengaluru', workplaceType: 'onsite', employmentType: 'full_time', openings: 1, status: 'paused' }),
  makeJob({ id: 'job-4', title: 'QA Automation Engineer', jobCode: 'QA-115', department: 'Quality', location: 'Pune', status: 'closed' }),
];

export const jobsList = (jobs: EmployerJob[] = JOBS): HttpHandler =>
  http.get(`${API}/organizations/:organizationId/jobs`, () => ok({ jobs, pagination: pagination(jobs.length) }));

export const application = (id: string, first: string, last: string, status: EmployerJobApplication['status'] = 'applied'): EmployerJobApplication => ({
  id,
  organizationId: ORG,
  jobId: 'job-1',
  candidateId: `cand-${id}`,
  job: { id: 'job-1', title: 'Senior Backend Engineer', jobCode: 'BE-101', status: 'open' },
  candidate: { id: `cand-${id}`, firstName: first, lastName: last, email: `${first.toLowerCase()}@qa.example.com`, status: 'active' },
  status,
  source: 'manual',
  appliedAt: NOW,
  createdByMembershipId: 'mem-owner',
  createdAt: NOW,
  updatedAt: NOW,
});

export const APPLICATIONS: EmployerJobApplication[] = [
  application('app-1', 'Kabir', 'Mehta', 'screening'),
  application('app-2', 'Neha', 'Iyer', 'applied'),
  application('app-3', 'Arjun', 'Das', 'interview'),
];

export const HIRING_TEAM: HiringTeamMember[] = [
  {
    id: 'ht-1',
    membershipId: 'mem-rec',
    role: 'recruiter',
    member: { name: 'Riya Recruiter', email: 'recruiter@acme.qa.example.com', organizationRole: 'recruiter', status: 'active' },
    addedByMembershipId: 'mem-owner',
    createdAt: NOW,
    updatedAt: NOW,
  },
];

export const STATUS_HISTORY: EmployerJobStatusHistoryRow[] = [
  { id: 'h-1', fromStatus: 'draft', toStatus: 'open', changedByMembershipId: 'mem-owner', changedByName: 'Cora Owner', changedAt: NOW } as EmployerJobStatusHistoryRow, // QA-5: QA-BL-239 API shape
];

export const jdSource = (version = 1): JobDescriptionSource =>
  ({
    id: `jd-${version}`,
    jobId: 'job-1',
    version,
    isCurrent: true,
    sourceType: 'manual',
    rawText:
      'We are hiring a Senior Backend Engineer to design and operate the hiring APIs. You will own services end to end, review code, and mentor engineers. Required: Node.js, MongoDB, API design. Preferred: AWS.',
    createdByMembershipId: 'mem-owner',
    createdAt: NOW,
    updatedAt: NOW,
  }) as unknown as JobDescriptionSource;

const readiness = (jdExists: boolean) => ({
  snapshot: null,
  readiness: { jdExists, analysisCompleted: false, skillsCompleted: false, competenciesCompleted: false, finalized: false },
});

/** Everything the job detail page loads, for job-1. */
export const jobDetail = (opts: { job?: EmployerJob; applications?: EmployerJobApplication[]; jd?: JobDescriptionSource | null } = {}): HttpHandler[] => {
  const job = opts.job ?? makeJob();
  const apps = opts.applications ?? APPLICATIONS;
  const jd = opts.jd === undefined ? jdSource() : opts.jd;
  const J = `${API}/organizations/:organizationId/jobs/:jobId`;
  return [
    http.get(J, () => ok({ job })),
    http.get(`${J}/status-history`, () => ok({ history: STATUS_HISTORY, pagination: pagination(STATUS_HISTORY.length) })),
    http.get(`${J}/hiring-team`, () => ok({ hiringTeam: HIRING_TEAM })),
    http.get(`${J}/hiring-team/available-members`, () =>
      ok({ members: [{ id: 'mem-admin', name: 'Ada Admin', email: 'ada@acme.qa.example.com', organizationRole: 'admin' }] })
    ),
    http.get(`${J}/jd`, () => ok({ current: jd, history: jd ? [jd] : [] })),
    http.get(`${J}/jd/intelligence`, () => ok(readiness(!!jd))),
    http.get(`${J}/jd/analysis`, () => ok({ analysis: null })),
    http.get(`${J}/jd/skills`, () => ok({ skills: null })),
    http.get(`${J}/jd/competencies`, () => ok({ competencies: null })),
    http.get(`${API}/organizations/:organizationId/applications`, () => ok({ applications: apps, pagination: pagination(apps.length) })),
    http.get(`${API}/organizations/:organizationId/candidates`, () => ok({ candidates: CANDIDATES, pagination: pagination(CANDIDATES.length) })),
    ...jobAnalytics(job, apps),
  ];
};

const zero = (keys: string[]) => Object.fromEntries(keys.map((k) => [k, 0]));
const ref = (a: EmployerJobApplication) => ({ id: a.candidateId, firstName: a.candidate?.firstName ?? '', lastName: a.candidate?.lastName ?? '', email: a.candidate?.email ?? '' });

/** Ranking, comparison, pipeline board, funnel and collaboration analytics, shortlist and workflow rules for a job. */
export const jobAnalytics = (job: EmployerJob, apps: EmployerJobApplication[]): HttpHandler[] => {
  const J = `${API}/organizations/:organizationId/jobs/:jobId`;
  const jobRef = { id: job.id, title: job.title, jobCode: job.jobCode, status: job.status };
  const ranked = apps.slice(0, 2).map((a, i) => ({
    rank: i + 1,
    applicationId: a.id,
    candidate: ref(a),
    applicationStatus: a.status,
    explainableScore: 82 - i * 9,
    aiScreeningScore: 78 - i * 6,
    recommendation: i === 0 ? 'strong_match' : 'potential_match',
    gapSummary: { criticalGapCount: i, highGapCount: 1 },
    scoredAt: NOW,
  }));
  const unranked = apps.slice(2).map((a) => ({ applicationId: a.id, candidate: ref(a), applicationStatus: a.status, reason: 'screening_required' }));
  const statuses = ['applied', 'screening', 'interview', 'offer', 'hired'];
  const columns = statuses.map((status) => {
    const list = apps.filter((a) => a.status === status);
    return {
      status,
      count: list.length,
      applications: list.map((a) => ({ applicationId: a.id, candidate: ref(a), status: a.status, appliedAt: a.appliedAt, assessment: { finalized: false } })),
    };
  });
  return [
    http.get(`${J}/ranking`, () =>
      ok({
        job: jobRef,
        ranked,
        unranked,
        summary: { totalApplications: apps.length, rankedCount: ranked.length, unrankedCount: unranked.length, ...(ranked.length ? { averageScore: 77.5, highestScore: 82, lowestScore: 73 } : {}) },
      })
    ),
    http.get(`${J}/candidate-comparison`, () =>
      ok({
        job: jobRef,
        comparison: [],
        notReady: apps.map((a) => ({ applicationId: a.id, candidate: ref(a), applicationStatus: a.status, reason: 'assessment_not_finalized' })),
        summary: { totalApplications: apps.length, finalizedCount: 0, notReadyCount: apps.length },
      })
    ),
    http.get(`${J}/pipeline`, () =>
      ok({ job: jobRef, columns, summary: { totalActiveApplications: apps.length, finalizedAssessmentCount: 0, offerCount: 0, hiredCount: 0, rejectedCount: 0 } })
    ),
    http.get(`${J}/pipeline-analytics`, () =>
      ok({
        job: jobRef,
        currentPipeline: { totalActiveApplications: apps.length, stages: columns.map((c) => ({ status: c.status, count: c.count })) },
        observedFunnel: statuses.map((stage, i) => ({ stage, observedReachedCount: Math.max(0, apps.length - i), conversionFromPreviousPercent: i === 0 ? null : apps.length ? 67 : null })),
        outcomes: { offerCount: 0, hiredCount: 0, rejectedCount: 0, withdrawnCount: 0, openPipelineCount: apps.length },
        transitionTiming: [{ transition: 'applied_to_screening', observedSampleCount: apps.length ? 2 : 0, ...(apps.length ? { averageHours: 30, medianHours: 26 } : {}) }],
        dataCoverage: { trackedApplications: apps.length, totalApplications: apps.length, trackingCoveragePercent: apps.length ? 100 : 0, historicalTrackingComplete: true },
      })
    ),
    http.get(`${J}/collaboration-analytics`, () =>
      ok({
        job: jobRef,
        coverage: { totalApplications: apps.length, applicationsWithCollaborators: 1, applicationsWithInternalNotes: 1, applicationsWithCommunications: 0, applicationsWithDecisions: 0 },
        collaboration: { totalInternalNotes: 2, totalMentions: 1, totalCollaboratorAssignments: 1, uniqueCollaborators: 1, collaborationRoleCounts: { ...zero(['owner', 'interviewer', 'reviewer', 'observer']), reviewer: 1 } },
        notifications: { totalNotifications: 2, unreadNotifications: 1, notificationTypeCounts: { note_mention: 1, collaborator_assigned: 1 } },
        communication: {
          totalCommunications: 0,
          outboundCount: 0,
          inboundCount: 0,
          channelCounts: zero(['email', 'phone', 'sms', 'whatsapp', 'video_call', 'in_person', 'other']),
          typeCounts: zero(['outreach', 'interview_scheduling', 'interview_update', 'follow_up', 'offer_discussion', 'rejection_notice', 'candidate_question', 'general', 'other']),
          observedResponseSamples: 0,
        },
        decisionActivity: { totalDecisionLogs: 0, decisionTypeCounts: zero(['continue_process', 'hold', 'advance_to_offer', 'hired', 'rejected', 'withdrawn', 'other']) },
        activityTrend: [],
      })
    ),
    http.get(`${J}/shortlist`, () =>
      ok({ shortlisted: ranked.slice(0, 1).map((r) => ({ applicationId: r.applicationId, candidate: r.candidate, explainableScore: r.explainableScore, shortlistedAt: NOW, applicationStatus: r.applicationStatus })) })
    ),
    http.get(`${J}/workflow-rules`, () => ok({ rules: [] })),
  ];
};

// ---------------------------------------------------------------------------
// Candidates
// ---------------------------------------------------------------------------

export const CANDIDATES: EmployerCandidate[] = [
  makeCandidate(),
  makeCandidate({ id: 'cand-2', firstName: 'Neha', lastName: 'Iyer', email: 'neha.iyer@qa.example.com', headline: 'Data analyst', currentCompany: 'Initech', currentTitle: 'Analyst', location: 'Mumbai', totalExperienceYears: 3, source: 'job_board' as EmployerCandidate['source'], status: 'active' }),
  makeCandidate({ id: 'cand-3', firstName: 'Arjun', lastName: 'Venkataraghavan', email: 'arjun.venkataraghavan.long.address@qa.example.com', headline: 'Staff platform engineer', currentCompany: 'Umbrella Systems', currentTitle: 'Staff Engineer', location: 'Hyderabad', totalExperienceYears: 11, status: 'inactive' }),
  makeCandidate({ id: 'cand-4', firstName: 'Meera', lastName: 'Shah', email: 'meera@qa.example.com', headline: undefined, currentCompany: undefined, currentTitle: undefined, location: undefined, totalExperienceYears: undefined, status: 'archived' }),
];

export const candidatesList = (candidates: EmployerCandidate[] = CANDIDATES): HttpHandler =>
  http.get(`${API}/organizations/:organizationId/candidates`, () => ok({ candidates, pagination: pagination(candidates.length) }));

export const RESUME: CandidateResume = {
  id: 'res-1',
  candidateId: 'cand-1',
  version: 1,
  isCurrent: true,
  originalFileName: 'kabir-cv-v1.pdf',
  mimeType: 'application/pdf',
  fileSize: 245760,
  fileExtension: '.pdf',
  sourceType: 'upload' as CandidateResume['sourceType'],
  uploadedByMembershipId: 'mem-owner',
  createdAt: NOW,
};

export const candidateDetail = (candidate: EmployerCandidate = makeCandidate()): HttpHandler[] => {
  const C = `${API}/organizations/:organizationId/candidates/:candidateId`;
  return [
    http.get(C, () => ok({ candidate })),
    http.get(`${C}/resumes`, () => ok({ current: RESUME, history: [RESUME] })),
    http.get(`${C}/resumes/analysis`, () => ok({ analysis: null })),
    http.get(`${C}/source-attributions`, () => ok({ attributions: [] })),
    http.get(`${C}/skill-memory`, () => ok({ built: false, summary: { skillCount: 0, multiApplicationSkillCount: 0, totalObservations: 0 }, skills: [] })),
    http.get(`${C}/skill-evolution`, () =>
      ok({ built: false, summary: { skillCount: 0, strongerEvidenceCount: 0, stableEvidenceCount: 0, weakerEvidenceCount: 0, staleEvidenceCount: 0 }, skills: [] })
    ),
    http.get(`${C}/talent-profile`, () => ok({ built: false })),
    http.get(`${C}/cross-assessment-intelligence`, () => ok({ built: false })),
    http.get(`${API}/organizations/:organizationId/applications`, () =>
      ok({ applications: [application('app-1', 'Kabir', 'Mehta', 'screening')], pagination: pagination(1) })
    ),
  ];
};

// ---------------------------------------------------------------------------
// Company profile, recruiters, billing
// ---------------------------------------------------------------------------

export const PROFILE: CompanyProfile = {
  officialName: 'Acme Hiring Pvt Ltd',
  industry: 'Software',
  companySize: '11-50',
  establishedYear: 2015,
  careersUrl: 'https://acme.qa.example.com/careers',
  hiringEmail: 'jobs@acme.qa.example.com',
};

export const companyProfile = (profile: CompanyProfile | null = PROFILE, status = 'active'): HttpHandler =>
  http.get(`${API}/organizations/:organizationId/company-profile`, () =>
    ok({ organization: { id: ORG, name: 'Acme Hiring', slug: 'acme-hiring', status }, profile })
  );

export const RECRUITERS: EmployerRecruiter[] = [
  { membershipId: 'm1', organizationId: ORG, user: { id: 'u1', name: USERS.recruiter.name, email: USERS.recruiter.email }, status: 'active', joinedAt: '2026-11-01T10:00:00.000Z' },
  { membershipId: 'm2', organizationId: ORG, user: { id: 'u2', name: 'Vikram Talent-Acquisition', email: 'vikram.talent.acquisition@acme.qa.example.com' }, status: 'active', joinedAt: '2026-11-12T10:00:00.000Z' },
  { membershipId: 'm3', organizationId: ORG, status: 'inactive', joinedAt: '' },
];

const inv = (id: string, email: string, status: RecruiterInvitation['status']): RecruiterInvitation => ({
  id,
  organizationId: ORG,
  email,
  status,
  expiresAt: '2026-12-30T10:00:00.000Z',
  createdAt: NOW,
});
export const INVITATIONS = [inv('i1', 'pending@qa.example.com', 'pending'), inv('i2', 'expired@qa.example.com', 'expired'), inv('i3', 'accepted@qa.example.com', 'accepted')];

export const recruiters = (list: EmployerRecruiter[] = RECRUITERS, invitations: RecruiterInvitation[] = INVITATIONS): HttpHandler[] => [
  http.get(`${API}/organizations/:organizationId/recruiters`, () => ok({ recruiters: list, pagination: pagination(list.length) })),
  http.get(`${API}/organizations/:organizationId/recruiters/invitations`, () => ok({ invitations, pagination: pagination(invitations.length, 1, 50) })),
];

const plan = (code: string, name: string, pricePaise: number | null, sortOrder: number): OrgBillingPlan => ({
  code,
  organizationType: 'company',
  name,
  description: `${name} plan for growing hiring teams`,
  billingModel: 'monthly_subscription',
  priceInrPaise: pricePaise,
  features: ['candidate_pipeline', 'ai_screening'],
  active: true,
  customPrice: pricePaise === null,
  sortOrder,
});
export const PLANS: OrgBillingPlan[] = [plan('company_starter', 'Starter', 299900, 1), plan('company_growth', 'Growth', 999900, 2), plan('company_enterprise', 'Enterprise', null, 3)];

export const GROWTH_SUB: OrgSubscriptionStatusResponse = {
  subscription: {
    planCode: 'company_growth',
    status: 'active',
    currentPeriodStart: '2026-12-01T00:00:00.000Z',
    currentPeriodEnd: '2026-12-31T00:00:00.000Z',
    cancelAtPeriodEnd: false,
    autoRenew: false,
    source: 'checkout',
  },
  entitlements: { billingType: 'company_subscription', planCode: 'company_growth', features: [], limits: {}, legacyGrandfathered: false },
  contract: null,
} as OrgSubscriptionStatusResponse;

export const NO_SUB: OrgSubscriptionStatusResponse = {
  subscription: null,
  entitlements: { billingType: 'none', features: [], limits: {}, legacyGrandfathered: false },
  contract: null,
} as OrgSubscriptionStatusResponse;

const order = (id: string, status: OrgPaymentOrder['status'], createdAt: string): OrgPaymentOrder =>
  ({
    id,
    organizationId: ORG,
    purchaseType: 'organization_subscription',
    planCode: 'company_growth',
    amountPaise: 999900,
    currency: 'INR',
    status,
    receiptReference: `rcpt-${id}`,
    createdAt,
  }) as OrgPaymentOrder;
export const ORDERS = [order('po-2', 'paid', '2026-12-01T10:00:00.000Z'), order('po-1', 'failed', '2026-11-28T10:00:00.000Z')];

export const billing = (opts: { status?: OrgSubscriptionStatusResponse; orders?: OrgPaymentOrder[]; failing?: boolean } = {}): HttpHandler[] => {
  const B = `${API}/organizations/:organizationId/billing`;
  if (opts.failing) {
    return [
      http.get(`${B}/plans`, () => fail(500, 'Plans unavailable')),
      http.get(`${B}/subscription`, () => fail(500, 'Status unavailable')),
      http.get(`${B}/orders`, () => fail(500, 'History unavailable')),
    ];
  }
  const orders = opts.orders ?? ORDERS;
  return [
    http.get(`${B}/plans`, () => ok({ plans: PLANS })),
    http.get(`${B}/subscription`, () => ok(opts.status ?? GROWTH_SUB)),
    http.get(`${B}/orders`, () => ok({ orders, page: 1, limit: 10, total: orders.length })),
  ];
};

// ---------------------------------------------------------------------------
// Talent intelligence and skills
// ---------------------------------------------------------------------------

export const TI_DASHBOARD: EmployerTalentIntelligenceDashboard = {
  overview: { totalCandidates: 41, activeApplications: 17, completedAssessments: 23, talentProfilesBuilt: 12, multiSourceCandidates: 9 },
  evidenceCoverage: { standardInterviewCandidates: 19, scenarioCandidates: 7, codingCandidates: 11, knowledgeGroundedCandidates: 3 },
  competencyLandscape: [
    { competencyName: 'System Design', candidateEvidenceCount: 14, strongOrSufficientCount: 8, gapCount: 6 },
    { competencyName: 'API Design', candidateEvidenceCount: 11, strongOrSufficientCount: 9, gapCount: 2 },
    { competencyName: 'Observability', candidateEvidenceCount: 7, strongOrSufficientCount: 3, gapCount: 4 },
  ],
  skillsLandscape: [
    { skillName: 'TypeScript', candidateCount: 13, evidenceCount: 37 },
    { skillName: 'Node.js', candidateCount: 11, evidenceCount: 29 },
    { skillName: 'PostgreSQL', candidateCount: 6, evidenceCount: 14 },
  ],
  crossAssessment: { repeatedStrengthCount: 5, repeatedGapCount: 2, mixedEvidenceCount: 4 },
  outcomes: { hired: 3, rejected: 6, withdrawn: 1, noDecision: 7 },
  dataQuality: { talentProfileCoveragePercent: 29, crossAssessmentCoveragePercent: 22, hiringOutcomeCoveragePercent: 41 },
  recentActivity: [{ type: 'hiring_outcome', label: 'Hiring outcome recorded', occurredAt: NOW }],
} as EmployerTalentIntelligenceDashboard;

export const TI_ANALYTICS: EmployerOutcomeQualityAnalytics = {
  built: true,
  generatedAt: NOW,
  hiringOutcomes: { totalRecorded: 17, hired: 3, rejected: 6, withdrawn: 1, noDecision: 7 },
  employmentOutcomes: { joined: 3, didNotJoin: 0, employed: 2, left: 1, unknown: 0 },
  retention: { retained: 2, exited: 1, unknown: 0 },
  performance: { belowExpectations: 0, meetsExpectations: 2, exceedsExpectations: 1, notRecorded: 0 },
  assessmentCoverage: {
    applicationsWithInterviewReport: 15,
    applicationsWithScenarioReport: 5,
    applicationsWithCodingReport: 8,
    applicationsWithKnowledgeEvaluation: 2,
    applicationsWithAnyAssessmentEvidence: 16,
  },
  outcomeEvidenceMatrix: [
    { hiringOutcome: 'hired', applicationCount: 3, withStandardInterview: 3, withScenario: 1, withCoding: 2, withKnowledgeGrounding: 0 },
    { hiringOutcome: 'no_decision', applicationCount: 7, withStandardInterview: 6, withScenario: 2, withCoding: 3, withKnowledgeGrounding: 1 },
  ],
  evidenceQuality: {
    totalCandidates: 41,
    candidatesWithUnifiedProfile: 12,
    candidatesWithCrossAssessmentIntelligence: 9,
    multiSourceCandidates: 9,
    singleSourceCandidates: 3,
    noAssessmentEvidenceCandidates: 29,
  },
  reviewWindows: { thirtyDay: 1, ninetyDay: 1, sixMonth: 0, twelveMonth: 0, notAvailable: 1 },
  dataQuality: { outcomeCoveragePercent: 63, employmentOutcomeCoveragePercent: 18, assessmentEvidenceCoveragePercent: 94 },
} as EmployerOutcomeQualityAnalytics;

export const talentIntelligence = (opts: { dashboard?: EmployerTalentIntelligenceDashboard | number; analytics?: EmployerOutcomeQualityAnalytics | { built: false } | number } = {}): HttpHandler[] => {
  const d = opts.dashboard ?? TI_DASHBOARD;
  const a = opts.analytics ?? TI_ANALYTICS;
  return [
    http.get(`${API}/organizations/:organizationId/talent-intelligence/dashboard`, () => (typeof d === 'number' ? fail(d, 'Dashboard unavailable') : ok(d))),
    http.get(`${API}/organizations/:organizationId/outcome-quality-analytics`, () => (typeof a === 'number' ? fail(a, 'Analytics unavailable') : ok(a))),
  ];
};

export const SKILL_MAP: EmployerTalentSkillMap = {
  summary: { candidateCountWithSkillMemory: 12, uniqueSkillCount: 3, totalSkillObservations: 72 },
  skills: [
    { skillNodeId: 'sk-ts', canonicalName: 'TypeScript', candidateCount: 9, observationCount: 40, recentEvidenceCandidateCount: 7, staleEvidenceCandidateCount: 1 },
    { skillNodeId: 'sk-go', canonicalName: 'Go', candidateCount: 3, observationCount: 18, recentEvidenceCandidateCount: 2, staleEvidenceCandidateCount: 0 },
    { skillNodeId: 'sk-pg', canonicalName: 'PostgreSQL', candidateCount: 5, observationCount: 14, recentEvidenceCandidateCount: 3, staleEvidenceCandidateCount: 2 },
  ],
} as EmployerTalentSkillMap;

export const SKILL_RESULTS: EmployerTalentSearchResults = {
  candidates: ['Asha', 'Rohan'].map((n, i) => ({
    candidate: { id: `cand-s-${i}`, firstName: n, lastName: 'Rao' },
    matchingSkills: [
      {
        skillNodeId: 'sk-ts',
        canonicalName: 'TypeScript',
        latestClassification: 'strong_evidence',
        latestEvidenceStrengthScore: 82 - i * 10,
        lastObservedAt: NOW,
        observationCount: 3,
        applicationCount: 1,
        trend: 'stronger_evidence',
        recencyBucket: 'recent',
      },
    ],
    matchSummary: { matchedSkillCount: 1, strongestEvidenceScore: 82 - i * 10 },
    displayPosition: i + 1,
  })),
  pagination: { page: 1, limit: 20, total: 2, totalPages: 1 },
  skillMatchMode: 'all',
} as EmployerTalentSearchResults;

export const talentSkills = (map: EmployerTalentSkillMap | number = SKILL_MAP): HttpHandler[] => [
  http.get(`${API}/organizations/:organizationId/talent/skill-map`, () => (typeof map === 'number' ? fail(map, 'Skill map unavailable') : ok(map))),
  http.get(`${API}/organizations/:organizationId/talent/skill-search`, () => ok(SKILL_RESULTS)),
];

// ---------------------------------------------------------------------------
// Collaboration: mentions and notifications
// ---------------------------------------------------------------------------

export const mention = (i: number, overrides: Partial<EmployerCollaborationMentionItem> = {}): EmployerCollaborationMentionItem => ({
  noteId: `note-${i}`,
  body: `Please review the system design answer #${i} before the debrief.`,
  applicationId: `app-${i}`,
  jobId: 'job-1',
  jobTitle: 'Senior Backend Engineer',
  candidate: { firstName: 'Kabir', lastName: 'Mehta' },
  author: { membershipId: 'mem-owner', displayName: 'Cora Owner' },
  createdAt: NOW,
  ...overrides,
});

export const mentions = (list: EmployerCollaborationMentionItem[] | number): HttpHandler =>
  http.get(`${API}/organizations/:organizationId/collaboration/mentions`, () =>
    typeof list === 'number' ? fail(list, 'Mentions service unavailable') : ok({ mentions: list, pagination: pagination(list.length) })
  );

export const notification = (overrides: Partial<EmployerCollaborationNotificationItem> = {}): EmployerCollaborationNotificationItem => ({
  id: 'n-1',
  type: 'note_mention',
  read: false,
  createdAt: NOW,
  actor: { membershipId: 'mem-owner', displayName: 'Cora Owner' },
  applicationId: 'app-1',
  jobId: 'job-1',
  candidate: { id: 'cand-1', firstName: 'Kabir', lastName: 'Mehta' },
  context: { noteId: 'note-1' },
  ...overrides,
});

/** Notification inbox (page list) plus the sidebar badge (limit=1). */
export const notifications = (items: EmployerCollaborationNotificationItem[], opts: { status?: number } = {}): HttpHandler => {
  const unreadCount = items.filter((n) => !n.read).length;
  return http.get(`${API}/organizations/:organizationId/collaboration/notifications`, ({ request }) => {
    const url = new URL(request.url);
    if (url.searchParams.get('limit') === '1') return ok({ notifications: [], unreadCount, pagination: { page: 1, limit: 1, total: unreadCount, pages: 1 } });
    if (opts.status) return fail(opts.status, 'Notifications are temporarily unavailable');
    const list = url.searchParams.get('unreadOnly') === 'true' ? items.filter((n) => !n.read) : items;
    return ok({ notifications: list, unreadCount, pagination: { page: 1, limit: 50, total: list.length, pages: 1 } });
  });
};

// ---------------------------------------------------------------------------
// Knowledge base, coding questions, integrations
// ---------------------------------------------------------------------------

export const kb = (overrides: Partial<OrganizationKnowledgeBase> = {}): OrganizationKnowledgeBase => ({
  id: 'kb-1',
  name: 'Engineering Standards',
  description: 'How we build, review and operate services',
  status: 'active',
  knowledgeVersion: 'v1',
  documentCount: 2,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});
export const KBS = [kb(), kb({ id: 'kb-2', name: 'Interview Playbook', description: undefined, documentCount: 1, status: 'archived' })];

export const kbDoc = (overrides: Partial<OrganizationKnowledgeDocument> = {}): OrganizationKnowledgeDocument => ({
  id: 'doc-1',
  title: 'API Guidelines',
  sourceType: 'file',
  originalFileName: 'api-guidelines.pdf',
  mimeType: 'application/pdf',
  fileSizeBytes: 2048,
  status: 'ready',
  wordCount: 1200,
  createdAt: NOW,
  updatedAt: NOW,
  indexStatus: 'not_indexed',
  ...overrides,
});
export const KB_DOCS = [kbDoc(), kbDoc({ id: 'doc-2', title: 'On-call handbook', sourceType: 'text' as OrganizationKnowledgeDocument['sourceType'], originalFileName: undefined, mimeType: undefined, fileSizeBytes: undefined, wordCount: 640, indexStatus: 'indexed' as OrganizationKnowledgeDocument['indexStatus'] })];

export const knowledgeBases = (list: OrganizationKnowledgeBase[] | number = KBS): HttpHandler =>
  http.get(`${API}/organizations/:organizationId/knowledge-bases`, () => (typeof list === 'number' ? fail(list, 'Knowledge service down') : ok({ knowledgeBases: list })));

export const knowledgeBaseDetail = (base: OrganizationKnowledgeBase | null = kb(), docs: OrganizationKnowledgeDocument[] = KB_DOCS): HttpHandler[] => [
  http.get(`${API}/organizations/:organizationId/knowledge-bases/:kbId`, () => (base ? ok(base) : fail(404, 'Knowledge base not found'))),
  http.get(`${API}/organizations/:organizationId/knowledge-bases/:kbId/documents`, () => ok({ documents: docs })),
];

export const codingSummary = (overrides: Partial<EmployerCodingQuestionSummary> = {}): EmployerCodingQuestionSummary => ({
  id: 'cq-1',
  title: 'Two Sum',
  difficulty: 'easy',
  supportedLanguages: ['javascript', 'python'],
  status: 'ready',
  jobId: 'job-1',
  testCaseCount: 4,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});
export const CODING_LIST = [
  codingSummary(),
  codingSummary({ id: 'cq-2', title: 'LRU Cache with time-based expiry', difficulty: 'hard', supportedLanguages: ['typescript'], status: 'draft', testCaseCount: 0, jobId: undefined }),
];

export const codingQuestions = (list: EmployerCodingQuestionSummary[] | number = CODING_LIST): HttpHandler[] => [
  http.get(`${API}/organizations/:organizationId/coding-questions`, () => (typeof list === 'number' ? fail(list, 'Coding service unavailable') : ok({ questions: list }))),
  jobsList([makeJob()]),
];

export const codingQuestion = (overrides: Partial<EmployerCodingQuestion> = {}): EmployerCodingQuestion => ({
  id: 'cq-1',
  organizationId: ORG,
  jobId: 'job-1',
  questionVersion: 'v1',
  title: 'Two Sum',
  description: 'Given an array of integers and a target, return the indexes of the two numbers that add up to the target.',
  difficulty: 'easy',
  supportedLanguages: ['javascript', 'python'],
  competencyNames: ['Problem Solving'],
  skills: ['Arrays', 'Hash maps'],
  constraints: ['2 <= n <= 10^5', 'Exactly one valid answer exists'],
  examples: [{ input: '[2,7,11,15], 9', output: '[0,1]' }],
  starterCode: { javascript: 'function twoSum(nums, target) {\n  // your code\n}', python: 'def two_sum(nums, target):\n    pass' },
  functionSignature: { name: 'twoSum', parameters: [{ name: 'nums', type: 'number[]' }, { name: 'target', type: 'number' }], returnType: 'number[]' },
  timeLimitMs: 2000,
  memoryLimitMb: 256,
  status: 'draft',
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

export const testCase = (overrides: Partial<EmployerCodingTestCase> = {}): EmployerCodingTestCase => ({
  id: 'tc-1',
  codingQuestionId: 'cq-1',
  type: 'sample',
  input: '[2,7], 9',
  expectedOutput: '[0,1]',
  weight: 1,
  order: 1,
  status: 'active',
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

export const codingQuestionDetail = (q: EmployerCodingQuestion | null = codingQuestion(), cases: EmployerCodingTestCase[] = [testCase(), testCase({ id: 'tc-2', type: 'hidden' as EmployerCodingTestCase['type'], input: '[3,2,4], 6', expectedOutput: '[1,2]', order: 2, weight: 2 })]): HttpHandler[] => [
  http.get(`${API}/organizations/:organizationId/coding-questions/:id`, () => (q ? ok(q) : fail(404, 'Coding question not found'))),
  http.get(`${API}/organizations/:organizationId/coding-questions/:id/test-cases`, () => ok({ testCases: cases })),
  jobsList([makeJob()]),
];

export const connection = (overrides: Partial<EmployerIntegrationConnection> = {}): EmployerIntegrationConnection => ({
  id: 'conn-1',
  type: 'webhook',
  provider: 'generic',
  name: 'Slack notifier',
  status: 'active',
  config: { baseUrl: 'https://hooks.qa.example.com/enterskill', enabledEventTypes: ['report_ready'] },
  hasSigningSecret: true,
  connectionVersion: 'v1',
  lastValidatedAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});
export const DELIVERY: EmployerIntegrationDelivery = {
  id: 'del-1',
  connectionId: 'conn-1',
  eventType: 'report_ready',
  status: 'delivered',
  attemptCount: 1,
  lastAttemptAt: NOW,
  deliveredAt: NOW,
  responseStatus: 200,
  createdAt: NOW,
} as EmployerIntegrationDelivery;

export const integrations = (list: EmployerIntegrationConnection[] | number = [connection(), connection({ id: 'conn-2', name: 'ATS sync (disabled)', status: 'disabled' as EmployerIntegrationConnection['status'], hasSigningSecret: false })]): HttpHandler[] => [
  http.get(`${API}/organizations/:organizationId/integrations`, () => (typeof list === 'number' ? fail(list, 'Integrations unavailable') : ok({ connections: list }))),
  http.get(`${API}/organizations/:organizationId/integrations/:connectionId/deliveries`, () => ok({ deliveries: [DELIVERY] })),
];
