/**
 * QA Phase 4 (workstream A): profile (M01) and settings, security and privacy (M01, M05) as INDIVIDUAL_USER,
 * including the unverified-email, privacy-error and delete-account confirmation states.
 */
import type { Page } from '@playwright/test';
import { expect } from '../support/test';
import { screenSuite } from '../support/screens';
import { privacyHandlers, failing, unverifiedUser, use } from '../support/fixtures/individual';

const heading = (page: Page, name: string | RegExp, level?: number) =>
  expect(page.locator('main').getByRole('heading', { name, level }).first()).toBeVisible();
const text = (page: Page, value: string | RegExp) => expect(page.locator('main').getByText(value).first()).toBeVisible();

const settingsReady = async (page: Page) => {
  await heading(page, 'Settings', 1);
  await heading(page, 'Privacy', 3);
};

screenSuite('Individual account: profile and settings', [
  {
    id: 'TC-UI-IND-034',
    title: 'Profile',
    path: '/profile',
    role: 'INDIVIDUAL_USER',
    ready: async (page) => {
      await heading(page, 'Profile', 1);
      await text(page, 'individual@qa.example.com');
    },
  },
  {
    id: 'TC-UI-IND-035',
    title: 'Settings',
    path: '/settings',
    role: 'INDIVIDUAL_USER',
    visual: true,
    setup: use(...privacyHandlers()),
    ready: async (page) => {
      await settingsReady(page);
      await text(page, 'Verified');
    },
  },
  {
    id: 'TC-UI-IND-036',
    title: 'Settings with unverified email',
    path: '/settings',
    role: 'INDIVIDUAL_USER',
    setup: use(...privacyHandlers(), unverifiedUser()),
    ready: async (page) => {
      await settingsReady(page);
      await text(page, 'Not verified');
    },
  },
  {
    id: 'TC-UI-IND-037',
    title: 'Settings privacy data error',
    path: '/settings',
    role: 'INDIVIDUAL_USER',
    setup: use(...privacyHandlers(), failing('/privacy/consent', 500, 'down')),
    ready: async (page) => {
      await settingsReady(page);
      await text(page, 'Failed to load privacy information');
    },
  },
  {
    id: 'TC-UI-IND-038',
    title: 'Settings delete-account confirmation',
    path: '/settings',
    role: 'INDIVIDUAL_USER',
    setup: use(...privacyHandlers()),
    ready: async (page) => {
      await settingsReady(page);
      const open = page.getByRole('button', { name: 'Delete My Account' });
      if (await open.isVisible()) await open.click();
      await expect(page.locator('#settings-delete-password')).toBeVisible();
      // Confirm stays disabled until DELETE is typed (disabled state).
      await expect(page.locator('main form').filter({ has: page.locator('#settings-delete-password') }).locator('button[type="submit"]')).toBeDisabled();
    },
  },
]);
