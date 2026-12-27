/**
 * QA Phase 4 (workstream D): trainer portal screens (M07) as an institute trainer — dashboard, student
 * reports, report detail and batch analytics, skill gaps and readiness — with their empty, error and
 * loading states, plus the trainer-only and institute-only guards.
 */
import type { Page } from '@playwright/test';
import { expect, API, fail } from '../support/test';
import { http } from '../support/msw';
import { screenSuite, waitForChartsStable, type Screen } from '../support/screens';
import {
  ANALYTICS,
  BATCH_READINESS,
  EMPTY_ANALYTICS,
  EMPTY_SKILLS,
  SKILLS,
  pending,
  trainerBatch,
  trainerDashboard,
  trainerPath,
  trainerReportDetail,
  trainerReports,
} from '../support/fixtures/institute';
import { expectReadinessLegendClear } from '../support/fixtures/institute-checks';

const heading = (page: Page, name: string | RegExp) => page.locator('main').getByRole('heading', { name }).first();
const shows = (name: string | RegExp) => (page: Page) => expect(heading(page, name)).toBeVisible();
const text = (t: string | RegExp) => (page: Page) => expect(page.locator('main').getByText(t).first()).toBeVisible();
const charts = (name: string | RegExp, t: string | RegExp) => async (page: Page) => {
  await shows(name)(page);
  await text(t)(page);
  await waitForChartsStable(page);
};

const screens: Screen[] = [
  // Dashboard
  { id: 'TC-UI-TRN-001', title: 'Trainer dashboard', path: trainerPath(), role: 'TRAINER', visual: true, setup: (app) => void app.api.use(...trainerDashboard()), ready: text('FSD Mar 2027') },
  {
    id: 'TC-UI-TRN-002', title: 'Trainer dashboard with no assignments', path: trainerPath(), role: 'TRAINER', setup: (app) => void app.api.use(...trainerDashboard([])),
    ready: text('You have no course or batch assignments yet.'),
  },
  {
    id: 'TC-UI-TRN-003', title: 'Trainer dashboard load error', path: trainerPath(), role: 'TRAINER',
    setup: (app) => void app.api.use(...trainerDashboard()).use(http.get(`${API}/organizations/:id/trainer-dashboard`, () => fail(500, 'Dashboard unavailable'))),
    ready: shows("Couldn't load dashboard"),
  },
  {
    id: 'TC-UI-TRN-004', title: 'Trainer dashboard loading', path: trainerPath(), role: 'TRAINER', settle: false,
    setup: (app) => void app.api.use(...trainerDashboard()).use(pending('get', '/organizations/:id/trainer-dashboard')),
    ready: async (page) => {
      await shows('Trainer Dashboard')(page);
      await expect(page.locator('main .animate-spin').first()).toBeVisible();
    },
  },

  // Student reports
  { id: 'TC-UI-TRN-005', title: 'Student reports', path: trainerPath('/students/st-1/reports'), role: 'TRAINER', setup: (app) => void app.api.use(...trainerReports()), ready: shows('Frontend Mock Round') },
  {
    id: 'TC-UI-TRN-006', title: 'Student reports empty', path: trainerPath('/students/st-1/reports'), role: 'TRAINER', setup: (app) => void app.api.use(...trainerReports([])),
    ready: text('No completed interviews yet for this student.'),
  },
  {
    id: 'TC-UI-TRN-007', title: 'Student reports out of scope', path: trainerPath('/students/st-9/reports'), role: 'TRAINER',
    setup: (app) => void app.api.use(http.get(`${API}/organizations/:id/trainer-students/:studentId/reports`, () => fail(404, 'Student not found'))),
    ready: shows("Couldn't load reports"),
  },
  { id: 'TC-UI-TRN-008', title: 'Student report detail', path: trainerPath('/students/st-1/reports/as-1'), role: 'TRAINER', setup: (app) => void app.api.use(...trainerReportDetail()), ready: text('Explain the virtual DOM.') },
  {
    id: 'TC-UI-TRN-009', title: 'Student report detail not found', path: trainerPath('/students/st-1/reports/as-9'), role: 'TRAINER',
    setup: (app) => void app.api.use(http.get(`${API}/organizations/:id/trainer-students/:studentId/reports/:assignmentId`, () => fail(404, 'Report not found'))),
    ready: shows("Couldn't load report"),
  },

  // Batch analytics, skill gaps, readiness
  { id: 'TC-UI-TRN-010', title: 'Batch analytics', path: trainerPath('/batches/ba-1/analytics'), role: 'TRAINER', visual: true, setup: (app) => void app.api.use(...trainerBatch('analytics', ANALYTICS)), ready: charts(/Analytics/, 'Asha Student') },
  { id: 'TC-UI-TRN-011', title: 'Batch analytics empty batch', path: trainerPath('/batches/ba-1/analytics'), role: 'TRAINER', setup: (app) => void app.api.use(...trainerBatch('analytics', EMPTY_ANALYTICS)), ready: shows(/Analytics/) },
  { id: 'TC-UI-TRN-012', title: 'Batch analytics out of scope', path: trainerPath('/batches/ba-9/analytics'), role: 'TRAINER', setup: (app) => void app.api.use(...trainerBatch('analytics', null)), ready: shows("Couldn't load analytics") },
  { id: 'TC-UI-TRN-013', title: 'Batch skill gaps', path: trainerPath('/batches/ba-1/skill-gaps'), role: 'TRAINER', setup: (app) => void app.api.use(...trainerBatch('skill-gaps', SKILLS)), ready: charts(/Skill Gaps/, 'System Design') },
  {
    id: 'TC-UI-TRN-014', title: 'Batch skill gaps with no interviews', path: trainerPath('/batches/ba-1/skill-gaps'), role: 'TRAINER', setup: (app) => void app.api.use(...trainerBatch('skill-gaps', EMPTY_SKILLS)),
    ready: text(/No completed interviews yet for this batch/),
  },
  {
    id: 'TC-UI-TRN-015', title: 'Batch readiness', path: trainerPath('/batches/ba-1/readiness'), role: 'TRAINER', setup: (app) => void app.api.use(...trainerBatch('readiness', BATCH_READINESS)),
    ready: async (page) => {
      await charts(/Readiness/, 'Asha Student')(page);
      await expectReadinessLegendClear(page);
    },
  },
  { id: 'TC-UI-TRN-016', title: 'Batch readiness out of scope', path: trainerPath('/batches/ba-9/readiness'), role: 'TRAINER', setup: (app) => void app.api.use(...trainerBatch('readiness', null)), ready: shows("Couldn't load readiness") },

  // Guards
  { id: 'TC-UI-TRN-017', title: 'Trainer portal as an institute owner (trainers only)', path: trainerPath(), role: 'INSTITUTE_OWNER', ready: shows('Trainer portal is available only to trainers') },
  { id: 'TC-UI-TRN-018', title: 'Trainer portal on a company organization (not available)', path: '/organizations/org-company/trainer', role: 'COMPANY_OWNER', ready: text('The trainer portal is only available for institute organizations.') },
];

screenSuite('Trainer portal', screens);
