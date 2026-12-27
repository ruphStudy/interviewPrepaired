/**
 * QA Phase 4 (workstream C): employer hiring screens (M09 jobs, M10 candidates, M11 applications) for the
 * company owner: jobs, job form, job detail, job description, candidates, candidate form and detail, and
 * the application detail with its assessment report. Each state (loading, empty, error, not found) is its
 * own screen. Data: qa/ui/support/fixtures/employer.ts and employer-application.ts.
 */
import type { Page } from '@playwright/test';
import { screenSuite, waitForChartsStable } from '../support/screens';
import { expect, type App } from '../support/test';
import type { HttpHandler } from '../support/msw';
import {
  API,
  EMP,
  CANDIDATES,
  JOBS,
  candidateDetail,
  candidatesList,
  fail,
  http,
  jobDetail,
  jobsList,
  makeJob,
  pending,
} from '../support/fixtures/employer';
import { appBackend, reportedInterview, screening, competencyCoverage, followUpPlan } from '../support/fixtures/employer-application';

const using = (...handlers: HttpHandler[]) => (app: App) => {
  app.api.use(...handlers);
};
const main = (page: Page) => page.locator('main');
const title = (text: string | RegExp) => async (page: Page) => {
  await expect(main(page).locator('h1', { hasText: text }).first()).toBeVisible();
};
const shows = (text: string | RegExp) => async (page: Page) => {
  await expect(main(page).getByText(text).first()).toBeVisible();
};

screenSuite('Employer hiring screens', [
  // --- Jobs (M09) ---------------------------------------------------------
  {
    id: 'TC-UI-EMP-001',
    title: 'Employer jobs list',
    path: `${EMP}/jobs`,
    role: 'COMPANY_OWNER',
    visual: true,
    setup: using(jobsList()),
    ready: async (page) => {
      await title('Jobs')(page);
      await expect(main(page).getByText(JOBS[0].title).first()).toBeVisible();
    },
  },
  { id: 'TC-UI-EMP-002', title: 'Employer jobs empty', path: `${EMP}/jobs`, role: 'COMPANY_OWNER', setup: using(jobsList([])), ready: shows('No jobs yet') },
  {
    id: 'TC-UI-EMP-003',
    title: 'Employer jobs error',
    path: `${EMP}/jobs`,
    role: 'COMPANY_OWNER',
    setup: using(http.get(`${API}/organizations/:organizationId/jobs`, () => fail(503, 'Job store unavailable'))),
    ready: shows("Couldn't load jobs"),
  },
  {
    id: 'TC-UI-EMP-004',
    title: 'Employer jobs loading',
    path: `${EMP}/jobs`,
    role: 'COMPANY_OWNER',
    settle: false,
    setup: using(pending('/organizations/:organizationId/jobs')),
    ready: title('Jobs'),
  },
  { id: 'TC-UI-EMP-005', title: 'Employer new job form', path: `${EMP}/jobs/new`, role: 'COMPANY_OWNER', ready: title(/New Job|Create Job/) },
  {
    id: 'TC-UI-EMP-006',
    title: 'Employer job detail',
    path: `${EMP}/jobs/job-1`,
    role: 'COMPANY_OWNER',
    visual: true,
    setup: using(...jobDetail()),
    ready: async (page) => {
      await title('Senior Backend Engineer')(page);
      await waitForChartsStable(page);
    },
  },
  {
    id: 'TC-UI-EMP-007',
    title: 'Employer job not found',
    path: `${EMP}/jobs/job-404`,
    role: 'COMPANY_OWNER',
    setup: using(http.get(`${API}/organizations/:organizationId/jobs/:jobId`, () => fail(404, 'Job not found')), ...jobDetail()),
    ready: shows("Couldn't load job"),
  },
  {
    id: 'TC-UI-EMP-008',
    title: 'Employer job draft without description',
    path: `${EMP}/jobs/job-1`,
    role: 'COMPANY_OWNER',
    setup: using(...jobDetail({ job: makeJob({ status: 'draft' }), applications: [], jd: null })),
    ready: title('Senior Backend Engineer'),
  },
  {
    id: 'TC-UI-EMP-009',
    title: 'Employer job description',
    path: `${EMP}/jobs/job-1/jd`,
    role: 'COMPANY_OWNER',
    setup: using(...jobDetail()),
    ready: title(/Job Description/),
  },
  // --- Candidates (M10) ---------------------------------------------------
  {
    id: 'TC-UI-EMP-010',
    title: 'Employer candidates list',
    path: `${EMP}/candidates`,
    role: 'COMPANY_OWNER',
    visual: true,
    setup: using(candidatesList()),
    ready: async (page) => {
      await title('Candidates')(page);
      await expect(main(page).getByText(CANDIDATES[2].email).first()).toBeAttached();
    },
  },
  { id: 'TC-UI-EMP-011', title: 'Employer candidates empty', path: `${EMP}/candidates`, role: 'COMPANY_OWNER', setup: using(candidatesList([])), ready: shows('No candidates yet') },
  {
    id: 'TC-UI-EMP-012',
    title: 'Employer candidates error',
    path: `${EMP}/candidates`,
    role: 'COMPANY_OWNER',
    setup: using(http.get(`${API}/organizations/:organizationId/candidates`, () => fail(503, 'Candidate store unavailable'))),
    ready: shows("Couldn't load candidates"),
  },
  {
    id: 'TC-UI-EMP-013',
    title: 'Employer candidates import dialog',
    path: `${EMP}/candidates`,
    role: 'COMPANY_OWNER',
    setup: using(candidatesList()),
    ready: async (page) => {
      await title('Candidates')(page);
      await main(page).getByRole('button', { name: /Import File/ }).click();
      await expect(page.getByRole('heading', { name: 'Import Recruiters & Candidates' })).toBeVisible();
    },
  },
  { id: 'TC-UI-EMP-014', title: 'Employer new candidate form', path: `${EMP}/candidates/new`, role: 'COMPANY_OWNER', ready: title('New Candidate') },
  {
    id: 'TC-UI-EMP-015',
    title: 'Employer candidate detail',
    path: `${EMP}/candidates/cand-1`,
    role: 'COMPANY_OWNER',
    visual: true,
    setup: using(...candidateDetail()),
    ready: title('Kabir Mehta'),
  },
  {
    id: 'TC-UI-EMP-016',
    title: 'Employer candidate not found',
    path: `${EMP}/candidates/cand-404`,
    role: 'COMPANY_OWNER',
    setup: using(http.get(`${API}/organizations/:organizationId/candidates/:candidateId`, () => fail(404, 'Candidate not found')), ...candidateDetail()),
    ready: shows("Couldn't load candidate"),
  },
  // --- Application detail (M11) ------------------------------------------
  {
    id: 'TC-UI-EMP-017',
    title: 'Employer application detail with assessment report',
    path: `${EMP}/applications/app-1`,
    role: 'COMPANY_OWNER',
    visual: true,
    focusTabs: 16,
    setup: using(
      ...appBackend({
        app: { status: 'interview' },
        get: reportedInterview({ screening: { screening: screening() }, 'interview-session/follow-up-plan': { followUpPlan: followUpPlan() } }),
        interview: { 'competency-coverage': competencyCoverage() },
      })
    ),
    ready: async (page) => {
      await title('Kabir Khan')(page);
      await waitForChartsStable(page);
    },
  },
  {
    id: 'TC-UI-EMP-018',
    title: 'Employer application detail before screening',
    path: `${EMP}/applications/app-1`,
    role: 'COMPANY_OWNER',
    setup: using(...appBackend({ jdFinalized: false, resumeAnalyzed: false })),
    ready: title('Kabir Khan'),
  },
  {
    id: 'TC-UI-EMP-019',
    title: 'Employer application not found',
    path: `${EMP}/applications/app-1`,
    role: 'COMPANY_OWNER',
    setup: using(http.get(`${API}/organizations/:organizationId/applications/:applicationId`, () => fail(404, 'Application not found')), ...appBackend()),
    ready: shows(/Couldn't load application|Application not found/),
  },
]);
