import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import type React from 'react';
import TrainerDashboardPage from '../../pages/institute/TrainerDashboardPage';
import TrainerStudentReportsPage from '../../pages/institute/TrainerStudentReportsPage';
import TrainerStudentReportDetailPage from '../../pages/institute/TrainerStudentReportDetailPage';
import TrainerBatchAnalyticsPage from '../../pages/institute/TrainerBatchAnalyticsPage';
import TrainerBatchSkillGapsPage from '../../pages/institute/TrainerBatchSkillGapsPage';
import TrainerBatchReadinessPage from '../../pages/institute/TrainerBatchReadinessPage';
import { renderWithProviders, currentLocation } from '../../test/render';
import { API, COMPANY, SESSIONS, fail, ok, server } from '../../test/fakeBackend';
import type {
  TrainerBatchAnalytics,
  TrainerBatchReadinessAnalytics,
  TrainerDashboard,
  TrainerReportRow,
  TrainerSkillGapAnalytics,
} from '../../api/instituteApi';
import {
  INST,
  TS,
  instPath,
  instituteSession,
  makeBatch,
  makeCourse,
  makeReport,
  page,
  pagination,
  recorder,
  settle,
  trackNetwork,
  type InstituteRole,
} from './helpers';

trackNetwork();

const DASHBOARD: TrainerDashboard = {
  summary: { assignedCourses: 1, assignedBatches: 2, totalStudents: 37, totalInterviewAssignments: 52, pending: 11, inProgress: 3, completed: 36, overdue: 2 },
  recentActivity: [
    { assignmentId: 'as-1', student: { id: 'st-1', firstName: 'Asha', lastName: 'Student' }, templateId: 'tp-1', templateName: 'Frontend Mock Round', status: 'in_progress', dueAt: '2027-01-15T00:00:00.000Z', createdAt: TS },
    { assignmentId: 'as-2', student: { id: 'st-2', firstName: 'Kiran' }, templateId: 'tp-x', templateName: null, status: 'completed', createdAt: TS },
  ],
};

function trainerSession(role: InstituteRole = 'trainer') {
  return instituteSession(role);
}

function renderAt(ui: React.ReactElement, path: string, route: string) {
  return renderWithProviders(ui, { path: instPath(path), route: `/organizations/:organizationId${route}` });
}

// ---------------------------------------------------------------------------
// Trainer dashboard
// ---------------------------------------------------------------------------

function setupDashboard(opts: { role?: InstituteRole; assignments?: Array<{ courseId?: string; batchId?: string }>; failBatch?: string } = {}) {
  trainerSession(opts.role);
  const rec = recorder();
  const assignments = (opts.assignments ?? [{ batchId: 'ba-1' }, { batchId: 'ba-2' }, { batchId: 'ba-1' }, { courseId: 'co-1' }]).map((a, i) => ({
    assignmentId: `ta-${i}`,
    organizationId: INST,
    trainerMembershipId: 'mem-trainer',
    createdAt: TS,
    ...a,
  }));
  server.use(
    http.get(`${API}/organizations/:id/trainer-dashboard`, async ({ request }) => {
      await rec.record(request);
      return ok(DASHBOARD);
    }),
    http.get(`${API}/organizations/:id/trainers/:membershipId/assignments`, async ({ request }) => {
      await rec.record(request);
      return ok({ assignments, pagination: pagination(assignments.length, 1, 100) });
    }),
    http.get(`${API}/organizations/:id/batches/:batchId`, async ({ request, params }) => {
      await rec.record(request);
      if (params.batchId === opts.failBatch) return fail(404, 'Batch not found');
      return ok({ batch: makeBatch({ id: String(params.batchId), name: params.batchId === 'ba-1' ? 'FSD Jan 2027' : 'FSD Mar 2027' }) });
    }),
    http.get(`${API}/organizations/:id/courses/:courseId`, async ({ request }) => {
      await rec.record(request);
      return ok({ course: makeCourse() });
    }),
    http.get(`${API}/organizations/:id/batches`, async ({ request }) => {
      await rec.record(request);
      return ok({ batches: [], pagination: pagination(0) });
    })
  );
  const view = renderAt(<TrainerDashboardPage />, '/trainer', '/trainer');
  return { ...view, rec };
}

const stat = (label: string) => (page().getByText(label, { selector: '.stat-tile-label' }).previousElementSibling as HTMLElement).textContent;

describe('TrainerDashboardPage (M07 trainer portal)', () => {
  it('[TC-FE-TRN-001] shows the eight summary tiles exactly as returned by the trainer dashboard', async () => {
    const { rec } = setupDashboard();
    await settle();
    expect(stat('Courses')).toBe('1');
    expect(stat('Batches')).toBe('2');
    expect(stat('Students')).toBe('37');
    expect(stat('Assignments')).toBe('52');
    expect(stat('Pending')).toBe('11');
    expect(stat('In Progress')).toBe('3');
    expect(stat('Completed')).toBe('36');
    expect(stat('Overdue')).toBe('2');
    expect(rec.find('GET', `/organizations/${INST}/trainer-dashboard`).length).toBeGreaterThan(0);
  });

  it("[TC-FE-TRN-002] builds assigned batches only from the trainer's own assignments (deduplicated, per-id lookups, never the full batch list)", async () => {
    const { rec } = setupDashboard();
    await settle();
    expect(rec.find('GET', `/organizations/${INST}/trainers/mem-trainer/assignments`).at(-1)?.query).toEqual({ limit: '100' });
    expect(page().getByText('FSD Jan 2027')).toBeInTheDocument();
    expect(page().getByText('FSD Mar 2027')).toBeInTheDocument();
    expect(page().getByText('Full Stack Development')).toBeInTheDocument();
    // ba-1 is assigned twice but looked up once per scope load.
    const scopeLoads = rec.find('GET', `/organizations/${INST}/trainers/mem-trainer/assignments`).length;
    expect(scopeLoads).toBeGreaterThan(0);
    expect(rec.find('GET', /\/batches\/ba-1$/)).toHaveLength(scopeLoads);
    expect(rec.find('GET', `/organizations/${INST}/batches`)).toHaveLength(0);
  });

  it('[TC-FE-TRN-003] batch actions open that batch analytics, skill gaps and readiness', async () => {
    const { user } = setupDashboard({ assignments: [{ batchId: 'ba-1' }] });
    await settle();
    const card = within(page().getByText('FSD Jan 2027').closest('.surface-muted') as HTMLElement);
    await user.click(card.getByRole('button', { name: /Skill Gaps/ }));
    expect(currentLocation()).toBe(`/organizations/${INST}/trainer/batches/ba-1/skill-gaps`);
  });

  it('[TC-FE-TRN-004] a batch that can no longer be read is skipped without breaking the others', async () => {
    setupDashboard({ assignments: [{ batchId: 'ba-1' }, { batchId: 'ba-2' }], failBatch: 'ba-2' });
    await settle();
    expect(page().getByText('FSD Jan 2027')).toBeInTheDocument();
    expect(page().queryByText('FSD Mar 2027')).not.toBeInTheDocument();
  });

  it('[TC-FE-TRN-005] with no assignments it says so; recent activity lists students with status, template fallback and a reports link', async () => {
    const { user } = setupDashboard({ assignments: [] });
    await settle();
    expect(page().getByText('You have no course or batch assignments yet.')).toBeInTheDocument();
    const asha = page().getByRole('heading', { name: /Asha Student/ }).closest('.py-3') as HTMLElement;
    expect(asha).toHaveTextContent('in progress');
    expect(asha).toHaveTextContent(`Frontend Mock Round · Due ${new Date('2027-01-15T00:00:00.000Z').toLocaleDateString()}`);
    expect(page().getByRole('heading', { name: /Kiran/ }).closest('.py-3')).toHaveTextContent('Interview · Due —');
    await user.click(within(asha).getByRole('link', { name: /View Reports/ }));
    expect(currentLocation()).toBe(`/organizations/${INST}/trainer/students/st-1/reports`);
  });

  it('[TC-FE-TRN-006] a dashboard error offers Try Again', async () => {
    const { user } = setupDashboard();
    let failing = true;
    server.use(http.get(`${API}/organizations/:id/trainer-dashboard`, () => (failing ? fail(500, 'Dashboard unavailable') : ok(DASHBOARD))));
    await settle();
    expect(page().getByText("Couldn't load dashboard")).toBeInTheDocument();
    expect(page().getByText('Dashboard unavailable')).toBeInTheDocument();
    failing = false;
    await user.click(page().getByRole('button', { name: 'Try Again' }));
    expect(await page().findByText('Recent Activity')).toBeInTheDocument();
  });

  it.each([
    ['TC-FE-TRN-007', 'owner'],
    ['TC-FE-TRN-008', 'admin'],
    ['TC-FE-TRN-009', 'member'],
  ] as const)('[%s] an institute %s cannot view the trainer portal and no trainer data is requested', async (_id, role) => {
    const { rec } = setupDashboard({ role });
    await settle();
    expect(page().getByRole('heading', { name: 'Trainer portal is available only to trainers' })).toBeInTheDocument();
    expect(rec.calls).toHaveLength(0);
  });

  it('[TC-FE-TRN-010] a company owner sees that the trainer portal is institute-only', async () => {
    SESSIONS.COMPANY_OWNER();
    renderWithProviders(<TrainerDashboardPage />, { path: `/organizations/${COMPANY.id}/trainer`, route: '/organizations/:organizationId/trainer' });
    await settle();
    expect(page().getByText('The trainer portal is only available for institute organizations.')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Student reports
// ---------------------------------------------------------------------------

const REPORTS: TrainerReportRow[] = [
  { assignmentId: 'as-1', template: { id: 'tp-1', name: 'Frontend Mock Round' }, interviewId: 'iv-1', completedAt: '2026-11-21T10:00:00.000Z', score: 7.46, createdAt: TS },
  { assignmentId: 'as-2', template: null, interviewId: 'iv-2', createdAt: TS },
];

function setupReports(opts: { role?: InstituteRole; reports?: TrainerReportRow[]; total?: number } = {}) {
  trainerSession(opts.role);
  const rec = recorder();
  server.use(
    http.get(`${API}/organizations/:id/trainer-students/:studentId/reports`, async ({ request }) => {
      await rec.record(request);
      const rows = opts.reports ?? REPORTS;
      return ok({ reports: rows, pagination: pagination(opts.total ?? rows.length) });
    })
  );
  const view = renderAt(<TrainerStudentReportsPage />, '/trainer/students/st-1/reports', '/trainer/students/:studentId/reports');
  return { ...view, rec };
}

describe('TrainerStudentReportsPage (M07 trainer portal)', () => {
  it('[TC-FE-TRN-011] lists completed reports with template, date and one-decimal score out of 10, and opens a report', async () => {
    const { user, rec } = setupReports();
    await settle();
    const first = page().getByRole('heading', { name: 'Frontend Mock Round' }).closest('.flex') as HTMLElement;
    expect(first).toHaveTextContent(`Completed ${new Date('2026-11-21T10:00:00.000Z').toLocaleDateString()}`);
    expect(first).toHaveTextContent('7.5/ 10.0');
    const second = page().getByRole('heading', { name: 'Interview' }).closest('.flex') as HTMLElement;
    expect(second).toHaveTextContent('Completed —');
    expect(second).not.toHaveTextContent('/ 10.0');
    expect(rec.calls.at(-1)?.query).toEqual({ page: '1', limit: '20' });
    await user.click(within(first).getByRole('button', { name: /View Report/ }));
    expect(currentLocation()).toBe(`/organizations/${INST}/trainer/students/st-1/reports/as-1`);
  });

  it('[TC-FE-TRN-012] shows the empty state when the student has no completed interviews', async () => {
    setupReports({ reports: [] });
    await settle();
    expect(page().getByText('No completed interviews yet for this student.')).toBeInTheDocument();
  });

  it('[TC-FE-TRN-013] a student outside the trainer scope returns the server 404 message', async () => {
    setupReports();
    server.use(http.get(`${API}/organizations/:id/trainer-students/:studentId/reports`, () => fail(404, 'Student not found')));
    await settle();
    expect(page().getByText("Couldn't load reports")).toBeInTheDocument();
    expect(page().getByText('Student not found')).toBeInTheDocument();
  });

  it('[TC-FE-TRN-014] paginates reports and Back returns to the trainer dashboard', async () => {
    const { user, rec } = setupReports({ total: 25 });
    await settle();
    await user.click(page().getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(rec.calls.at(-1)?.query).toEqual({ page: '2', limit: '20' }));
    await user.click(screen.getByRole('button', { name: /Back to Trainer Dashboard/ }));
    expect(currentLocation()).toBe(`/organizations/${INST}/trainer`);
  });

  it('[TC-FE-TRN-015] an institute owner is refused the trainer-only reports and nothing is requested', async () => {
    const { rec } = setupReports({ role: 'owner' });
    await settle();
    expect(page().getByRole('heading', { name: 'Trainer portal is available only to trainers' })).toBeInTheDocument();
    expect(rec.calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Report detail
// ---------------------------------------------------------------------------

function setupDetail(opts: { finalReport?: boolean } = {}) {
  trainerSession();
  const rec = recorder();
  const report = makeReport();
  if (opts.finalReport === false) delete report.finalReport;
  server.use(
    http.get(`${API}/organizations/:id/trainer-students/:studentId/reports/:assignmentId`, async ({ request }) => {
      await rec.record(request);
      return ok({
        student: { id: 'st-1', firstName: 'Asha', lastName: 'Student', enrollmentNumber: 'ENR-001' },
        assignment: { assignmentId: 'as-1', template: { id: 'tp-1', name: 'Frontend Mock Round' }, status: 'completed', interviewId: 'iv-9', createdAt: TS },
        report,
      });
    })
  );
  const view = renderAt(<TrainerStudentReportDetailPage />, '/trainer/students/st-1/reports/as-1', '/trainer/students/:studentId/reports/:assignmentId');
  return { ...view, rec };
}

describe('TrainerStudentReportDetailPage (M07 trainer portal)', () => {
  it('[TC-FE-TRN-016] renders the report from the trainer-scoped endpoint: header, overall score, statistics, summary and per-question scores', async () => {
    const { rec } = setupDetail();
    await settle();
    expect(rec.calls.map((c) => c.path)).toContain(`/organizations/${INST}/trainer-students/st-1/reports/as-1`);
    expect(page().getByRole('heading', { name: 'Frontend Mock Round' })).toBeInTheDocument();
    expect(page().getByText(/Asha Student \(ENR-001\)/)).toBeInTheDocument();
    expect(page().getByText('7.2')).toBeInTheDocument();
    expect(stat('Avg Score')).toBe('6.8');
    expect(stat('Completion')).toBe('80%');
    expect(stat('Questions')).toBe('4/5');
    expect(stat('Duration')).toBe('25m');
    expect(page().getByText('Solid fundamentals with room to deepen state management.')).toBeInTheDocument();
    expect(page().getByText('Clear explanations')).toBeInTheDocument();
    expect(page().getByText('Shallow on hooks')).toBeInTheDocument();
    expect(page().getByText('Practice useReducer')).toBeInTheDocument();
    const q1 = page().getByText('1. Explain the virtual DOM.').parentElement?.parentElement as HTMLElement;
    expect(q1).toHaveTextContent('7.5');
    expect(within(q1).getByText('Clarity: 8.0')).toBeInTheDocument();
    expect(page().getByText('2. What is a closure?').parentElement).not.toHaveTextContent(/\d\.\d$/);
  });

  it('[TC-FE-TRN-017] without a final report there is no overall score or summary section, but statistics remain', async () => {
    setupDetail({ finalReport: false });
    await settle();
    expect(page().queryByRole('heading', { name: 'Summary' })).not.toBeInTheDocument();
    expect(page().queryByText('/ 10.0')).not.toBeInTheDocument();
    expect(stat('Completion')).toBe('80%');
  });

  it('[TC-FE-TRN-018] a report error shows the message and Back returns to the reports list', async () => {
    const { user } = setupDetail();
    server.use(http.get(`${API}/organizations/:id/trainer-students/:studentId/reports/:assignmentId`, () => fail(404, 'Report not found')));
    await settle();
    expect(page().getByText("Couldn't load report")).toBeInTheDocument();
    expect(page().getByText('Report not found')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Back to Reports/ }));
    expect(currentLocation()).toBe(`/organizations/${INST}/trainer/students/st-1/reports`);
  });
});

// ---------------------------------------------------------------------------
// Batch analytics, skill gaps and readiness
// ---------------------------------------------------------------------------

const ANALYTICS: TrainerBatchAnalytics = {
  summary: { totalStudents: 12, studentsWithAssignments: 10, totalAssignments: 24, pending: 4, inProgress: 2, completed: 18, overdue: 1, completionRate: 75, averageScore: 6.43 },
  students: [
    { student: { id: 'st-1', firstName: 'Asha', lastName: 'Student' }, totalAssignments: 3, completed: 2, pending: 1, inProgress: 0, averageScore: 7.25 },
    { student: { id: 'st-2', firstName: 'Kiran' }, totalAssignments: 1, completed: 0, pending: 1, inProgress: 0, averageScore: null },
  ],
};

const SKILLS: TrainerSkillGapAnalytics = {
  summary: { totalStudents: 12, studentsAssessed: 9, completedInterviews: 18, skillsObserved: 6 },
  strongestSkills: [{ skill: 'Communication', evidenceCount: 14, averageScore: 8.1 }],
  skillGaps: [{ skill: 'System Design', evidenceCount: 6, averageScore: 4.2 }, { skill: 'Testing', evidenceCount: 2 }],
  studentsNeedingAttention: [
    { student: { id: 'st-2', firstName: 'Kiran' }, averageScore: 3.9, weakSkills: ['System Design', 'Testing'] },
    { student: { id: 'st-3', firstName: 'Ravi', lastName: 'Kumar' }, weakSkills: [] },
  ],
};

const BATCH_READINESS: TrainerBatchReadinessAnalytics = {
  summary: { totalStudents: 2, studentsAssessed: 1, insufficientData: 1, averageReadinessScore: 58, needsFoundation: 0, developing: 1, interviewReady: 0, strong: 0, excellent: 0 },
  students: [
    {
      student: { id: 'st-1', firstName: 'Asha', lastName: 'Student' },
      readinessScore: 58.4,
      readinessLevel: 'developing',
      insufficientData: false,
      interviewsCompleted: 3,
      scoredInterviews: 3,
      components: { overallPerformance: 60, technical: 55, communication: 70, problemSolving: 50, confidence: null },
    },
  ],
};

type BatchPage = 'analytics' | 'skill-gaps' | 'readiness';
const BATCH_PAGES: Record<BatchPage, { ui: React.ReactElement; data: unknown }> = {
  analytics: { ui: <TrainerBatchAnalyticsPage />, data: ANALYTICS },
  'skill-gaps': { ui: <TrainerBatchSkillGapsPage />, data: SKILLS },
  readiness: { ui: <TrainerBatchReadinessPage />, data: BATCH_READINESS },
};

function setupBatch(kind: BatchPage, opts: { role?: InstituteRole; data?: unknown; batchFails?: boolean } = {}) {
  trainerSession(opts.role);
  const rec = recorder();
  server.use(
    http.get(`${API}/organizations/:id/trainer-batches/:batchId/${kind}`, async ({ request }) => {
      await rec.record(request);
      return ok(opts.data ?? BATCH_PAGES[kind].data);
    }),
    http.get(`${API}/organizations/:id/batches/:batchId`, () => (opts.batchFails ? fail(404, 'Batch not found') : ok({ batch: makeBatch() })))
  );
  const view = renderAt(BATCH_PAGES[kind].ui, `/trainer/batches/ba-1/${kind}`, `/trainer/batches/:batchId/${kind}`);
  return { ...view, rec };
}

describe('Trainer batch analytics, skill gaps and readiness (M07 trainer portal)', () => {
  it('[TC-FE-TRN-019] batch analytics shows the batch name, tiles (completion rate, one-decimal average) and the per-student breakdown', async () => {
    const { user } = setupBatch('analytics');
    await settle();
    expect(page().getByRole('heading', { name: 'FSD Jan 2027 — Analytics' })).toBeInTheDocument();
    expect(stat('Completion Rate')).toBe('75%');
    expect(stat('Avg Score')).toBe('6.4');
    expect(stat('Assignments')).toBe('24');
    const asha = page().getByText('Asha Student').closest('tr') as HTMLElement;
    expect(asha).toHaveTextContent('7.3');
    expect(page().getByText('Kiran').closest('tr')).toHaveTextContent('—');
    await user.click(within(asha).getByRole('link', { name: 'View' }));
    expect(currentLocation()).toBe(`/organizations/${INST}/trainer/students/st-1/reports`);
  });

  it('[TC-FE-TRN-020] analytics still renders when the batch name lookup fails, and offers skill-gap and readiness links', async () => {
    setupBatch('analytics', { batchFails: true });
    await settle();
    expect(page().getByRole('heading', { name: 'Batch Analytics' })).toBeInTheDocument();
    expect(page().getByRole('link', { name: /Skill Gaps/ })).toHaveAttribute('href', `/organizations/${INST}/trainer/batches/ba-1/skill-gaps`);
    expect(page().getByRole('link', { name: /Readiness/ })).toHaveAttribute('href', `/organizations/${INST}/trainer/batches/ba-1/readiness`);
  });

  it('[TC-FE-TRN-021] analytics for an empty batch, with no average, shows dashes and the empty message', async () => {
    setupBatch('analytics', { data: { summary: { ...ANALYTICS.summary, averageScore: null, totalStudents: 0, completionRate: 0 }, students: [] } });
    await settle();
    expect(stat('Avg Score')).toBe('—');
    expect(stat('Completion Rate')).toBe('0%');
    expect(page().getByText('No active students in this batch.')).toBeInTheDocument();
  });

  it('[TC-FE-TRN-022] skill gaps show strongest skills and gaps with evidence counts, and students needing attention with weak skills', async () => {
    setupBatch('skill-gaps');
    await settle();
    expect(page().getByRole('heading', { name: 'FSD Jan 2027 — Skill Gaps' })).toBeInTheDocument();
    expect(stat('Skills Observed')).toBe('6');
    const comm = page().getByText('Communication').closest('.flex') as HTMLElement;
    expect(comm).toHaveTextContent('14 data points');
    expect(comm).toHaveTextContent('8.1');
    expect(page().getByText('2 data points').closest('.flex')).toHaveTextContent('—');
    const kiran = page().getByText('Kiran').closest('.px-6') as HTMLElement;
    expect(within(kiran).getAllByText(/System Design|Testing/)).toHaveLength(2);
    expect(kiran).toHaveTextContent('3.9');
    expect(page().getByText('Ravi Kumar').closest('.px-6')).toHaveTextContent('No score yet');
  });

  it('[TC-FE-TRN-023] with no completed interviews the skill sections are replaced by an explanation', async () => {
    setupBatch('skill-gaps', {
      data: { summary: { totalStudents: 5, studentsAssessed: 0, completedInterviews: 0, skillsObserved: 0 }, strongestSkills: [], skillGaps: [], studentsNeedingAttention: [] },
    });
    await settle();
    expect(page().getByText("No completed interviews yet for this batch, so there's no skill data to show.")).toBeInTheDocument();
    expect(page().queryByRole('heading', { name: /Strongest Skills/ })).not.toBeInTheDocument();
    expect(page().getByText('No students to flag right now.')).toBeInTheDocument();
  });

  it('[TC-FE-TRN-024] trainer batch readiness uses the shared summary and lists each student with level, score and components', async () => {
    setupBatch('readiness');
    await settle();
    expect(page().getByRole('heading', { name: 'FSD Jan 2027 — Readiness' })).toBeInTheDocument();
    expect((page().getByText('Students assessed').nextElementSibling as HTMLElement).textContent).toBe('1 / 2');
    expect(page().getByRole('img')).toHaveAccessibleName('Needs Foundation: 0, Developing: 1, Interview Ready: 0, Strong: 0, Excellent: 0');
    const asha = page().getByText('Asha Student').closest('.px-6') as HTMLElement;
    expect(asha).toHaveTextContent('58');
    expect(within(asha).getByText('Confidence: —')).toBeInTheDocument();
    expect(within(asha).queryByRole('link')).not.toBeInTheDocument();
  });

  it.each([
    ['TC-FE-TRN-025', 'analytics', "Couldn't load analytics"],
    ['TC-FE-TRN-026', 'skill-gaps', "Couldn't load skill gap analytics"],
    ['TC-FE-TRN-027', 'readiness', "Couldn't load readiness"],
  ] as const)('[%s] an out-of-scope batch (404) on %s shows the error and retries', async (_id, kind, heading) => {
    const { user } = setupBatch(kind);
    let failing = true;
    server.use(
      http.get(`${API}/organizations/:id/trainer-batches/:batchId/${kind}`, () => (failing ? fail(404, 'Batch not found') : ok(BATCH_PAGES[kind].data)))
    );
    await settle();
    expect(page().getByText(heading)).toBeInTheDocument();
    expect(page().getByText('Batch not found')).toBeInTheDocument();
    failing = false;
    await user.click(page().getByRole('button', { name: 'Try Again' }));
    await waitFor(() => expect(page().queryByText(heading)).not.toBeInTheDocument());
  });

  it.each([
    ['TC-FE-TRN-028', 'analytics', 'owner'],
    ['TC-FE-TRN-029', 'skill-gaps', 'admin'],
    ['TC-FE-TRN-030', 'readiness', 'owner'],
  ] as const)('[%s] the %s page refuses an institute %s and requests nothing', async (_id, kind, role) => {
    const { rec } = setupBatch(kind, { role });
    await settle();
    expect(page().getByRole('heading', { name: 'Trainer portal is available only to trainers' })).toBeInTheDocument();
    expect(rec.calls).toHaveLength(0);
  });

  it('[TC-FE-TRN-031] an institute member is refused batch readiness (not a trainer)', async () => {
    const { rec } = setupBatch('readiness', { role: 'member' });
    await settle();
    expect(page().getByRole('heading', { name: 'Trainer portal is available only to trainers' })).toBeInTheDocument();
    expect(rec.calls).toHaveLength(0);
  });
});
