/**
 * QA Phase 4: candidate portal (M16) — per-employer assessment blocks, the history panel, and the empty,
 * error, loading and email-verification-required states, as a signed-in candidate.
 */
import type { Page } from '@playwright/test';
import { http } from '../support/msw';
import { screenSuite } from '../support/screens';
import { API, expect, fail, ok, type App } from '../support/test';
import { USERS } from '../../../frontend/src/test/fakeBackend';
import { candidatePortalHandlers, hang } from '../support/fixtures/organization';

const PATH = '/candidate-portal';
const main = (page: Page) => page.locator('main').last();
const use = (...handlers: Parameters<App['api']['use']>) => (app: App) => void app.api.use(...handlers);
const portalReady = async (page: Page) => {
  await expect(main(page).getByRole('heading', { level: 1, name: 'Candidate Portal' })).toBeVisible();
  await expect(main(page).getByRole('heading', { level: 2, name: 'Acme Hiring' })).toBeVisible();
  await expect(main(page).getByText('Backend Engineer')).toBeVisible();
};

screenSuite('Candidate portal', [
  {
    id: 'TC-UI-CAND-001',
    title: 'Candidate portal assessments',
    path: PATH,
    role: 'CANDIDATE',
    visual: true,
    focusTabs: 16,
    setup: use(...candidatePortalHandlers()),
    ready: portalReady,
  },
  {
    id: 'TC-UI-CAND-002',
    title: 'Candidate portal history open',
    path: PATH,
    role: 'CANDIDATE',
    setup: use(...candidatePortalHandlers()),
    ready: async (page) => {
      await portalReady(page);
      await main(page).getByRole('button', { name: /Assessment History/ }).click();
      await expect(main(page).getByText('Data Engineer')).toBeVisible();
    },
  },
  {
    id: 'TC-UI-CAND-003',
    title: 'Candidate portal history empty',
    path: PATH,
    role: 'CANDIDATE',
    setup: use(...candidatePortalHandlers(undefined, false)),
    ready: async (page) => {
      await portalReady(page);
      await main(page).getByRole('button', { name: /Assessment History/ }).click();
      await expect(main(page).getByText('No completed or closed assessments yet.')).toBeVisible();
    },
  },
  {
    id: 'TC-UI-CAND-004',
    title: 'Candidate portal empty',
    path: PATH,
    role: 'CANDIDATE',
    setup: use(...candidatePortalHandlers([])),
    ready: (page) => expect(main(page).getByRole('heading', { name: 'No assessments yet' })).toBeVisible(),
  },
  {
    id: 'TC-UI-CAND-005',
    title: 'Candidate portal load error',
    path: PATH,
    role: 'CANDIDATE',
    setup: use(http.get(`${API}/candidate-portal/dashboard`, () => fail(500, 'Candidate service unavailable'))),
    ready: async (page) => {
      await expect(main(page).getByRole('heading', { name: "Couldn't load your dashboard" })).toBeVisible();
      await expect(main(page).getByText('Candidate service unavailable')).toBeVisible();
    },
  },
  {
    id: 'TC-UI-CAND-006',
    title: 'Candidate portal loading',
    path: PATH,
    role: 'CANDIDATE',
    settle: false,
    setup: use(hang('get', '/candidate-portal/dashboard')),
    ready: (page) => expect(main(page).getByText('Loading your assessments...')).toBeVisible(),
  },
  {
    id: 'TC-UI-CAND-007',
    title: 'Candidate portal email verification required',
    path: PATH,
    role: 'CANDIDATE',
    setup: use(http.get(`${API}/auth/me`, () => ok({ ...USERS.candidate, isVerified: false })), ...candidatePortalHandlers()),
    ready: (page) => expect(main(page).getByRole('heading', { name: 'Verify your email to see your assessments' })).toBeVisible(),
  },
]);
