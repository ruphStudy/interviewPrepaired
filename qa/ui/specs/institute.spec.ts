/**
 * QA Phase 4 (workstream D): institute management screens (M07, M14) as the institute owner, with their
 * loading, empty, error and dialog states, plus the restricted views (trainer, institute member, company
 * organization) on owner-only institute pages.
 */
import type { Page } from '@playwright/test';
import { expect, API, fail } from '../support/test';
import { http } from '../support/msw';
import { screenSuite, waitForChartsStable, type Screen } from '../support/screens';
import {
  billing,
  companyInst,
  inst,
  instituteMembership,
  interviewAssignments,
  lookups,
  pending,
  profile,
  readiness,
  studentDetail,
  studentsList,
  templates,
  trainerDetail,
  trainers,
} from '../support/fixtures/institute';
import { expectReadinessLegendClear } from '../support/fixtures/institute-checks';

/** The page's own heading (the header also renders an h1 with the page title). */
const heading = (page: Page, name: string | RegExp) => page.locator('main').getByRole('heading', { name }).first();
const shows = (name: string | RegExp) => (page: Page) => expect(heading(page, name)).toBeVisible();
const text = (t: string | RegExp) => (page: Page) => expect(page.locator('main').getByText(t).first()).toBeVisible();
const rowText = (t: string) => (page: Page) => expect(page.locator('main tbody').getByText(t).first()).toBeVisible();

async function selectBatch(page: Page) {
  await expect(heading(page, 'Placement Readiness')).toBeVisible();
  await page.locator('main select').first().selectOption('ba-1');
  await expect(page.locator('main').getByText('Asha Student').first()).toBeVisible();
  await waitForChartsStable(page);
  await expectReadinessLegendClear(page);
}

const screens: Screen[] = [
  // Profile, branches, courses, batches
  { id: 'TC-UI-INST-001', title: 'Institute profile', path: inst('/profile'), role: 'INSTITUTE_OWNER', setup: (app) => void app.api.use(...profile()), ready: text('Sunrise Institute of Technology') },
  {
    id: 'TC-UI-INST-002', title: 'Institute profile edit form', path: inst('/profile'), role: 'INSTITUTE_OWNER', setup: (app) => void app.api.use(...profile()),
    ready: async (page) => {
      await text('Sunrise Institute of Technology')(page);
      await page.locator('main').getByRole('button', { name: /Edit/ }).click();
      await expect(page.locator('main').getByRole('button', { name: 'Save Changes' })).toBeVisible();
    },
  },
  { id: 'TC-UI-INST-003', title: 'Branches list', path: inst('/branches'), role: 'INSTITUTE_OWNER', setup: (app) => void app.api.use(...lookups()), ready: text('Nagpur Centre') },
  { id: 'TC-UI-INST-004', title: 'Courses list', path: inst('/courses'), role: 'INSTITUTE_OWNER', setup: (app) => void app.api.use(...lookups()), ready: text('Data Analytics') },
  { id: 'TC-UI-INST-005', title: 'Batches list', path: inst('/batches'), role: 'INSTITUTE_OWNER', setup: (app) => void app.api.use(...lookups()), ready: text('DA Evening') },

  // Students
  { id: 'TC-UI-INST-006', title: 'Students list', path: inst('/students'), role: 'INSTITUTE_OWNER', visual: true, setup: (app) => void app.api.use(...studentsList()), ready: text('Ravi Kumar') },
  { id: 'TC-UI-INST-007', title: 'Students list empty', path: inst('/students'), role: 'INSTITUTE_OWNER', setup: (app) => void app.api.use(...studentsList([])), ready: text('No students match these filters.') },
  {
    id: 'TC-UI-INST-008', title: 'Students list load error', path: inst('/students'), role: 'INSTITUTE_OWNER',
    setup: (app) => void app.api.use(...lookups(), http.get(`${API}/organizations/:id/students`, () => fail(500, 'Student service unavailable'))),
    ready: shows("Couldn't load students"),
  },
  {
    id: 'TC-UI-INST-009', title: 'Students list loading', path: inst('/students'), role: 'INSTITUTE_OWNER', settle: false,
    setup: (app) => void app.api.use(...lookups(), pending('get', '/organizations/:id/students')),
    ready: async (page) => {
      await expect(heading(page, 'Students')).toBeVisible();
      await expect(page.locator('main .animate-spin').first()).toBeVisible();
    },
  },
  {
    id: 'TC-UI-INST-010', title: 'Students import dialog', path: inst('/students'), role: 'INSTITUTE_OWNER', setup: (app) => void app.api.use(...studentsList()), focusTabs: 6,
    ready: async (page) => {
      await text('Ravi Kumar')(page);
      await page.getByRole('button', { name: /Import File/ }).click();
      await expect(page.getByRole('heading', { name: 'Import Trainers & Students' })).toBeVisible();
    },
  },
  {
    id: 'TC-UI-INST-011', title: 'Student detail', path: inst('/students/st-1'), role: 'INSTITUTE_OWNER', visual: true, setup: (app) => void app.api.use(...studentDetail()),
    ready: shows(/Asha Student/),
  },
  {
    id: 'TC-UI-INST-012', title: 'Student detail not found', path: inst('/students/st-missing'), role: 'INSTITUTE_OWNER',
    setup: (app) => void app.api.use(...lookups(), http.get(`${API}/organizations/:id/students/:studentId`, () => fail(404, 'Student not found'))),
    ready: shows("Couldn't load student"),
  },

  // Trainers
  { id: 'TC-UI-INST-013', title: 'Trainers list with invitations', path: inst('/trainers'), role: 'INSTITUTE_OWNER', visual: true, setup: (app) => void app.api.use(...trainers()), ready: text('late.trainer@qa.example.com') },
  {
    id: 'TC-UI-INST-014', title: 'Invite trainer dialog', path: inst('/trainers'), role: 'INSTITUTE_OWNER', setup: (app) => void app.api.use(...trainers()), focusTabs: 6,
    ready: async (page) => {
      await text('late.trainer@qa.example.com')(page);
      await page.locator('main').getByRole('button', { name: /Invite Trainer/ }).click();
      await expect(page.getByRole('heading', { name: 'Invite Trainer', level: 2 })).toBeVisible();
    },
  },
  { id: 'TC-UI-INST-015', title: 'Trainers list empty', path: inst('/trainers'), role: 'INSTITUTE_OWNER', setup: (app) => void app.api.use(...trainers([])), ready: text('No trainers match these filters.') },
  {
    id: 'TC-UI-INST-016', title: 'Trainers list load error', path: inst('/trainers'), role: 'INSTITUTE_OWNER',
    setup: (app) => void app.api.use(...trainers()).use(http.get(`${API}/organizations/:id/trainers`, () => fail(500, 'Trainer service down'))),
    ready: shows("Couldn't load trainers"),
  },
  { id: 'TC-UI-INST-017', title: 'Trainer detail', path: inst('/trainers/mem-tr-1'), role: 'INSTITUTE_OWNER', setup: (app) => void app.api.use(...trainerDetail()), ready: shows('Tara Trainer') },

  // Templates
  { id: 'TC-UI-INST-018', title: 'Interview templates', path: inst('/templates'), role: 'INSTITUTE_OWNER', setup: (app) => void app.api.use(...templates()), ready: rowText('Analytics Screen') },
  { id: 'TC-UI-INST-019', title: 'Interview templates empty', path: inst('/templates'), role: 'INSTITUTE_OWNER', setup: (app) => void app.api.use(...templates([])), ready: shows('Interview Templates') },

  // Interview assignments
  { id: 'TC-UI-INST-020', title: 'Interview assignments', path: inst('/interview-assignments'), role: 'INSTITUTE_OWNER', visual: true, setup: (app) => void app.api.use(...interviewAssignments()), ready: rowText('Analytics Screen') },
  {
    id: 'TC-UI-INST-021', title: 'Assign interview panel', path: inst('/interview-assignments'), role: 'INSTITUTE_OWNER', setup: (app) => void app.api.use(...interviewAssignments()),
    ready: async (page) => {
      await rowText('Analytics Screen')(page);
      await page.locator('main').getByRole('button', { name: 'Assign Interview' }).click();
      await expect(page.locator('main form').first()).toBeVisible();
    },
  },
  { id: 'TC-UI-INST-022', title: 'Interview assignments empty', path: inst('/interview-assignments'), role: 'INSTITUTE_OWNER', setup: (app) => void app.api.use(...interviewAssignments([])), ready: text('No interview assignments match these filters.') },

  // Readiness
  { id: 'TC-UI-INST-023', title: 'Placement readiness (no batch selected)', path: inst('/readiness'), role: 'INSTITUTE_OWNER', setup: (app) => void app.api.use(...readiness()), ready: shows('Select a batch to get started') },
  { id: 'TC-UI-INST-024', title: 'Placement readiness for a batch', path: inst('/readiness'), role: 'INSTITUTE_OWNER', visual: true, setup: (app) => void app.api.use(...readiness()), ready: selectBatch },
  {
    id: 'TC-UI-INST-025', title: 'Placement readiness load error', path: inst('/readiness'), role: 'INSTITUTE_OWNER', setup: (app) => void app.api.use(...readiness(null)),
    ready: async (page) => {
      await expect(heading(page, 'Placement Readiness')).toBeVisible();
      await page.locator('main select').first().selectOption('ba-1');
      await expect(heading(page, "Couldn't load readiness")).toBeVisible();
    },
  },

  // Billing
  { id: 'TC-UI-INST-026', title: 'Billing and credits', path: inst('/billing'), role: 'INSTITUTE_OWNER', setup: (app) => void app.api.use(...billing()), ready: text('Starter plan purchase') },

  // Restricted views
  { id: 'TC-UI-INST-027', title: 'Trainers as a trainer (no invite controls)', path: inst('/trainers'), role: 'TRAINER', setup: (app) => void app.api.use(...trainers()), ready: text('Tara Trainer') },
  { id: 'TC-UI-INST-028', title: 'Billing as a trainer (read-only)', path: inst('/billing'), role: 'TRAINER', setup: (app) => void app.api.use(...billing()), ready: text('Starter plan purchase') },
  { id: 'TC-UI-INST-029', title: 'Interview assignments as a trainer', path: inst('/interview-assignments'), role: 'TRAINER', setup: (app) => void app.api.use(...interviewAssignments()), ready: (page) => expect(page.locator('main h1, main h2').first()).toBeVisible() },
  {
    id: 'TC-UI-INST-030', title: 'Trainers as an institute member (no access)', path: inst('/trainers'), role: 'ORG_MEMBER',
    setup: (app) => void app.api.use(...trainers(), ...instituteMembership('member')),
    ready: shows('No access'),
  },
  { id: 'TC-UI-INST-031', title: 'Students on a company organization (not available)', path: companyInst('/students'), role: 'COMPANY_OWNER', ready: text('Students are only available for institute organizations.') },
  { id: 'TC-UI-INST-032', title: 'Readiness on a company organization (not available)', path: companyInst('/readiness'), role: 'COMPANY_OWNER', ready: text('Placement readiness is only available for institute organizations.') },
];

screenSuite('Institute management', screens);
