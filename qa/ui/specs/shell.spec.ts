/**
 * QA Phase 4: application shell, navigation, theme persistence, branding and access screens.
 * Shared by every signed-in page: header, sidebar, mobile navigation drawer, profile menu, the
 * initial-auth and session-error screens, and the redirects / error screens for routes a user may not open.
 */
import type { Page } from '@playwright/test';
import { test, expect, API, ok, fail } from '../support/test';
import { http, delay } from '../support/msw';
import { screenSuite } from '../support/screens';
import { expectAccessible, focusIssues, layoutIssues } from '../support/checks';

const CREATE_ORG = '/organizations/new';

async function shellReady(page: Page) {
  await expect(page.locator('main').getByRole('heading', { name: 'Create Organization' })).toBeVisible();
}

async function openNavigation(page: Page) {
  await shellReady(page);
  const menu = page.getByRole('button', { name: 'Open menu' });
  if (await menu.isVisible()) {
    await menu.click();
    await expect(page.getByRole('button', { name: 'Close menu' }).first()).toBeVisible();
  } else {
    await expect(page.getByRole('navigation').first()).toBeVisible();
  }
}

async function openProfileMenu(page: Page) {
  await shellReady(page);
  await page.locator('header').getByRole('button').last().click();
  await expect(page.getByRole('button', { name: /Dark Mode|Light Mode/ })).toBeVisible();
}

screenSuite('Application shell', [
  { id: 'TC-UI-SHELL-001', title: 'Signed-in shell (individual user)', path: CREATE_ORG, role: 'INDIVIDUAL_USER', visual: true, ready: shellReady },
  { id: 'TC-UI-SHELL-002', title: 'Signed-in shell with organization navigation', path: CREATE_ORG, role: 'COMPANY_OWNER', visual: true, ready: shellReady },
  { id: 'TC-UI-SHELL-003', title: 'Navigation drawer open', path: CREATE_ORG, role: 'INSTITUTE_OWNER', visual: true, ready: openNavigation, focusTabs: 6 },
  { id: 'TC-UI-SHELL-004', title: 'Profile menu open', path: CREATE_ORG, role: 'SUPER_ADMIN', visual: true, ready: openProfileMenu, focusTabs: 4 },
  {
    id: 'TC-UI-SHELL-005',
    title: 'Session could not be verified',
    path: '/dashboard',
    role: 'INDIVIDUAL_USER',
    visual: true,
    setup: (app) => void app.api.use(http.get(`${API}/auth/me`, () => fail(503, 'The service is temporarily unavailable. Please try again.'))),
    ready: (page) => expect(page.getByRole('heading', { name: "We couldn't verify your session" })).toBeVisible(),
  },
  {
    id: 'TC-UI-SHELL-006',
    title: 'Initial sign-in check loading',
    path: '/dashboard',
    role: 'INDIVIDUAL_USER',
    visual: true,
    settle: false,
    setup: (app) => void app.api.use(http.get(`${API}/auth/me`, async () => { await delay('infinite'); return ok({}); })),
    ready: (page) => expect(page.getByRole('status')).toContainText('Loading'),
  },
]);

screenSuite('Access screens', [
  {
    id: 'TC-UI-ACCESS-001',
    title: 'Guest opening a signed-in page lands on sign-in',
    path: '/dashboard',
    role: 'GUEST',
    ready: async (page) => {
      await expect(page).toHaveURL(/\/login$/);
      await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    },
  },
  {
    id: 'TC-UI-ACCESS-002',
    title: 'Organization the user cannot access',
    path: '/organizations/org-elsewhere/dashboard',
    role: 'COMPANY_OWNER',
    visual: true,
    ready: (page) => expect(page.getByText(/couldn.t load (this )?organization/i).first()).toBeVisible(),
  },
  {
    id: 'TC-UI-ACCESS-003',
    title: 'Not found while signed in',
    path: '/organizations/org-company/no-such-page',
    role: 'COMPANY_OWNER',
    visual: true,
    ready: (page) => expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible(),
  },
]);

test.describe('Access redirects', () => {
  test('[TC-UI-ACCESS-004] a signed-in user who is not a Super Admin is sent away from /admin @visual', async ({ app, page }) => {
    await app.open('/admin', { role: 'INDIVIDUAL_USER', settle: false });
    await expect(page).toHaveURL(/\/setup$/);
    await expect(page.getByText('Admin Panel')).toHaveCount(0);
  });
});

test.describe('Theme persistence', () => {
  test('[TC-UI-THEME-001] the profile-menu toggle switches the theme, stores it and keeps it after a reload @visual', async ({ app, page }) => {
    await app.open(CREATE_ORG, { role: 'INDIVIDUAL_USER', theme: 'light' });
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
    await openProfileMenu(page);
    await page.getByRole('button', { name: 'Dark Mode' }).click();
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe('dark');
    await expect(page.getByRole('button', { name: 'Light Mode' })).toBeVisible();
    await page.reload();
    await app.settle();
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await openProfileMenu(page);
    await page.getByRole('button', { name: 'Light Mode' }).click();
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
    expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe('light');
    await page.reload();
    await app.settle();
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
  });

  test('[TC-UI-THEME-002] a saved dark theme is applied before the app renders (no light flash) @visual', async ({ app, page }) => {
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        (window as unknown as { __qaFirstPaint: unknown }).__qaFirstPaint = {
          dark: document.documentElement.classList.contains('dark'),
          rootEmpty: (document.getElementById('root')?.childElementCount ?? 0) === 0,
        };
      });
    });
    await app.open('/login', { role: 'GUEST', theme: 'dark' });
    const first = await page.evaluate(() => (window as unknown as { __qaFirstPaint: { dark: boolean; rootEmpty: boolean } }).__qaFirstPaint);
    expect(first).toEqual({ dark: true, rootEmpty: true });
    const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(bg).not.toBe('rgb(255, 255, 255)');
  });

  test('[TC-UI-THEME-003] the theme is kept across navigation and does not depend on the session @visual', async ({ app, page }) => {
    await app.open('/login', { role: 'GUEST', theme: 'dark' });
    await page.getByRole('link', { name: 'Sign up' }).click();
    await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await page.goto('/terms');
    await expect(page.getByRole('heading', { name: 'Terms of Service' })).toBeVisible();
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
  });
});

test.describe('Branding', () => {
  const LEGACY = /AI Interview Coach|Interview ?Prepai?red|Powered by OpenAI/i;

  test('[TC-UI-BRAND-001] title, favicon and brand mark say EnterSkill on public and signed-in screens @visual', async ({ app, page, request }) => {
    await app.open('/login', { role: 'GUEST' });
    await expect(page).toHaveTitle('EnterSkill');
    const icon = await page.locator('link[rel="icon"]').getAttribute('href');
    expect(icon).toBe('/favicon.svg');
    const res = await request.get(icon!);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('image/svg+xml');
    await expect(page.getByText('EnterSkill', { exact: false }).filter({ visible: true }).first()).toBeVisible();
    expect(await page.locator('body').innerText()).not.toMatch(LEGACY);
  });

  test('[TC-UI-BRAND-002] the signed-in shell shows the EnterSkill brand and no legacy product name @visual', async ({ app, page }) => {
    await app.open(CREATE_ORG, { role: 'COMPANY_OWNER' });
    await openNavigation(page);
    const brand = page.getByText(/^\s*Enter\s*Skill\s*$/).or(page.getByLabel(/EnterSkill/)).filter({ visible: true });
    await expect(brand.first()).toBeVisible();
    expect(await page.locator('body').innerText()).not.toMatch(LEGACY);
  });
});

test.describe('Keyboard navigation', () => {
  test('[TC-UI-SHELL-007] the closed mobile drawer is out of the tab order, and Escape closes the open drawer @visual', async ({ app, page }, testInfo) => {
    await app.open(CREATE_ORG, { role: 'COMPANY_OWNER' });
    const menu = page.getByRole('button', { name: 'Open menu' });
    test.info().annotations.push({ type: 'viewport', description: testInfo.project.name });
    if (!(await menu.isVisible())) {
      // Desktop: the sidebar is always shown; the drawer is display:none and cannot take focus.
      const issues = await focusIssues(page, 10);
      expect(issues).toEqual([]);
      return;
    }
    const before = await focusIssues(page, 10);
    expect(before, 'closed drawer must not take focus').toEqual([]);
    await menu.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Close menu' }).first()).toBeVisible();
    expect(await layoutIssues(page)).toEqual([]);
    await expectAccessible(page, testInfo);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Close menu' })).toHaveCount(0);
  });
});
