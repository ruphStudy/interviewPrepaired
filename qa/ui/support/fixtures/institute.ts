/**
 * QA Phase 4 fixtures for the institute, trainer and student-portal screens (workstream D).
 *
 * The data shapes are copied from the QA-3 Vitest fixtures (frontend/src/__tests__/ws6/helpers.ts and the
 * Institute*, Trainer*, StudentPortal tests). That helpers file imports vitest, so the plain factories are
 * repeated here instead of imported. Every date is fixed (around FIXED_NOW, 2026-12-15) so screenshots are
 * deterministic, and every handler answers in-process: there is no backend.
 */
import { http, delay, type HttpHandler } from '../msw';
import { API, INSTITUTE, COMPANY, USERS, ok, fail, permissionsFor } from '../../../../frontend/src/test/fakeBackend';
import type { OrganizationDetail, OrganizationMemberRole } from '../../../../frontend/src/api/organizationApi';
import type {
  InstituteBatch,
  InstituteBatchReadinessAnalytics,
  InstituteBranch,
  InstituteCourse,
  InstituteCreditPlan,
  InstituteInterviewTemplate,
  InstituteProfile,
  InstituteStudent,
  InterviewCreditLedgerRow,
  OrgQuestionSetSummary,
  Pagination,
  StudentInterviewAssignment,
  Trainer,
  TrainerAssignment,
  TrainerBatchAnalytics,
  TrainerBatchReadinessAnalytics,
  TrainerDashboard,
  TrainerInvitation,
  TrainerReportRow,
  TrainerSkillGapAnalytics,
} from '../../../../frontend/src/api/instituteApi';
import type { OrgPaymentOrder } from '../../../../frontend/src/api/organizationBillingApi';
import type { InterviewReport } from '../../../../frontend/src/api/interviewApi';
import type {
  StudentAssignmentRow,
  StudentDashboardBlock,
  StudentHistoryRow,
  StudentReadinessRow,
  UpcomingAssignment,
} from '../../../../frontend/src/api/studentPortalApi';

export const INST = INSTITUTE.id;
export const inst = (suffix: string) => `/organizations/${INST}/institute${suffix}`;
export const trainerPath = (suffix = '') => `/organizations/${INST}/trainer${suffix}`;
export const companyInst = (suffix: string) => `/organizations/${COMPANY.id}/institute${suffix}`;
const TS = '2026-11-20T09:30:00.000Z';

export const pagination = (total: number, page = 1, limit = 20): Pagination => ({ page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) });

/** A handler that never answers: keeps the page in its loading state (open with settle: false). */
export const pending = (method: 'get' | 'post', path: string): HttpHandler =>
  http[method](`${API}${path}`, async () => {
    await delay('infinite');
    return ok({});
  });

// ---------------------------------------------------------------------------
// Sessions not in SESSION_OPTIONS
// ---------------------------------------------------------------------------

/**
 * Makes the signed-in user a member of the Sunrise institute with `role` (real permission matrix),
 * overriding the session's organization handlers. Used for an institute "member" (no catalog session).
 */
export function instituteMembership(role: OrganizationMemberRole, organization: OrganizationDetail = INSTITUTE): HttpHandler[] {
  return [
    http.get(`${API}/organizations`, () => ok({ organizations: [organization], pagination: { page: 1, limit: 100, total: 1, pages: 1 } })),
    http.get(`${API}/organizations/:organizationId/dashboard`, () =>
      ok({
        organization,
        access: { membershipId: `mem-${role}`, role, permissions: permissionsFor(role) },
        interviews: { total: 0, inProgress: 0, completed: 0 },
        questionSets: { total: 0 },
        memberSummary: null,
        usageSummary: null,
        recentActivity: { recentInterviews: [], recentQuestionSets: [] },
      })
    ),
    http.get(`${API}/organizations/:organizationId`, () => ok({ organization })),
  ];
}

// ---------------------------------------------------------------------------
// Institute structure
// ---------------------------------------------------------------------------

export const makeBranch = (o: Partial<InstituteBranch> = {}): InstituteBranch => ({
  id: 'br-1', organizationId: INST, name: 'Pune Campus', code: 'PUN', city: 'Pune', state: 'Maharashtra',
  contactEmail: 'pune@sunrise.qa.example.com', status: 'active', createdAt: TS, updatedAt: TS, ...o,
});
export const makeCourse = (o: Partial<InstituteCourse> = {}): InstituteCourse => ({
  id: 'co-1', organizationId: INST, name: 'Full Stack Development', code: 'FSD', durationMonths: 6, status: 'active', createdAt: TS, updatedAt: TS, ...o,
});
export const makeBatch = (o: Partial<InstituteBatch> = {}): InstituteBatch => ({
  id: 'ba-1', organizationId: INST, courseId: 'co-1', name: 'FSD Jan 2027', code: 'FSD-J27', academicYear: '2026-27', capacity: 40,
  status: 'active', createdAt: TS, updatedAt: TS, ...o,
});
export const makeStudent = (o: Partial<InstituteStudent> = {}): InstituteStudent => ({
  id: 'st-1', organizationId: INST, accountLinked: false, firstName: 'Asha', lastName: 'Student', email: 'asha.student@sunrise.qa.example.com',
  enrollmentNumber: 'ENR-001', graduationYear: 2027, status: 'active', createdAt: TS, updatedAt: TS, ...o,
});
export const makeTrainer = (o: Partial<Trainer> = {}): Trainer => ({
  membershipId: 'mem-tr-1', organizationId: INST, user: { id: 'u-trainer', name: 'Tara Trainer', email: 'trainer@sunrise.qa.example.com' },
  status: 'active', joinedAt: TS,
  profile: {
    employeeCode: 'EMP-7', designation: 'Senior Trainer', department: 'Engineering', specialization: ['React', 'System Design'],
    bio: 'Ten years of frontend training.', status: 'active', updatedAt: TS,
  },
  ...o,
});
export const makeInvitation = (o: Partial<TrainerInvitation> = {}): TrainerInvitation => ({
  id: 'inv-1', organizationId: INST, email: 'new.trainer@sunrise.qa.example.com', status: 'pending', expiresAt: '2026-12-30T00:00:00.000Z', createdAt: TS, ...o,
});
export const makeQuestionSet = (o: Partial<OrgQuestionSetSummary> = {}): OrgQuestionSetSummary => ({
  id: 'qs-1', name: 'JavaScript Basics', source: 'manual', totalQuestions: 8, questionsWithAnswers: 5, questionsWithoutAnswers: 3, createdAt: TS, updatedAt: TS, ...o,
});
export const makeTemplate = (o: Partial<InstituteInterviewTemplate> = {}): InstituteInterviewTemplate => ({
  id: 'tp-1', organizationId: INST, name: 'Frontend Mock Round', description: 'Thirty minute React round', questionSetId: 'qs-1',
  questionSet: { id: 'qs-1', name: 'JavaScript Basics', questionCount: 8 },
  interviewConfig: { difficulty: 'intermediate', language: 'en-IN', questionLimit: 5 }, status: 'active', createdAt: TS, updatedAt: TS, ...o,
});
export const makeAssignment = (o: Partial<StudentInterviewAssignment> = {}): StudentInterviewAssignment => ({
  assignmentId: 'as-1', organizationId: INST, studentId: 'st-1', templateId: 'tp-1', assignedByMembershipId: 'mem-owner', status: 'assigned',
  createdAt: TS, updatedAt: TS, ...o,
});
export const makeReport = (): InterviewReport => ({
  interview: {
    id: 'iv-9', topic: 'Frontend Mock Round', difficulty: 'intermediate', experienceYears: 0, status: 'completed', createdAt: TS,
    completedAt: '2026-11-21T10:00:00.000Z', totalQuestions: 5, answeredQuestions: 4,
  },
  questions: [
    {
      questionText: 'Explain the virtual DOM.',
      answerText: 'A lightweight copy of the DOM.',
      evaluation: {
        overallScore: 7.5, strengths: [], weaknesses: [], suggestions: [], missingPoints: [],
        dimensions: [{ name: 'clarity', label: 'Clarity', score: 8, description: 'Clear' }],
      },
    },
    { questionText: 'What is a closure?' },
  ],
  finalReport: {
    overallScore: 7.2, summary: 'Solid fundamentals with room to deepen state management.', recommendations: [],
    strengthsOverview: ['Clear explanations'], weaknessesOverview: ['Shallow on hooks'], nextSteps: ['Practice useReducer'], generatedAt: TS,
  },
  statistics: { averageScore: 6.84, completionRate: 80, totalDuration: 1500, strengthsCount: 1, weaknessesCount: 1 },
  aiCost: null,
});

export const BRANCHES = [makeBranch(), makeBranch({ id: 'br-2', name: 'Nagpur Centre', code: undefined, city: undefined, state: undefined, contactEmail: undefined, contactPhone: '+91 98200 00000', status: 'inactive' })];
export const COURSES = [makeCourse({ branchId: 'br-1' }), makeCourse({ id: 'co-2', name: 'Data Analytics', code: undefined, durationMonths: undefined })];
export const BATCHES = [
  makeBatch({ branchId: 'br-1', startDate: '2027-01-10T00:00:00.000Z', endDate: '2027-07-10T00:00:00.000Z' }),
  makeBatch({ id: 'ba-2', name: 'DA Evening', courseId: 'co-2', code: undefined, academicYear: undefined, capacity: undefined, status: 'inactive' }),
];
export const STUDENTS = [
  makeStudent({ courseId: 'co-1', batchId: 'ba-1', branchId: 'br-1', accountLinked: true, userId: 'u-student' }),
  makeStudent({ id: 'st-2', firstName: 'Kiran', lastName: undefined, email: undefined, phone: '+91 90000 11111', enrollmentNumber: undefined, graduationYear: undefined, status: 'inactive' }),
  makeStudent({ id: 'st-3', firstName: 'Ravi', lastName: 'Kumar', email: 'ravi.kumar.long.address@sunrise.qa.example.com', courseId: 'co-2', batchId: 'ba-2', enrollmentNumber: 'ENR-003' }),
];

/** Lookup lists (branches, courses, batches) that most institute pages load for filters and names. */
export const lookups = (): HttpHandler[] => [
  http.get(`${API}/organizations/:id/branches`, () => ok({ branches: BRANCHES, pagination: pagination(BRANCHES.length, 1, 100) })),
  http.get(`${API}/organizations/:id/courses`, () => ok({ courses: COURSES, pagination: pagination(COURSES.length, 1, 100) })),
  http.get(`${API}/organizations/:id/batches`, () => ok({ batches: BATCHES, pagination: pagination(BATCHES.length, 1, 100) })),
];

export const PROFILE: InstituteProfile = {
  instituteKind: 'training-institute', officialName: 'Sunrise Institute of Technology', instituteCode: 'SIT-01', affiliation: 'State Board',
  establishedYear: 2004, studentCount: 850, website: 'https://sunrise.qa.example.com', placementEmail: 'placements@sunrise.qa.example.com',
};
export const profile = (): HttpHandler[] => [
  http.get(`${API}/organizations/:id/institute-profile`, () =>
    ok({ organization: { id: INST, name: INSTITUTE.name, slug: INSTITUTE.slug, status: 'active' }, profile: PROFILE })
  ),
];

export const studentsList = (rows: InstituteStudent[] = STUDENTS): HttpHandler[] => [
  ...lookups(),
  http.get(`${API}/organizations/:id/students`, () => ok({ students: rows, pagination: pagination(rows.length) })),
];

export const studentDetail = (): HttpHandler[] => [
  ...lookups(),
  http.get(`${API}/organizations/:id/students/:studentId`, () =>
    ok({ student: makeStudent({ courseId: 'co-1', batchId: 'ba-1', branchId: 'br-1', phone: '+91 98000 12345', accountLinked: true, userId: 'u-student' }) })
  ),
];

export const INVITATIONS: TrainerInvitation[] = [
  makeInvitation(),
  makeInvitation({ id: 'inv-2', email: 'late.trainer@qa.example.com', status: 'expired', expiresAt: '2026-11-01T00:00:00.000Z' }),
];
export const TRAINERS = [makeTrainer(), makeTrainer({ membershipId: 'mem-tr-2', user: undefined, profile: null, status: 'inactive' })];
export const trainers = (rows: Trainer[] = TRAINERS): HttpHandler[] => [
  http.get(`${API}/organizations/:id/trainers/invitations`, () => ok({ invitations: INVITATIONS, pagination: pagination(INVITATIONS.length, 1, 50) })),
  http.get(`${API}/organizations/:id/trainers`, () => ok({ trainers: rows, pagination: pagination(rows.length) })),
];

const trainerAssignment = (o: Partial<TrainerAssignment>): TrainerAssignment => ({
  assignmentId: 'ta-1', organizationId: INST, trainerMembershipId: 'mem-tr-1', createdAt: TS, ...o,
});
export const trainerDetail = (): HttpHandler[] => [
  ...lookups(),
  http.get(`${API}/organizations/:id/trainers/:membershipId/assignments`, () => {
    const assignments = [trainerAssignment({ courseId: 'co-1' }), trainerAssignment({ assignmentId: 'ta-2', batchId: 'ba-2' })];
    return ok({ assignments, pagination: pagination(assignments.length, 1, 100) });
  }),
  http.get(`${API}/organizations/:id/trainers/:membershipId`, () => ok({ trainer: makeTrainer() })),
];

export const TEMPLATES = [
  makeTemplate(),
  makeTemplate({ id: 'tp-2', name: 'Analytics Screen', description: undefined, courseId: 'co-2', interviewConfig: undefined, status: 'inactive' }),
];
export const templates = (rows: InstituteInterviewTemplate[] = TEMPLATES): HttpHandler[] => [
  ...lookups(),
  http.get(`${API}/organizations/:id/question-sets`, () => {
    const sets = [makeQuestionSet(), makeQuestionSet({ id: 'qs-2', name: 'SQL Joins', totalQuestions: 12 })];
    return ok({ questionSets: sets, pagination: pagination(sets.length, 1, 100) });
  }),
  http.get(`${API}/organizations/:id/interview-templates`, () => ok({ templates: rows, pagination: pagination(rows.length) })),
];

export const ASSIGNMENTS = [
  makeAssignment({ dueAt: '2027-01-15T00:00:00.000Z', instructions: 'Use a quiet room' }),
  makeAssignment({ assignmentId: 'as-2', studentId: 'st-2', templateId: 'tp-2', status: 'in_progress', interviewId: 'iv-2' }),
  makeAssignment({ assignmentId: 'as-3', studentId: 'st-2', status: 'completed', interviewId: 'iv-3' }),
  makeAssignment({ assignmentId: 'as-4', studentId: 'st-3', status: 'cancelled' }),
];
export const interviewAssignments = (rows: StudentInterviewAssignment[] = ASSIGNMENTS): HttpHandler[] => [
  http.get(`${API}/organizations/:id/students`, () =>
    ok({ students: [makeStudent(), makeStudent({ id: 'st-2', firstName: 'Kiran', lastName: 'Rao', email: 'kiran@qa.example.com' }), STUDENTS[2]], pagination: pagination(3, 1, 100) })
  ),
  http.get(`${API}/organizations/:id/interview-templates`, () =>
    ok({ templates: [makeTemplate(), makeTemplate({ id: 'tp-2', name: 'Analytics Screen' })], pagination: pagination(2, 1, 100) })
  ),
  http.get(`${API}/organizations/:id/interview-assignments`, () => ok({ assignments: rows, pagination: pagination(rows.length) })),
];

export const READINESS: InstituteBatchReadinessAnalytics = {
  summary: { totalStudents: 3, studentsAssessed: 2, insufficientData: 1, averageReadinessScore: 71.4, needsFoundation: 0, developing: 1, interviewReady: 0, strong: 1, excellent: 0 },
  students: [
    {
      student: { id: 'st-1', firstName: 'Asha', lastName: 'Student' }, readinessScore: 82.6, readinessLevel: 'strong', insufficientData: false,
      interviewsCompleted: 4, scoredInterviews: 3, components: { overallPerformance: 80, technical: 85.2, communication: 78, problemSolving: null, confidence: 70 },
    },
    {
      student: { id: 'st-3', firstName: 'Ravi', lastName: 'Kumar' }, readinessScore: 58.1, readinessLevel: 'developing', insufficientData: false,
      interviewsCompleted: 2, scoredInterviews: 2, components: { overallPerformance: 60, technical: 52, communication: 66, problemSolving: 48, confidence: 61 },
    },
    {
      student: { id: 'st-2', firstName: 'Kiran' }, readinessScore: null, readinessLevel: null, insufficientData: true, interviewsCompleted: 1, scoredInterviews: 0,
      components: { overallPerformance: null, technical: null, communication: null, problemSolving: null, confidence: null },
    },
  ],
};
export const readiness = (data: InstituteBatchReadinessAnalytics | null = READINESS): HttpHandler[] => [
  http.get(`${API}/organizations/:id/batches`, () =>
    ok({ batches: [makeBatch(), makeBatch({ id: 'ba-2', name: 'DA Evening', status: 'inactive' })], pagination: pagination(2, 1, 100) })
  ),
  http.get(`${API}/organizations/:id/batches/:batchId/readiness`, () => (data ? ok(data) : fail(500, 'Readiness service unavailable'))),
];

export const PLANS: InstituteCreditPlan[] = [
  { code: 'STARTER', name: 'Starter', description: 'Pilot programmes', priceINR: 4999, customPrice: false, interviewCredits: 50, sortOrder: 1, features: ['Readiness reports', 'Email support'] },
  { code: 'GROWTH', name: 'Growth', description: 'Growing institutes', priceINR: 14999, customPrice: false, interviewCredits: 200, sortOrder: 2, features: ['Batch analytics'] },
  { code: 'PRO', name: 'Pro', description: 'Large cohorts', priceINR: 39999, customPrice: false, interviewCredits: 600, sortOrder: 3, features: [] },
  { code: 'ENTERPRISE', name: 'Enterprise', description: 'Custom volume', priceINR: null, customPrice: true, interviewCredits: null, sortOrder: 4, features: ['Dedicated support'] },
];
const LEDGER: InterviewCreditLedgerRow[] = [
  { id: 'l-1', type: 'GRANT', amount: 50, balanceAfter: 50, description: 'Starter plan purchase', referenceType: 'PAYMENT_ORDER', referenceId: 'po-1', createdAt: TS },
  { id: 'l-2', type: 'CONSUME', amount: -1, balanceAfter: 49, description: 'Interview started', referenceType: 'INTERVIEW_ASSIGNMENT', referenceId: 'as-1', createdAt: TS },
  { id: 'l-3', type: 'ADMIN_ADJUSTMENT', amount: -9, balanceAfter: 40, createdAt: TS },
];
const ORDER: OrgPaymentOrder = {
  id: 'po-1', organizationId: INST, purchaseType: 'organization_credit_pack', planCode: 'STARTER', amountPaise: 499900, currency: 'INR', status: 'paid',
  receiptReference: 'rcpt_1', createdAt: TS,
};
export const billing = (): HttpHandler[] => [
  http.get(`${API}/organizations/:id/interview-credits/ledger`, () => ok({ transactions: LEDGER, pagination: { page: 1, limit: 20, total: LEDGER.length, pages: 1 } })),
  http.get(`${API}/organizations/:id/interview-credits`, () => ok({ balance: 40, plans: PLANS })),
  http.get(`${API}/organizations/:id/billing/orders`, () => ok({ orders: [ORDER], page: 1, limit: 10, total: 1 })),
];

// ---------------------------------------------------------------------------
// Trainer portal
// ---------------------------------------------------------------------------

export const TRAINER_DASHBOARD: TrainerDashboard = {
  summary: { assignedCourses: 1, assignedBatches: 2, totalStudents: 37, totalInterviewAssignments: 52, pending: 11, inProgress: 3, completed: 36, overdue: 2 },
  recentActivity: [
    { assignmentId: 'as-1', student: { id: 'st-1', firstName: 'Asha', lastName: 'Student' }, templateId: 'tp-1', templateName: 'Frontend Mock Round', status: 'in_progress', dueAt: '2027-01-15T00:00:00.000Z', createdAt: TS },
    { assignmentId: 'as-2', student: { id: 'st-2', firstName: 'Kiran' }, templateId: 'tp-x', templateName: null, status: 'completed', createdAt: TS },
  ],
};
export const trainerDashboard = (assignments: Array<{ courseId?: string; batchId?: string }> = [{ batchId: 'ba-1' }, { batchId: 'ba-2' }, { courseId: 'co-1' }]): HttpHandler[] => [
  http.get(`${API}/organizations/:id/trainer-dashboard`, () => ok(TRAINER_DASHBOARD)),
  http.get(`${API}/organizations/:id/trainers/:membershipId/assignments`, () => {
    const rows = assignments.map((a, i) => ({ assignmentId: `ta-${i}`, organizationId: INST, trainerMembershipId: 'mem-trainer', createdAt: TS, ...a }));
    return ok({ assignments: rows, pagination: pagination(rows.length, 1, 100) });
  }),
  http.get(`${API}/organizations/:id/batches/:batchId`, ({ params }) =>
    ok({ batch: makeBatch({ id: String(params.batchId), name: params.batchId === 'ba-1' ? 'FSD Jan 2027' : 'FSD Mar 2027' }) })
  ),
  http.get(`${API}/organizations/:id/courses/:courseId`, () => ok({ course: makeCourse() })),
];

export const REPORTS: TrainerReportRow[] = [
  { assignmentId: 'as-1', template: { id: 'tp-1', name: 'Frontend Mock Round' }, interviewId: 'iv-1', completedAt: '2026-11-21T10:00:00.000Z', score: 7.46, createdAt: TS },
  { assignmentId: 'as-2', template: null, interviewId: 'iv-2', createdAt: TS },
];
export const trainerReports = (rows: TrainerReportRow[] = REPORTS): HttpHandler[] => [
  http.get(`${API}/organizations/:id/trainer-students/:studentId/reports`, () => ok({ reports: rows, pagination: pagination(rows.length) })),
];
export const trainerReportDetail = (): HttpHandler[] => [
  http.get(`${API}/organizations/:id/trainer-students/:studentId/reports/:assignmentId`, () =>
    ok({
      student: { id: 'st-1', firstName: 'Asha', lastName: 'Student', enrollmentNumber: 'ENR-001' },
      assignment: { assignmentId: 'as-1', template: { id: 'tp-1', name: 'Frontend Mock Round' }, status: 'completed', interviewId: 'iv-9', createdAt: TS },
      report: makeReport(),
    })
  ),
];

export const ANALYTICS: TrainerBatchAnalytics = {
  summary: { totalStudents: 12, studentsWithAssignments: 10, totalAssignments: 24, pending: 4, inProgress: 2, completed: 18, overdue: 1, completionRate: 75, averageScore: 6.43 },
  students: [
    { student: { id: 'st-1', firstName: 'Asha', lastName: 'Student' }, totalAssignments: 3, completed: 2, pending: 1, inProgress: 0, averageScore: 7.25 },
    { student: { id: 'st-2', firstName: 'Kiran' }, totalAssignments: 1, completed: 0, pending: 1, inProgress: 0, averageScore: null },
  ],
};
export const EMPTY_ANALYTICS: TrainerBatchAnalytics = {
  summary: { ...ANALYTICS.summary, totalStudents: 0, studentsWithAssignments: 0, totalAssignments: 0, pending: 0, inProgress: 0, completed: 0, overdue: 0, averageScore: null, completionRate: 0 },
  students: [],
};
export const SKILLS: TrainerSkillGapAnalytics = {
  summary: { totalStudents: 12, studentsAssessed: 9, completedInterviews: 18, skillsObserved: 6 },
  strongestSkills: [{ skill: 'Communication', evidenceCount: 14, averageScore: 8.1 }],
  skillGaps: [{ skill: 'System Design', evidenceCount: 6, averageScore: 4.2 }, { skill: 'Testing', evidenceCount: 2 }],
  studentsNeedingAttention: [
    { student: { id: 'st-2', firstName: 'Kiran' }, averageScore: 3.9, weakSkills: ['System Design', 'Testing'] },
    { student: { id: 'st-3', firstName: 'Ravi', lastName: 'Kumar' }, weakSkills: [] },
  ],
};
export const EMPTY_SKILLS: TrainerSkillGapAnalytics = {
  summary: { totalStudents: 5, studentsAssessed: 0, completedInterviews: 0, skillsObserved: 0 }, strongestSkills: [], skillGaps: [], studentsNeedingAttention: [],
};
export const BATCH_READINESS: TrainerBatchReadinessAnalytics = {
  summary: { totalStudents: 2, studentsAssessed: 1, insufficientData: 1, averageReadinessScore: 58, needsFoundation: 0, developing: 1, interviewReady: 0, strong: 0, excellent: 0 },
  students: [
    {
      student: { id: 'st-1', firstName: 'Asha', lastName: 'Student' }, readinessScore: 58.4, readinessLevel: 'developing', insufficientData: false,
      interviewsCompleted: 3, scoredInterviews: 3, components: { overallPerformance: 60, technical: 55, communication: 70, problemSolving: 50, confidence: null },
    },
  ],
};
export type BatchKind = 'analytics' | 'skill-gaps' | 'readiness';
/** Trainer batch page data; pass `null` for a 404 (out-of-scope batch). */
export const trainerBatch = (kind: BatchKind, data: unknown): HttpHandler[] => [
  http.get(`${API}/organizations/:id/trainer-batches/:batchId/${kind}`, () => (data === null ? fail(404, 'Batch not found') : ok(data))),
  http.get(`${API}/organizations/:id/batches/:batchId`, () => ok({ batch: makeBatch() })),
];

// ---------------------------------------------------------------------------
// Student portal
// ---------------------------------------------------------------------------

export const ORG_A = { id: INSTITUTE.id, name: INSTITUTE.name };
export const ORG_B = { id: 'org-inst-lakeside', name: 'Lakeside Polytechnic' };
const DUE = '2027-01-15T00:00:00.000Z';

export const upcoming = (o: Partial<UpcomingAssignment> = {}): UpcomingAssignment => ({
  assignmentId: 'as-1', templateId: 'tp-1', templateName: 'Frontend Mock Round', status: 'assigned', dueAt: DUE, ...o,
});
export const block = (o: Partial<StudentDashboardBlock> = {}): StudentDashboardBlock => ({
  organization: ORG_A,
  student: { id: 'stu-1', firstName: 'Asha', lastName: 'Student', enrollmentNumber: 'ENR-001' },
  summary: { totalAssignments: 6, pending: 2, inProgress: 1, completed: 3, overdue: 1 },
  upcomingAssignments: [],
  ...o,
});
export const row = (o: Partial<StudentAssignmentRow> = {}): StudentAssignmentRow => ({
  assignmentId: 'as-1', organization: ORG_A, student: { id: 'stu-1', firstName: 'Asha', lastName: 'Student', enrollmentNumber: 'ENR-001' },
  template: { id: 'tp-1', name: 'Frontend Mock Round' }, dueAt: DUE, status: 'assigned', createdAt: TS, ...o,
});
export const DASHBOARDS = [
  block({
    upcomingAssignments: [
      upcoming({ assignmentId: 'r-progress', templateName: 'System Design Round', status: 'in_progress', interviewId: 'iv-p' }),
      upcoming({ assignmentId: 'r-assigned', templateName: 'Aptitude Round' }),
      upcoming({ assignmentId: 'r-done', templateName: 'HR Round', status: 'completed', interviewId: 'iv-d' }),
    ],
  }),
  block({ organization: ORG_B, student: { id: 'stu-2', firstName: 'Asha' }, summary: { totalAssignments: 9, pending: 4, inProgress: 0, completed: 5, overdue: 0 } }),
];
export const ASSIGNMENT_ROWS = [
  row({ assignmentId: 'l-1', template: { id: 'tp-1', name: 'Aptitude Round' } }),
  row({ assignmentId: 'l-2', organization: ORG_B, template: null, status: 'in_progress', dueAt: undefined }),
  row({ assignmentId: 'l-3', template: { id: 'tp-3', name: 'HR Round' }, status: 'completed', interviewId: 'iv-3' }),
  row({ assignmentId: 'l-4', template: { id: 'tp-4', name: 'Dropped Round' }, status: 'cancelled' }),
];
export const studentDashboard = (dashboards: StudentDashboardBlock[] | null = DASHBOARDS): HttpHandler[] => [
  http.get(`${API}/student-portal/dashboard`, () => (dashboards ? ok({ dashboards }) : fail(500, 'Dashboard service unavailable'))),
];
export const studentAssignments = (rows: StudentAssignmentRow[] | null = ASSIGNMENT_ROWS): HttpHandler[] => [
  ...studentDashboard(),
  http.get(`${API}/student-portal/assignments`, () => (rows ? ok({ assignments: rows, pagination: pagination(rows.length) }) : fail(503, 'Assignments temporarily unavailable'))),
];
export const studentAssignmentDetail = (detail: StudentAssignmentRow | null): HttpHandler[] => [
  http.get(`${API}/student-portal/assignments/:assignmentId`, ({ params }) =>
    detail ? ok({ assignment: { ...detail, assignmentId: String(params.assignmentId) } }) : fail(404, 'Assignment not found')
  ),
];
export const studentResult = (error?: { status: number; message: string }): HttpHandler[] => [
  http.get(`${API}/student-portal/assignments/:assignmentId/result`, () =>
    error ? fail(error.status, error.message) : ok({ assignment: row({ status: 'completed', interviewId: 'iv-9' }), report: makeReport() })
  ),
];
const hist = (o: Partial<StudentHistoryRow> = {}): StudentHistoryRow => ({
  assignmentId: 'h-1', organization: ORG_A, template: { id: 'tp-1', name: 'Frontend Mock Round' }, status: 'completed', interviewId: 'iv-1',
  completedAt: '2026-11-21T10:00:00.000Z', score: 8.25, ...o,
});
export const studentHistory = (rows: StudentHistoryRow[] | null = [hist(), hist({ assignmentId: 'h-2', organization: ORG_B, template: null, score: 5.5 }), hist({ assignmentId: 'h-3', template: { id: 't', name: 'Unscored Round' }, score: undefined })]): HttpHandler[] => [
  ...studentDashboard(),
  http.get(`${API}/student-portal/history`, () => (rows ? ok({ history: rows, pagination: pagination(rows.length) }) : fail(500, 'History unavailable'))),
];
const readinessRow = (o: Partial<StudentReadinessRow> = {}): StudentReadinessRow => ({
  organization: ORG_A, student: { id: 'stu-1', firstName: 'Asha', lastName: 'Student', enrollmentNumber: 'ENR-001' },
  readinessScore: 72.4, readinessLevel: 'interview_ready', insufficientData: false, interviewsCompleted: 5, scoredInterviews: 4,
  components: { overallPerformance: 74, technical: 81.6, communication: null, problemSolving: 40, confidence: 66 },
  evidence: { totalSkillEvidence: 23, lastInterviewAt: '2026-11-21T10:00:00.000Z' },
  ...o,
});
export const studentReadiness = (rows: StudentReadinessRow[] | null = [readinessRow(), readinessRow({ organization: ORG_B, readinessScore: 91, readinessLevel: 'excellent' })]): HttpHandler[] => [
  http.get(`${API}/student-portal/readiness`, () => (rows ? ok({ readiness: rows }) : fail(500, 'Readiness service unavailable'))),
];

export { USERS };
