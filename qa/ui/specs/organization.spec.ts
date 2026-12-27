/**
 * QA Phase 4: organization pages (M06) — create, dashboard, profile, members (with the invitation form) and
 * settings, for a company owner and an institute owner where the layout differs, and the restricted views of
 * an organization member (and a recruiter on members) where actions are hidden or disabled.
 */
import type { Page } from '@playwright/test';
import { http } from '../support/msw';
import { screenSuite } from '../support/screens';
import { API, expect, fail, type App } from '../support/test';
import { COMPANY, INSTITUTE } from '../../../frontend/src/test/fakeBackend';
import {
  PROFILED_COMPANY,
  PROFILED_INSTITUTE,
  actAs,
  dashboardFor,
  hang,
  membersHandlers,
  richDashboard,
  settingsHandlers,
} from '../support/fixtures/organization';

const C = COMPANY.id;
const I = INSTITUTE.id;
const main = (page: Page) => page.locator('main').last();
const h1 = (name: string | RegExp) => (page: Page) => expect(main(page).getByRole('heading', { level: 1, name })).toBeVisible();
const use = (...handlers: Parameters<App['api']['use']>) => (app: App) => void app.api.use(...handlers);

// ---------------------------------------------------------------------------
// Create organization
// ---------------------------------------------------------------------------

screenSuite('Create organization', [
  { id: 'TC-UI-ORG-001', title: 'Create organization company form', path: '/organizations/new', role: 'COMPANY_OWNER', ready: h1('Create Organization') },
  {
    id: 'TC-UI-ORG-002',
    title: 'Create organization institute form',
    path: '/organizations/new',
    role: 'INSTITUTE_OWNER',
    ready: async (page) => {
      await h1('Create Organization')(page);
      await main(page).getByRole('button', { name: 'Institute' }).click();
      await expect(main(page).getByLabel(/Institute Kind|Institute type/i)).toBeVisible();
    },
  },
  {
    id: 'TC-UI-ORG-003',
    title: 'Create organization validation errors',
    path: '/organizations/new',
    role: 'COMPANY_OWNER',
    ready: async (page) => {
      await h1('Create Organization')(page);
      await main(page).getByLabel('Contact Email').fill('hr@acme');
      await main(page).getByRole('button', { name: /Create Organization/ }).click();
      await expect(main(page).getByText('Organization name is required')).toBeVisible();
      await expect(main(page).getByText('Enter a valid email address')).toBeVisible();
    },
  },
  {
    id: 'TC-UI-ORG-004',
    title: 'Create organization server error',
    path: '/organizations/new',
    role: 'COMPANY_OWNER',
    setup: use(http.post(`${API}/organizations`, () => fail(409, 'An organization with this name already exists'))),
    ready: async (page) => {
      await h1('Create Organization')(page);
      await main(page).getByLabel(/Organization Name/).fill('Acme Hiring');
      await main(page).getByRole('button', { name: /Create Organization/ }).click();
      await expect(main(page).getByText('An organization with this name already exists')).toBeVisible();
    },
  },
]);

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

screenSuite('Organization dashboard', [
  {
    id: 'TC-UI-ORG-005',
    title: 'Company dashboard owner',
    path: `/organizations/${C}/dashboard`,
    role: 'COMPANY_OWNER',
    visual: true,
    focusTabs: 20,
    setup: use(...actAs(PROFILED_COMPANY, richDashboard(PROFILED_COMPANY, 'owner'))),
    ready: async (page) => {
      await h1('Acme Hiring')(page);
      await expect(main(page).getByRole('heading', { name: 'AI Usage' })).toBeVisible();
      await expect(main(page).getByText('Platform Engineer')).toBeVisible();
    },
  },
  {
    id: 'TC-UI-ORG-006',
    title: 'Institute dashboard owner',
    path: `/organizations/${I}/dashboard`,
    role: 'INSTITUTE_OWNER',
    visual: true,
    focusTabs: 20,
    setup: use(...actAs(PROFILED_INSTITUTE, richDashboard(PROFILED_INSTITUTE, 'owner'))),
    ready: async (page) => {
      await h1('Sunrise Institute')(page);
      await expect(main(page).getByText('Placement drill')).toBeVisible();
    },
  },
  {
    id: 'TC-UI-ORG-007',
    title: 'Company dashboard member restricted',
    path: `/organizations/${C}/dashboard`,
    role: 'ORG_MEMBER',
    setup: use(...actAs(PROFILED_COMPANY, richDashboard(PROFILED_COMPANY, 'member'))),
    ready: async (page) => {
      await h1('Acme Hiring')(page);
      await expect(main(page).getByText('React fundamentals')).toBeVisible();
      await expect(main(page).getByRole('heading', { name: 'Members' })).toHaveCount(0);
      await expect(main(page).getByRole('heading', { name: 'AI Usage' })).toHaveCount(0);
    },
  },
  {
    id: 'TC-UI-ORG-008',
    title: 'Company dashboard archived and empty',
    path: `/organizations/${C}/dashboard`,
    role: 'COMPANY_OWNER',
    setup: use(...actAs({ ...COMPANY, status: 'archived' }, dashboardFor({ ...COMPANY, status: 'archived' }, 'owner'))),
    ready: async (page) => {
      await expect(main(page).getByText('This organization is archived. Data below is read-only.')).toBeVisible();
      await expect(main(page).getByText('No jobs yet.')).toBeVisible();
    },
  },
  {
    id: 'TC-UI-ORG-009',
    title: 'Company dashboard loading',
    path: `/organizations/${C}/dashboard`,
    role: 'COMPANY_OWNER',
    settle: false,
    setup: use(hang('get', `/organizations/${C}/dashboard`)),
    ready: (page) => expect(page.getByText(/^Loading/).first()).toBeVisible(),
  },
  {
    id: 'TC-UI-ORG-010',
    title: 'Organization dashboard unavailable',
    path: `/organizations/${C}/dashboard`,
    role: 'COMPANY_OWNER',
    setup: use(
      http.get(`${API}/organizations/${C}`, () => fail(403, 'You do not have access to this organization')),
      http.get(`${API}/organizations/${C}/dashboard`, () => fail(403, 'You do not have access to this organization'))
    ),
    ready: (page) => expect(page.getByRole('heading', { name: "Couldn't load organization" })).toBeVisible(),
  },
]);

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------

screenSuite('Organization profile', [
  {
    id: 'TC-UI-ORG-011',
    title: 'Company profile owner',
    path: `/organizations/${C}/profile`,
    role: 'COMPANY_OWNER',
    setup: use(...actAs(PROFILED_COMPANY, dashboardFor(PROFILED_COMPANY, 'owner'))),
    ready: async (page) => {
      await h1('Organization Profile')(page);
      await expect(main(page).getByText('hr@acme.qa.example.com')).toBeVisible();
    },
  },
  {
    id: 'TC-UI-ORG-012',
    title: 'Institute profile owner editing',
    path: `/organizations/${I}/profile`,
    role: 'INSTITUTE_OWNER',
    setup: use(...actAs(PROFILED_INSTITUTE, dashboardFor(PROFILED_INSTITUTE, 'owner'))),
    ready: async (page) => {
      await h1('Organization Profile')(page);
      await main(page).getByRole('button', { name: /Edit/ }).click();
      await expect(main(page).getByLabel('Organization Name')).toHaveValue('Sunrise Institute');
    },
  },
  {
    id: 'TC-UI-ORG-013',
    title: 'Company profile member read only',
    path: `/organizations/${C}/profile`,
    role: 'ORG_MEMBER',
    setup: use(...actAs(PROFILED_COMPANY, dashboardFor(PROFILED_COMPANY, 'member'))),
    ready: async (page) => {
      await h1('Organization Profile')(page);
      await expect(main(page).getByText('hr@acme.qa.example.com')).toBeVisible();
      await expect(main(page).getByRole('button', { name: /Edit/ })).toHaveCount(0);
    },
  },
]);

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------

const membersReady = (name: string) => async (page: Page) => {
  await h1('Members')(page);
  await expect(main(page).getByRole('cell', { name: new RegExp(name) })).toBeVisible();
};

screenSuite('Organization members', [
  {
    id: 'TC-UI-ORG-014',
    title: 'Company members owner',
    path: `/organizations/${C}/members`,
    role: 'COMPANY_OWNER',
    visual: true,
    focusTabs: 16,
    setup: use(...membersHandlers(C)),
    ready: membersReady('Riya Recruiter'),
  },
  {
    id: 'TC-UI-ORG-015',
    title: 'Company members invite form',
    path: `/organizations/${C}/members`,
    role: 'COMPANY_OWNER',
    setup: use(...membersHandlers(C)),
    ready: async (page) => {
      await membersReady('Riya Recruiter')(page);
      await main(page).getByRole('button', { name: 'Invite by Email' }).click();
      await expect(main(page).getByLabel('Email')).toBeVisible();
      await expect(main(page).getByRole('cell', { name: /new\.hire@qa\.example\.com/ })).toBeVisible();
    },
  },
  {
    id: 'TC-UI-ORG-016',
    title: 'Institute members owner',
    path: `/organizations/${I}/members`,
    role: 'INSTITUTE_OWNER',
    setup: use(...membersHandlers(I)),
    ready: membersReady('Tara Trainer'),
  },
  {
    id: 'TC-UI-ORG-017',
    title: 'Company invitations empty',
    path: `/organizations/${C}/members`,
    role: 'COMPANY_OWNER',
    setup: use(...membersHandlers(C, undefined, [])),
    ready: async (page) => {
      await membersReady('Riya Recruiter')(page);
      await main(page).getByRole('button', { name: 'Invitations' }).click();
      await expect(main(page).getByText('No invitations yet.')).toBeVisible();
    },
  },
  {
    id: 'TC-UI-ORG-018',
    title: 'Company members recruiter read only',
    path: `/organizations/${C}/members`,
    role: 'RECRUITER',
    setup: use(...membersHandlers(C)),
    ready: async (page) => {
      await membersReady('Riya Recruiter')(page);
      await expect(main(page).getByRole('button', { name: 'Invite by Email' })).toHaveCount(0);
      await expect(main(page).getByRole('table').getByRole('combobox')).toHaveCount(0);
    },
  },
  {
    id: 'TC-UI-ORG-019',
    title: 'Company members no access for member',
    path: `/organizations/${C}/members`,
    role: 'ORG_MEMBER',
    ready: (page) => expect(main(page).getByRole('heading', { name: 'No access' })).toBeVisible(),
  },
  {
    id: 'TC-UI-ORG-020',
    title: 'Company members loading',
    path: `/organizations/${C}/members`,
    role: 'COMPANY_OWNER',
    settle: false,
    setup: use(hang('get', `/organizations/${C}/members`), ...membersHandlers(C)),
    ready: async (page) => {
      await h1('Members')(page);
      await expect(main(page).getByText(/^Loading/).first()).toBeVisible();
    },
  },
  {
    id: 'TC-UI-ORG-021',
    title: 'Company members empty filter result',
    path: `/organizations/${C}/members`,
    role: 'COMPANY_OWNER',
    setup: use(...membersHandlers(C, [])),
    ready: async (page) => {
      await h1('Members')(page);
      await expect(main(page).getByText('No members match these filters.')).toBeVisible();
    },
  },
]);

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

const settingsReady = async (page: Page) => {
  await h1('Organization Settings')(page);
  await expect(main(page).getByLabel(/Timezone/i)).toBeVisible();
};

screenSuite('Organization settings', [
  {
    id: 'TC-UI-ORG-022',
    title: 'Company settings owner',
    path: `/organizations/${C}/settings`,
    role: 'COMPANY_OWNER',
    setup: use(...settingsHandlers(C)),
    ready: async (page) => {
      await settingsReady(page);
      await expect(main(page).getByRole('button', { name: /Save/ })).toBeDisabled();
    },
  },
  {
    id: 'TC-UI-ORG-023',
    title: 'Institute settings owner',
    path: `/organizations/${I}/settings`,
    role: 'INSTITUTE_OWNER',
    setup: use(...settingsHandlers(I)),
    ready: settingsReady,
  },
  {
    id: 'TC-UI-ORG-024',
    title: 'Company settings member disabled',
    path: `/organizations/${C}/settings`,
    role: 'ORG_MEMBER',
    setup: use(...settingsHandlers(C)),
    ready: async (page) => {
      await settingsReady(page);
      await expect(main(page).getByText("You don't have permission to change these settings. Showing current values.")).toBeVisible();
      await expect(main(page).getByLabel(/Timezone/i)).toBeDisabled();
    },
  },
  {
    id: 'TC-UI-ORG-025',
    title: 'Company settings load error',
    path: `/organizations/${C}/settings`,
    role: 'COMPANY_OWNER',
    setup: use(http.get(`${API}/organizations/${C}/settings`, () => fail(500, 'Settings store offline'))),
    ready: async (page) => {
      await h1('Organization Settings')(page);
      await expect(main(page).getByText("Couldn't load settings")).toBeVisible();
    },
  },
]);

