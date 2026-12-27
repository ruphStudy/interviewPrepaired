/**
 * QA Phase 4 (workstream D): student portal screens (M08) as a student linked to two institutes —
 * dashboard, assignments, assignment detail and result, history and readiness — with their loading,
 * empty, error and status-dependent action states.
 */
import type { Page } from '@playwright/test';
import { expect } from '../support/test';
import { screenSuite, waitForChartsStable, type Screen } from '../support/screens';
import {
  pending,
  row,
  studentAssignmentDetail,
  studentAssignments,
  studentDashboard,
  studentHistory,
  studentReadiness,
  studentResult,
} from '../support/fixtures/institute';

const heading = (page: Page, name: string | RegExp) => page.locator('main').getByRole('heading', { name }).first();
const shows = (name: string | RegExp) => (page: Page) => expect(heading(page, name)).toBeVisible();
const text = (t: string | RegExp) => (page: Page) => expect(page.locator('main').getByText(t).first()).toBeVisible();
const rowText = (t: string) => (page: Page) => expect(page.locator('main tbody').getByText(t).first()).toBeVisible();

const screens: Screen[] = [
  // Dashboard
  { id: 'TC-UI-STU-001', title: 'Student dashboard', path: '/student', role: 'STUDENT', visual: true, setup: (app) => void app.api.use(...studentDashboard()), ready: shows('Lakeside Polytechnic') },
  { id: 'TC-UI-STU-002', title: 'Student dashboard not linked to an institute', path: '/student', role: 'STUDENT', setup: (app) => void app.api.use(...studentDashboard([])), ready: shows('No institute interviews yet') },
  { id: 'TC-UI-STU-003', title: 'Student dashboard load error', path: '/student', role: 'STUDENT', setup: (app) => void app.api.use(...studentDashboard(null)), ready: shows("Couldn't load your dashboard") },
  {
    id: 'TC-UI-STU-004', title: 'Student dashboard loading', path: '/student', role: 'STUDENT', settle: false,
    setup: (app) => void app.api.use(pending('get', '/student-portal/dashboard')),
    ready: async (page) => {
      await shows('Student Portal')(page);
      await expect(page.locator('main .animate-spin').first()).toBeVisible();
    },
  },

  // Assignments
  { id: 'TC-UI-STU-005', title: 'Student assignments', path: '/student/assignments', role: 'STUDENT', setup: (app) => void app.api.use(...studentAssignments()), ready: rowText('Dropped Round') },
  { id: 'TC-UI-STU-006', title: 'Student assignments empty', path: '/student/assignments', role: 'STUDENT', setup: (app) => void app.api.use(...studentAssignments([])), ready: text('No assignments match these filters.') },
  { id: 'TC-UI-STU-007', title: 'Student assignments load error', path: '/student/assignments', role: 'STUDENT', setup: (app) => void app.api.use(...studentAssignments(null)), ready: shows("Couldn't load assignments") },

  // Assignment detail (status-dependent actions)
  {
    id: 'TC-UI-STU-008', title: 'Assignment detail (assigned)', path: '/student/assignments/as-1', role: 'STUDENT',
    setup: (app) => void app.api.use(...studentAssignmentDetail(row({ instructions: 'Use a quiet room.\nKeep your camera on.' }))),
    ready: async (page) => {
      await shows('Frontend Mock Round')(page);
      await expect(page.locator('main').getByRole('button', { name: /Start/ }).first()).toBeVisible();
    },
  },
  {
    id: 'TC-UI-STU-009', title: 'Assignment detail (completed)', path: '/student/assignments/as-3', role: 'STUDENT',
    setup: (app) => void app.api.use(...studentAssignmentDetail(row({ status: 'completed', interviewId: 'iv-3' }))),
    ready: (page) => expect(page.locator('main').getByRole('button', { name: 'View Result' })).toBeVisible(),
  },
  {
    id: 'TC-UI-STU-010', title: 'Assignment detail (cancelled)', path: '/student/assignments/as-4', role: 'STUDENT',
    setup: (app) => void app.api.use(...studentAssignmentDetail(row({ status: 'cancelled', template: null, dueAt: undefined }))),
    ready: (page) => expect(page.locator('main h1').first()).toBeVisible(),
  },
  { id: 'TC-UI-STU-011', title: 'Assignment detail not found', path: '/student/assignments/as-foreign', role: 'STUDENT', setup: (app) => void app.api.use(...studentAssignmentDetail(null)), ready: shows("Couldn't load assignment") },

  // Result
  {
    id: 'TC-UI-STU-012', title: 'Assignment result', path: '/student/assignments/as-1/result', role: 'STUDENT', visual: true, setup: (app) => void app.api.use(...studentResult()),
    ready: async (page) => {
      await text('Solid fundamentals with room to deepen state management.')(page);
      await waitForChartsStable(page);
    },
  },
  {
    id: 'TC-UI-STU-013', title: 'Assignment result not ready', path: '/student/assignments/as-1/result', role: 'STUDENT',
    setup: (app) => void app.api.use(...studentResult({ status: 409, message: 'Assignment is not completed yet' })),
    ready: shows("Couldn't load result"),
  },

  // History
  { id: 'TC-UI-STU-014', title: 'Interview history', path: '/student/history', role: 'STUDENT', setup: (app) => void app.api.use(...studentHistory()), ready: text('Unscored Round') },
  { id: 'TC-UI-STU-015', title: 'Interview history empty', path: '/student/history', role: 'STUDENT', setup: (app) => void app.api.use(...studentHistory([])), ready: shows('No completed interviews yet') },
  { id: 'TC-UI-STU-016', title: 'Interview history load error', path: '/student/history', role: 'STUDENT', setup: (app) => void app.api.use(...studentHistory(null)), ready: shows("Couldn't load history") },

  // Readiness
  {
    id: 'TC-UI-STU-017', title: 'Student placement readiness', path: '/student/readiness', role: 'STUDENT', setup: (app) => void app.api.use(...studentReadiness()),
    ready: async (page) => {
      await shows('Lakeside Polytechnic')(page);
      await waitForChartsStable(page);
    },
  },
  { id: 'TC-UI-STU-018', title: 'Student placement readiness empty', path: '/student/readiness', role: 'STUDENT', setup: (app) => void app.api.use(...studentReadiness([])), ready: shows('No readiness data yet') },
  { id: 'TC-UI-STU-019', title: 'Student placement readiness load error', path: '/student/readiness', role: 'STUDENT', setup: (app) => void app.api.use(...studentReadiness(null)), ready: shows("Couldn't load readiness") },
];

screenSuite('Student portal', screens);
