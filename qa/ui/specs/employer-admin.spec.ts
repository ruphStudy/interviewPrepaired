/**
 * QA Phase 4 (workstream C): employer administration screens (M09 company profile, M14 billing, M08
 * recruiters) and the restricted and disabled views: an organization member and a recruiter (controls
 * hidden, disabled or "No access"), and an archived company where every write action is disabled.
 */
import type { Page } from '@playwright/test';
import { screenSuite, waitForChartsStable } from '../support/screens';
import { expect, type App } from '../support/test';
import type { HttpHandler } from '../support/msw';
import {
  API,
  EMP,
  NO_SUB,
  archivedCompany,
  billing,
  candidateDetail,
  candidatesList,
  companyProfile,
  fail,
  http,
  jobDetail,
  jobsList,
  recruiters,
} from '../support/fixtures/employer';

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
const titleAnd = (h1: string | RegExp, text: string | RegExp) => async (page: Page) => {
  await title(h1)(page);
  await shows(text)(page);
};
const ARCHIVED_NOTICE = /archived/i;

screenSuite('Employer administration, restricted and archived screens', [
  // --- Company profile ----------------------------------------------------
  { id: 'TC-UI-EMP-050', title: 'Employer company profile', path: `${EMP}/profile`, role: 'COMPANY_OWNER', setup: using(companyProfile()), ready: title('Employer Profile') },
  {
    id: 'TC-UI-EMP-051',
    title: 'Employer company profile error',
    path: `${EMP}/profile`,
    role: 'COMPANY_OWNER',
    setup: using(http.get(`${API}/organizations/:organizationId/company-profile`, () => fail(500, 'Profile service unavailable'))),
    ready: shows('Profile service unavailable'),
  },
  // --- Recruiters ---------------------------------------------------------
  {
    id: 'TC-UI-EMP-052',
    title: 'Employer recruiters',
    path: `${EMP}/recruiters`,
    role: 'COMPANY_OWNER',
    visual: true,
    setup: using(...recruiters()),
    ready: titleAnd('Recruiters', 'Riya Recruiter'),
  },
  {
    id: 'TC-UI-EMP-053',
    title: 'Employer invite recruiter dialog',
    path: `${EMP}/recruiters`,
    role: 'COMPANY_OWNER',
    setup: using(...recruiters()),
    ready: async (page) => {
      await titleAnd('Recruiters', 'Riya Recruiter')(page);
      await main(page).getByRole('button', { name: /Invite Recruiter/ }).first().click();
      await expect(page.getByRole('heading', { name: 'Invite Recruiter' })).toBeVisible();
    },
  },
  { id: 'TC-UI-EMP-054', title: 'Employer recruiters empty', path: `${EMP}/recruiters`, role: 'COMPANY_OWNER', setup: using(...recruiters([], [])), ready: title('Recruiters') },
  {
    id: 'TC-UI-EMP-055',
    title: 'Employer recruiters error',
    path: `${EMP}/recruiters`,
    role: 'COMPANY_OWNER',
    setup: using(http.get(`${API}/organizations/:organizationId/recruiters`, () => fail(500, 'Recruiter service unavailable')), ...recruiters([], [])),
    ready: shows("Couldn't load recruiters"),
  },
  // --- Billing (M14) ------------------------------------------------------
  {
    id: 'TC-UI-EMP-056',
    title: 'Employer billing with active plan',
    path: `${EMP}/billing`,
    role: 'COMPANY_OWNER',
    visual: true,
    setup: using(...billing()),
    ready: titleAnd('Billing & Subscription', 'Purchase History'),
  },
  {
    id: 'TC-UI-EMP-057',
    title: 'Employer billing without subscription',
    path: `${EMP}/billing`,
    role: 'COMPANY_OWNER',
    setup: using(...billing({ status: NO_SUB, orders: [] })),
    ready: titleAnd('Billing & Subscription', /No active subscription/),
  },
  { id: 'TC-UI-EMP-058', title: 'Employer billing error', path: `${EMP}/billing`, role: 'COMPANY_OWNER', setup: using(...billing({ failing: true })), ready: shows('Plans unavailable') },
  // --- Restricted roles ---------------------------------------------------
  { id: 'TC-UI-EMP-059', title: 'Employer jobs read-only for member', path: `${EMP}/jobs`, role: 'ORG_MEMBER', setup: using(jobsList()), ready: titleAnd('Jobs', 'Senior Backend Engineer') },
  { id: 'TC-UI-EMP-060', title: 'Employer candidates no access for member', path: `${EMP}/candidates`, role: 'ORG_MEMBER', setup: using(candidatesList()), ready: shows("You don't have permission to view candidates.") },
  {
    id: 'TC-UI-EMP-061',
    title: 'Employer job detail for recruiter',
    path: `${EMP}/jobs/job-1`,
    role: 'RECRUITER',
    setup: using(...jobDetail()),
    ready: async (page) => {
      await title('Senior Backend Engineer')(page);
      await waitForChartsStable(page);
    },
  },
  { id: 'TC-UI-EMP-062', title: 'Employer recruiters read-only for recruiter', path: `${EMP}/recruiters`, role: 'RECRUITER', setup: using(...recruiters()), ready: titleAnd('Recruiters', 'Riya Recruiter') },
  { id: 'TC-UI-EMP-063', title: 'Employer billing read-only for recruiter', path: `${EMP}/billing`, role: 'RECRUITER', setup: using(...billing()), ready: titleAnd('Billing & Subscription', 'Purchase History') },
  // --- Archived company ---------------------------------------------------
  { id: 'TC-UI-EMP-064', title: 'Employer jobs in archived company', path: `${EMP}/jobs`, role: 'COMPANY_OWNER', setup: using(...archivedCompany(), jobsList()), ready: titleAnd('Jobs', ARCHIVED_NOTICE) },
  {
    id: 'TC-UI-EMP-065',
    title: 'Employer job detail in archived company',
    path: `${EMP}/jobs/job-1`,
    role: 'COMPANY_OWNER',
    setup: using(...archivedCompany(), ...jobDetail()),
    ready: async (page) => {
      await titleAnd('Senior Backend Engineer', ARCHIVED_NOTICE)(page);
      await waitForChartsStable(page);
    },
  },
  { id: 'TC-UI-EMP-066', title: 'Employer candidates in archived company', path: `${EMP}/candidates`, role: 'COMPANY_OWNER', setup: using(...archivedCompany(), candidatesList()), ready: titleAnd('Candidates', ARCHIVED_NOTICE) },
  { id: 'TC-UI-EMP-067', title: 'Employer candidate detail in archived company', path: `${EMP}/candidates/cand-1`, role: 'COMPANY_OWNER', setup: using(...archivedCompany(), ...candidateDetail()), ready: titleAnd('Kabir Mehta', ARCHIVED_NOTICE) },
  { id: 'TC-UI-EMP-068', title: 'Employer profile in archived company', path: `${EMP}/profile`, role: 'COMPANY_OWNER', setup: using(...archivedCompany(), companyProfile(undefined, 'archived')), ready: titleAnd('Employer Profile', ARCHIVED_NOTICE) },
  { id: 'TC-UI-EMP-069', title: 'Employer recruiters in archived company', path: `${EMP}/recruiters`, role: 'COMPANY_OWNER', setup: using(...archivedCompany(), ...recruiters()), ready: titleAnd('Recruiters', 'Riya Recruiter') },
  // --- Not available / unauthorized -------------------------------------
  { id: 'TC-UI-EMP-070', title: 'Employer jobs not available for institute', path: '/organizations/org-institute/employer/jobs', role: 'INSTITUTE_OWNER', ready: shows('Not available') },
  { id: 'TC-UI-EMP-071', title: 'Employer jobs for inaccessible organization', path: '/organizations/org-other/employer/jobs', role: 'COMPANY_OWNER', setup: using(jobsList()), ready: shows("Couldn't load organization") },
]);
