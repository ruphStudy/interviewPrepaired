/**
 * QA Phase 4 (workstream A): individual practice screens (M02) as INDIVIDUAL_USER — dashboard, interview
 * setup, interview history and the interview report, with their loading, empty, error and disabled states.
 */
import type { Page } from '@playwright/test';
import { http } from '../support/msw';
import { test, expect, API, fail } from '../support/test';
import { roomHandlers } from '../support/fixtures/interview';
import { screenSuite, waitForChartsStable } from '../support/screens';
import { individualHandlers, emptyHistory, hang, failing, unverifiedUser, REPORT_ID, accountHandlers, EMPTY_STATS, use } from '../support/fixtures/individual';

/** Page headings live in <main>; the shared header repeats the page title as its own h1. */
const heading = (page: Page, name: string | RegExp, level?: number) =>
  expect(page.locator('main').getByRole('heading', { name, level }).first()).toBeVisible();
const text = (page: Page, value: string | RegExp) => expect(page.locator('main').getByText(value).first()).toBeVisible();

screenSuite('Individual practice: dashboard, setup, history and report', [
  // Dashboard
  {
    id: 'TC-UI-IND-001',
    title: 'Dashboard',
    path: '/dashboard',
    role: 'INDIVIDUAL_USER',
    visual: true,
    setup: use(...individualHandlers()),
    ready: async (page) => {
      await heading(page, 'Welcome back, Indu', 1);
      await text(page, 'System Design');
    },
  },
  {
    id: 'TC-UI-IND-002',
    title: 'Dashboard with unverified email banner',
    path: '/dashboard',
    role: 'INDIVIDUAL_USER',
    visual: true,
    setup: use(...individualHandlers(), unverifiedUser()),
    ready: async (page) => {
      await heading(page, 'Welcome back, Indu', 1);
      await expect(page.getByText('Please verify your email to unlock all EnterSkill features.')).toBeVisible();
    },
  },
  {
    id: 'TC-UI-IND-003',
    title: 'Dashboard empty (new user)',
    path: '/dashboard',
    role: 'INDIVIDUAL_USER',
    setup: use(...individualHandlers({ interviews: [], stats: EMPTY_STATS, plan: 'FREE', balance: 1 })),
    ready: async (page) => {
      await heading(page, 'Welcome back, Indu', 1);
      await text(page, 'No interviews yet');
    },
  },
  {
    id: 'TC-UI-IND-004',
    title: 'Dashboard loading',
    path: '/dashboard',
    role: 'INDIVIDUAL_USER',
    settle: false,
    setup: use(...individualHandlers(), hang('/interview/history'), hang('/interview/stats')),
    ready: (page) => heading(page, 'Welcome back, Indu', 1),
  },
  {
    id: 'TC-UI-IND-005',
    title: 'Dashboard activity error',
    path: '/dashboard',
    role: 'INDIVIDUAL_USER',
    setup: use(...individualHandlers(), failing('/interview/stats', 500, 'Stats temporarily unavailable')),
    ready: async (page) => {
      await heading(page, 'Welcome back, Indu', 1);
      await text(page, 'Stats temporarily unavailable');
    },
  },

  // Interview setup
  {
    id: 'TC-UI-IND-006',
    title: 'Interview setup (start disabled until complete)',
    path: '/setup',
    role: 'INDIVIDUAL_USER',
    visual: true,
    setup: use(...accountHandlers()),
    ready: async (page) => {
      await heading(page, 'Set up your mock interview', 1);
      await expect(page.locator('main button[type="submit"]')).toBeDisabled();
    },
  },
  {
    id: 'TC-UI-IND-007',
    title: 'Interview setup upload-questions mode',
    path: '/setup',
    role: 'INDIVIDUAL_USER',
    setup: use(...accountHandlers()),
    ready: async (page) => {
      await heading(page, 'Set up your mock interview', 1);
      await page.getByRole('button', { name: /Practice From My Questions/ }).click();
      await expect(page.locator('#uploadFile')).toBeAttached();
    },
  },
  {
    id: 'TC-UI-IND-008',
    title: 'Interview setup out of credits',
    path: '/setup',
    role: 'INDIVIDUAL_USER',
    setup: use(
        ...accountHandlers({ plan: 'FREE', balance: 0 }),
        http.post(`${API}/interview/start`, () => fail(402, 'You have no interview credits left.', 'INSUFFICIENT_INTERVIEW_CREDITS'))
      ),
    ready: async (page) => {
      await heading(page, 'Set up your mock interview', 1);
      await page.locator('#topic').selectOption({ index: 1 });
      await page.locator('#difficulty').selectOption({ index: 1 });
      await page.locator('#experienceYears').fill('3');
      await page.locator('main button[type="submit"]').click();
      await text(page, /credits/i);
      await expect(page.locator('main button[type="submit"]')).toBeEnabled();
    },
  },

  // History
  {
    id: 'TC-UI-IND-009',
    title: 'Interview history',
    path: '/history',
    role: 'INDIVIDUAL_USER',
    visual: true,
    setup: use(...individualHandlers()),
    ready: async (page) => {
      await heading(page, 'Interview History', 1);
      await text(page, 'Data Structures and Algorithms');
    },
  },
  {
    id: 'TC-UI-IND-010',
    title: 'Interview history empty',
    path: '/history',
    role: 'INDIVIDUAL_USER',
    setup: use(...individualHandlers(), ...emptyHistory()),
    ready: async (page) => {
      await heading(page, 'Interview History', 1);
      await text(page, 'No interviews yet');
    },
  },
  {
    id: 'TC-UI-IND-011',
    title: 'Interview history error',
    path: '/history',
    role: 'INDIVIDUAL_USER',
    setup: use(...individualHandlers(), failing('/interview/history', 500, 'Interview history is temporarily unavailable.')),
    ready: async (page) => {
      await heading(page, 'Interview History', 1);
      await text(page, 'Interview history is temporarily unavailable.');
    },
  },
  {
    id: 'TC-UI-IND-012',
    title: 'Interview history loading',
    path: '/history',
    role: 'INDIVIDUAL_USER',
    settle: false,
    setup: use(...individualHandlers(), hang('/interview/history')),
    ready: (page) => heading(page, 'Interview History', 1),
  },

  // Report
  {
    id: 'TC-UI-IND-013',
    title: 'Interview report overview',
    path: `/report/${REPORT_ID}`,
    role: 'INDIVIDUAL_USER',
    visual: true,
    setup: use(...individualHandlers()),
    ready: async (page) => {
      await heading(page, /System Design/, 1);
      await heading(page, 'Scores by skill');
      await waitForChartsStable(page);
    },
  },
  {
    id: 'TC-UI-IND-014',
    title: 'Interview report question details',
    path: `/report/${REPORT_ID}`,
    role: 'INDIVIDUAL_USER',
    setup: use(...individualHandlers()),
    ready: async (page) => {
      await heading(page, /System Design/, 1);
      await page.locator('main button.tab').nth(1).click();
      await text(page, 'How would you design a URL shortener?');
    },
  },
  {
    id: 'TC-UI-IND-015',
    title: 'Interview report progress history',
    path: `/report/${REPORT_ID}`,
    role: 'INDIVIDUAL_USER',
    setup: use(...individualHandlers()),
    ready: async (page) => {
      await heading(page, /System Design/, 1);
      await page.locator('main button.tab').nth(2).click();
      await expect(page.locator('.recharts-wrapper').first()).toBeVisible();
      await waitForChartsStable(page);
    },
  },
  {
    id: 'TC-UI-IND-016',
    title: 'Interview report not found',
    path: '/report/does-not-exist',
    role: 'INDIVIDUAL_USER',
    setup: use(...individualHandlers(), failing('/interview/report/:id', 404, 'Interview not found')),
    ready: async (page) => {
      await heading(page, 'Error Loading Report');
      await text(page, 'Interview not found');
    },
  },
  {
    id: 'TC-UI-IND-017',
    title: 'Interview report loading',
    path: `/report/${REPORT_ID}`,
    role: 'INDIVIDUAL_USER',
    settle: false,
    setup: use(...individualHandlers(), hang('/interview/report/:id')),
    ready: (page) => text(page, 'Preparing your report...'),
  },
]);

/**
 * TC-UI-IND-039: every individual-user page exposes exactly one main landmark (QA-BL-192). The shared
 * shell provides <main>; a page that adds its own nests a second one, which screen-reader landmark
 * navigation reports twice. axe's landmark rules are best-practice (not WCAG-tagged), so this is
 * checked here directly. Runs in the three @visual projects.
 */
const SIGNED_IN_PAGES = ['/dashboard', '/setup', '/history', `/report/${REPORT_ID}`, '/pricing', '/account', '/account/credits', '/billing/history', '/billing/orders/ord-1/receipt', '/profile', '/settings', '/interview/665f1c2a9b1e8a0012345679'];

test.describe('Individual pages: landmarks', () => {
  test('[TC-UI-IND-039] each individual page has exactly one main landmark @visual', async ({ app, page }) => {
    app.api.use(...[...individualHandlers(), ...roomHandlers()].reverse());
    for (const path of SIGNED_IN_PAGES) {
      await app.open(path, { role: 'INDIVIDUAL_USER' });
      await expect(page.locator('h1').first()).toBeVisible();
      await expect.soft(page.getByRole('main'), `${path} has one main landmark`).toHaveCount(1);
    }
    expect(app.api.unhandled).toEqual([]);
  });
});
