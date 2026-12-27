/**
 * WS5 fake backend for the employer application detail page. The page loads
 * ~20 application-scoped and ~15 interview-scoped resources; every GET gets a
 * realistic "nothing yet" default (matching the backend's own empty shapes),
 * and a test overrides only what it exercises.
 */
import { http, HttpResponse } from 'msw';
import type {
  ApplicationInterviewBlueprint,
  ApplicationInterviewInvitation,
  ApplicationInterviewRubric,
  ApplicationScreening,
  EmployerAvailableCollaborationMember,
  EmployerHiringAssessmentFinalization,
  EmployerHiringAssessmentReportDetail,
  EmployerHiringAssessmentResult,
  EmployerHiringEvidenceMatrix,
  EmployerHiringFollowUpPlan,
  EmployerInterviewCompetencyCoverage,
  EmployerInterviewSessionAnswers,
  EmployerInterviewSessionSummary,
  EmployerJobApplication,
  FinalizationReadinessChecklist,
  HiringReportReviewSummary,
} from '../../api/employerApi';
import { API, NOW, ORG, ok, server, sidebarNotificationsHandler } from './helpers';

export const APP_ID = 'app-1';
export const INTERVIEW_ID = 'iv-1';
export const APP_PATH = `/organizations/${ORG}/employer/applications/${APP_ID}`;
export const APP_ROUTE = '/organizations/:organizationId/employer/applications/:applicationId';

/** A reply that is an HTTP error instead of data. */
export interface ErrorReply {
  __error: true;
  status: number;
  message: string;
  code?: string;
  extra?: Record<string, unknown>;
}
export const err = (status: number, message: string, code?: string, extra?: Record<string, unknown>): ErrorReply => ({
  __error: true,
  status,
  message,
  code,
  extra,
});
const isErr = (v: unknown): v is ErrorReply => typeof v === 'object' && v !== null && (v as ErrorReply).__error === true;
export type Reply = unknown | ErrorReply | ((url: URL) => unknown);

const respond = (value: Reply, url: URL) => {
  const v = typeof value === 'function' ? (value as (u: URL) => unknown)(url) : value;
  if (isErr(v)) {
    return HttpResponse.json(
      { success: false, message: v.message, ...(v.code ? { code: v.code } : {}), ...(v.extra ?? {}) },
      { status: v.status }
    );
  }
  return ok(v);
};

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

export const application = (overrides: Partial<EmployerJobApplication> = {}): EmployerJobApplication => ({
  id: APP_ID,
  organizationId: ORG,
  jobId: 'job-1',
  candidateId: 'cand-1',
  job: { id: 'job-1', title: 'Backend Engineer', jobCode: 'BE-42', status: 'open' },
  candidate: { id: 'cand-1', firstName: 'Kabir', lastName: 'Khan', email: 'kabir@candidates.qa.example.com', status: 'active' },
  status: 'applied',
  source: 'referral',
  appliedAt: NOW,
  notes: 'Referred by the platform team.',
  createdByMembershipId: 'mem-owner',
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

export const screening = (overrides: Partial<ApplicationScreening> = {}): ApplicationScreening => ({
  id: 'scr-1',
  applicationId: APP_ID,
  jobId: 'job-1',
  candidateId: 'cand-1',
  jdSnapshotId: 'jd-1',
  resumeAnalysisId: 'ra-1',
  status: 'completed',
  result: {
    overallScore: 78,
    recommendation: 'strong_match',
    skillMatch: { score: 80, matchedSkills: ['Node.js', 'PostgreSQL'], partialSkills: ['Kubernetes'], missingSkills: ['Go'] },
    competencyMatch: [{ competencyName: 'System Design', score: 70, evidence: ['Designed a payments ledger'] }],
    experienceMatch: { score: 75, summary: '6 years backend' },
    educationMatch: { score: 60, summary: 'B.Tech CS' },
    strengths: ['Strong API design'],
    concerns: ['Limited Go exposure'],
    confidence: 0.82,
  },
  aiUsage: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
} as ApplicationScreening);

export const blueprint = (status: ApplicationInterviewBlueprint['status'] = 'completed'): ApplicationInterviewBlueprint => ({
  id: 'bp-1',
  applicationId: APP_ID,
  jobId: 'job-1',
  candidateId: 'cand-1',
  shortlistDecisionId: 'sd-1',
  jdSnapshotId: 'jd-1',
  screeningId: 'scr-1',
  screeningScoreId: 'ss-1',
  status,
  blueprint:
    status === 'completed'
      ? {
          title: 'Backend Engineer interview plan',
          estimatedDurationMinutes: 45,
          sections: [],
          focusAreas: [],
          avoidAreas: [],
          metadata: { totalSections: 0, totalPlannedQuestions: 0, sourceCompetencyCount: 0, sourceSkillCount: 0 },
        }
      : null,
  aiUsage: null,
  createdAt: NOW,
  updatedAt: NOW,
});

export const rubric = (): ApplicationInterviewRubric => ({
  id: 'rb-1',
  applicationId: APP_ID,
  jobId: 'job-1',
  candidateId: 'cand-1',
  blueprintId: 'bp-1',
  screeningId: 'scr-1',
  jdSnapshotId: 'jd-1',
  rubric: {
    competencies: [],
    coverage: {
      totalCompetencies: 0,
      coveredCompetencies: 0,
      uncoveredCompetencies: [],
      criticalCovered: 0,
      criticalTotal: 0,
      highCovered: 0,
      highTotal: 0,
      coveragePercent: 0,
    },
    calculationVersion: 'v1',
  },
  createdByMembershipId: 'mem-owner',
  createdAt: NOW,
});

export const invitation = (overrides: Partial<ApplicationInterviewInvitation> = {}): ApplicationInterviewInvitation => ({
  id: 'inv-1',
  applicationId: APP_ID,
  jobId: 'job-1',
  candidateId: 'cand-1',
  blueprintId: 'bp-1',
  rubricId: 'rb-1',
  status: 'active',
  invitedEmail: 'kabir@candidates.qa.example.com',
  expiresAt: '2026-12-08T10:00:00.000Z',
  createdByMembershipId: 'mem-owner',
  createdAt: NOW,
  updatedAt: NOW,
  emailDeliveryStatus: 'sent',
  ...overrides,
});

export const session = (status = 'completed'): EmployerInterviewSessionSummary => ({
  id: INTERVIEW_ID,
  status,
  createdAt: NOW,
  completedAt: status === 'completed' ? NOW : undefined,
  updatedAt: NOW,
});

export const answers = (hiringEvaluationStatus: EmployerInterviewSessionAnswers['hiringEvaluationStatus'] = 'completed'): EmployerInterviewSessionAnswers => ({
  sessionId: INTERVIEW_ID,
  status: 'completed',
  hiringEvaluationStatus,
  totalQuestions: 0,
  answeredQuestions: 0,
  questions: [],
});

export const assessmentResult = (): EmployerHiringAssessmentResult => ({
  id: 'res-1',
  interviewId: INTERVIEW_ID,
  blueprintId: 'bp-1',
  rubricId: 'rb-1',
  result: {
    overallScore: 72,
    averageRubricScore: 3.6,
    assessedWeight: 90,
    competencyCoveragePercent: 80,
    competencies: [
      { competencyName: 'System Design', importance: 'critical', jdWeight: 40, score: 3, questionCount: 2, evidence: ['Sharded the ledger'], missingEvidence: ['Capacity planning'] },
    ],
    strengths: ['Clear trade-off reasoning'],
    concerns: ['Shallow on observability'],
    calculationVersion: 'v1',
  },
  createdAt: NOW,
});

export const evidenceMatrix = (followUpCompetencyCount = 1): EmployerHiringEvidenceMatrix => ({
  id: 'ev-1',
  interviewId: INTERVIEW_ID,
  blueprintId: 'bp-1',
  rubricId: 'rb-1',
  assessmentResultId: 'res-1',
  matrix: {
    competencies: [
      {
        competencyName: 'System Design',
        importance: 'critical',
        jdWeight: 40,
        score: 3,
        evidenceStatus: followUpCompetencyCount > 0 ? 'partial' : 'strong',
        supportingEvidence: ['Sharded the ledger'],
        missingEvidence: followUpCompetencyCount > 0 ? ['Capacity planning'] : [],
        sourceQuestions: [{ questionIndex: 0, questionText: 'Design a ledger', rubricScore: 3 }],
        requiresFollowUp: followUpCompetencyCount > 0,
        followUpReasons: followUpCompetencyCount > 0 ? ['Critical competency below threshold'] : [],
      },
    ],
    summary: {
      strongCount: followUpCompetencyCount > 0 ? 0 : 1,
      sufficientCount: 0,
      partialCount: followUpCompetencyCount > 0 ? 1 : 0,
      insufficientCount: 0,
      followUpCompetencyCount,
      criticalFollowUpCount: followUpCompetencyCount,
    },
    calculationVersion: 'v1',
  },
  createdAt: NOW,
} as EmployerHiringEvidenceMatrix);

export const followUpPlan = (status: EmployerHiringFollowUpPlan['status'] = 'completed'): EmployerHiringFollowUpPlan => ({
  id: 'fu-1',
  interviewId: INTERVIEW_ID,
  blueprintId: 'bp-1',
  rubricId: 'rb-1',
  assessmentResultId: 'res-1',
  evidenceMatrixId: 'ev-1',
  status,
  plan:
    status === 'completed'
      ? {
          competencies: [
            {
              competencyName: 'System Design',
              importance: 'critical',
              currentScore: 3,
              evidenceStatus: 'partial',
              reasons: ['Critical competency below threshold'],
              questions: [{ question: 'How would you capacity-plan the ledger?', objective: 'Capacity planning', difficulty: 'medium', evidenceToValidate: ['Throughput estimates'] }],
            },
          ],
          totalQuestions: 1,
          generationVersion: 'v1',
        }
      : undefined,
  createdAt: NOW,
  updatedAt: NOW,
} as EmployerHiringFollowUpPlan);

export const hiringReport = (status: EmployerHiringAssessmentReportDetail['status'] = 'completed'): EmployerHiringAssessmentReportDetail => ({
  id: 'rep-1',
  interviewId: INTERVIEW_ID,
  blueprintId: 'bp-1',
  rubricId: 'rb-1',
  assessmentResultId: 'res-1',
  evidenceMatrixId: 'ev-1',
  status,
  report:
    status === 'completed'
      ? {
          executiveSummary: 'Solid backend engineer with strong API design.',
          overallScore: 72,
          averageRubricScore: 3.6,
          competencyCoveragePercent: 80,
          competencySummary: [],
          demonstratedStrengths: ['API design'],
          evidenceGaps: ['Capacity planning'],
          followUpPriorities: [],
          interviewerNotes: [],
          generationVersion: 'v1',
        }
      : undefined,
  createdAt: NOW,
  updatedAt: NOW,
});

export const reviewSummary = (reviewed = false): HiringReportReviewSummary => ({
  reportId: 'rep-1',
  totalReviewers: 2,
  reviewedCount: reviewed ? 1 : 0,
  pendingCount: reviewed ? 1 : 2,
  currentUserReview: reviewed
    ? { reviewerMembershipId: 'mem-owner', reviewerName: 'Cora Owner', status: 'reviewed', reviewNotes: 'Looks good', reviewedAt: NOW, updatedAt: NOW }
    : null,
  reviews: [
    { reviewerMembershipId: 'mem-owner', reviewerName: 'Cora Owner', status: reviewed ? 'reviewed' : 'pending', reviewedAt: reviewed ? NOW : undefined, updatedAt: NOW },
    { reviewerMembershipId: 'mem-rec', reviewerEmail: 'recruiter@acme.qa.example.com', status: 'pending', updatedAt: NOW },
  ],
} as HiringReportReviewSummary);

export const checklist = (overrides: Partial<FinalizationReadinessChecklist> = {}): FinalizationReadinessChecklist => ({
  assessmentEvaluated: true,
  assessmentResultReady: true,
  evidenceReady: true,
  followUpReadyOrNotRequired: true,
  reportReady: true,
  currentUserReviewed: false,
  canFinalize: false,
  ...overrides,
});

export const finalization = (): EmployerHiringAssessmentFinalization => ({
  id: 'fin-1',
  interviewId: INTERVIEW_ID,
  blueprintId: 'bp-1',
  rubricId: 'rb-1',
  assessmentResultId: 'res-1',
  evidenceMatrixId: 'ev-1',
  reportId: 'rep-1',
  finalizedByMembershipId: 'mem-owner',
  finalizedAt: NOW,
  snapshot: {
    overallScore: 72,
    averageRubricScore: 3.6,
    competencyCoveragePercent: 80,
    assessedWeight: 90,
    evidenceSummary: { strongCount: 1, sufficientCount: 2, partialCount: 1, insufficientCount: 0, followUpCompetencyCount: 1, criticalFollowUpCount: 1 },
    followUpQuestionCount: 1,
    reviewSummary: { eligibleReviewerCount: 2, reviewedCount: 2 },
    calculationVersion: 'v1',
  },
  createdAt: NOW,
});

export const competencyCoverage = (): EmployerInterviewCompetencyCoverage => ({
  built: true,
  calculationVersion: 'v1',
  generatedAt: NOW,
  summary: {
    competencyCount: 2,
    coveredCount: 1,
    partialCount: 1,
    notStartedCount: 0,
    totalQuestionCount: 3,
    answeredQuestionCount: 3,
    evaluatedQuestionCount: 2,
    coveragePercent: 67,
  },
  competencies: [
    {
      competencyNodeId: 'cn-1',
      competencyName: 'System Design',
      plannedQuestionCount: 2,
      answeredQuestionCount: 2,
      evaluatedQuestionCount: 2,
      evidenceState: 'covered',
      questionIndexes: [0, 1],
      answeredQuestionIndexes: [0, 1],
      evaluatedQuestionIndexes: [0, 1],
      dynamicFollowUpCount: 0,
    },
    {
      competencyNodeId: 'cn-2',
      competencyName: 'Observability',
      plannedQuestionCount: 2,
      answeredQuestionCount: 1,
      evaluatedQuestionCount: 0,
      evidenceState: 'partial',
      questionIndexes: [2, 3],
      answeredQuestionIndexes: [2],
      evaluatedQuestionIndexes: [],
      dynamicFollowUpCount: 1,
    },
  ],
  dynamicEdges: [{ competencyNodeId: 'cn-2', questionIndex: 3 }],
} as EmployerInterviewCompetencyCoverage);

export const member = (membershipId: string, displayName: string, role: string): EmployerAvailableCollaborationMember => ({ membershipId, displayName, role });

// ---------------------------------------------------------------------------
// Backend
// ---------------------------------------------------------------------------

const APP_DEFAULTS = (app: EmployerJobApplication): Record<string, Reply> => ({
  '': { application: app },
  screening: { screening: null },
  'screening/score': { score: null },
  'screening/gaps': { gap: null },
  shortlist: { decision: null },
  'interview-blueprint': { blueprint: null },
  'interview-blueprint/rubric': { rubric: null },
  'interview-invitation': { invitation: null },
  'interview-session': { session: null },
  'interview-session/questions': { session: null },
  'interview-session/answers': { session: null },
  'interview-session/result': { result: null },
  'interview-session/evidence': { evidence: null },
  'interview-session/follow-up-plan': { followUpPlan: null },
  'interview-session/report': { hiringReport: null },
  'interview-session/report/reviews': { reviewSummary: null },
  'interview-session/finalization': { finalization: null, checklist: checklist() },
  'workflows/executions': { executions: [] },
  'hiring-outcome': { recorded: false, hiringOutcome: 'no_decision' },
  timeline: { applicationId: app.id, currentStatus: app.status, timeline: [] },
  decisions: { decisions: [] },
  notes: { notes: [] },
  collaborators: { collaborators: [], availableMembers: [] },
  communications: { communications: [] },
  'skill-graph': {
    built: false,
    applicationId: app.id,
    jobSkills: [],
    candidateSkills: [],
    coverage: { jobSkillCount: 0, candidateEvidenceSkillCount: 0, matchedSkillCount: 0, missingJobSkillCount: 0 },
  },
  'skill-intelligence': { built: false },
});

const INTERVIEW_DEFAULTS: Record<string, Reply> = {
  'knowledge-config': { interviewId: INTERVIEW_ID, enabled: false, knowledgeBaseIds: [], maxRetrievedChunks: 5, knowledgeBases: [] },
  'coding-session': { configured: false },
  'coding-report': { built: false },
  'proctoring-config': {
    configured: false,
    enabled: false,
    capture: { tabVisibility: false, windowBlur: false, fullscreenExit: false, copyPaste: false, navigationAttempt: false },
    enforcement: 'informational',
  },
  'proctoring-events': { events: [] },
  integrity: { built: false },
  'calendar-event': { scheduled: false },
  graph: { built: false },
  'competency-coverage': { built: false },
  'adaptive-routes': { routes: [] },
  'graph-analytics': { built: false },
  'knowledge-analytics': { built: false },
  consistency: { generated: false },
  'claim-verification': { generated: false },
  'reasoning-confidence-aggregate': { built: false },
  scenarios: { scenarios: [] },
};

export interface AppBackendOptions {
  app?: Partial<EmployerJobApplication>;
  /** Overrides for GET /organizations/:org/applications/:app/<suffix> ('' = the application itself). */
  get?: Record<string, Reply>;
  /** Overrides for GET /organizations/:org/interviews/:interviewId/<suffix>. */
  interview?: Record<string, Reply>;
  jdFinalized?: boolean | ErrorReply;
  resumeAnalyzed?: boolean | ErrorReply;
}

/** Installs the application-detail fake backend. Returns the mutable reply tables so a test can change state mid-test. */
export function appBackend(opts: AppBackendOptions = {}) {
  const app = application(opts.app);
  const appReplies: Record<string, Reply> = { ...APP_DEFAULTS(app), ...(opts.get ?? {}) };
  const interviewReplies: Record<string, Reply> = { ...INTERVIEW_DEFAULTS, ...(opts.interview ?? {}) };
  const jd = opts.jdFinalized ?? true;
  const ra = opts.resumeAnalyzed ?? true;
  server.use(
    sidebarNotificationsHandler(),
    http.get(`${API}/organizations/:organizationId/applications/:applicationId`, ({ request }) => respond(appReplies[''], new URL(request.url))),
    http.get(`${API}/organizations/:organizationId/applications/:applicationId/*`, ({ request }) => {
      const url = new URL(request.url);
      const suffix = url.pathname.split(`/applications/${APP_ID}/`)[1] ?? '';
      if (!(suffix in appReplies)) return respond(err(501, `No WS5 default for GET applications/${suffix}`), url);
      return respond(appReplies[suffix], url);
    }),
    http.get(`${API}/organizations/:organizationId/interviews/:interviewId/*`, ({ request }) => {
      const url = new URL(request.url);
      const suffix = url.pathname.split(`/interviews/${INTERVIEW_ID}/`)[1] ?? '';
      if (suffix in interviewReplies) return respond(interviewReplies[suffix], url);
      // Per-question signals (reasoning, confidence, knowledge evaluation, follow-up route): nothing generated yet.
      if (/^questions\/\d+\//.test(suffix)) return respond({ generated: false }, url);
      return respond(err(501, `No WS5 default for GET interviews/${suffix}`), url);
    }),
    http.get(`${API}/organizations/:organizationId/jobs/:jobId/jd/intelligence`, ({ request }) =>
      respond(
        typeof jd === 'boolean'
          ? { snapshot: null, readiness: { jdExists: true, analysisCompleted: jd, skillsCompleted: jd, competenciesCompleted: jd, finalized: jd } }
          : jd,
        new URL(request.url)
      )
    ),
    http.get(`${API}/organizations/:organizationId/candidates/:candidateId/resumes/analysis`, ({ request }) =>
      respond(typeof ra === 'boolean' ? { analysis: ra ? { id: 'ra-1', status: 'completed' } : null } : ra, new URL(request.url))
    ),
    http.get(`${API}/organizations/:organizationId/knowledge-bases`, () => ok({ knowledgeBases: [] })),
    http.get(`${API}/organizations/:organizationId/coding-questions`, () => ok({ questions: [] }))
  );
  return { appReplies, interviewReplies, app };
}

/** The full "evaluated and reported" interview state that reaches Employer Review and Finalization. */
export const reportedInterview = (extra: Record<string, Reply> = {}): Record<string, Reply> => ({
  'interview-blueprint': { blueprint: blueprint() },
  'interview-blueprint/rubric': { rubric: rubric() },
  'interview-invitation': { invitation: invitation({ status: 'accepted' }) },
  'interview-session': { session: session('completed') },
  'interview-session/answers': { session: answers('completed') },
  'interview-session/result': { result: assessmentResult() },
  'interview-session/evidence': { evidence: evidenceMatrix(0) },
  'interview-session/report': { hiringReport: hiringReport('completed') },
  'interview-session/report/reviews': { reviewSummary: reviewSummary(false) },
  ...extra,
});
