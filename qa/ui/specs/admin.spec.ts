/**
 * QA Phase 4: Super Admin screens (M17) — every AdminDashboard tab, its loading, empty and error states,
 * and the Organizations provisioning page with the Manage panel (owner access, contracts, manual payments).
 */
import type { Page } from '@playwright/test';
import { screenSuite, waitForChartsStable } from '../support/screens';
import { expect, type App } from '../support/test';
import {
  adminDashboardHandlers,
  emptyList,
  failing,
  hang,
  organizationCreditsHandler,
  organizationsAdminHandlers,
  userCreditsHandler,
} from '../support/fixtures/admin';

const PATH = '/admin';
const withAdmin = (...extra: Parameters<App['api']['use']>) => (app: App) => {
  app.api.use(...adminDashboardHandlers());
  if (extra.length) app.api.use(...extra);
};

const dashboardReady = (page: Page) => expect(page.getByText('Total Users')).toBeVisible();

/** Opens a tab once the dashboard has loaded, then waits for `content`. */
const tab = (name: string, content: (page: Page) => Promise<void>) => async (page: Page) => {
  await expect(page.locator('main').getByRole('heading', { level: 1, name: 'Super Admin' })).toBeVisible();
  await page.getByRole('tab', { name }).click();
  await expect(page.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true');
  await content(page);
};

screenSuite('Super Admin dashboard', [
  {
    id: 'TC-UI-ADM-001',
    title: 'Admin dashboard tab',
    path: PATH,
    role: 'SUPER_ADMIN',
    setup: withAdmin(),
    ready: async (page) => {
      await dashboardReady(page);
      await expect(page.getByText('42 interviews')).toBeVisible();
    },
  },
  {
    id: 'TC-UI-ADM-002',
    title: 'Admin dashboard loading',
    path: PATH,
    role: 'SUPER_ADMIN',
    settle: false,
    setup: withAdmin(hang('get', '/admin/dashboard')),
    ready: (page) => expect(page.getByText('Loading...')).toBeVisible(),
  },
  {
    id: 'TC-UI-ADM-003',
    title: 'Admin dashboard load error',
    path: PATH,
    role: 'SUPER_ADMIN',
    setup: withAdmin(failing('/admin/dashboard', 403, 'Admin access required')),
    ready: (page) => expect(page.getByRole('alert')).toContainText('Admin access required'),
  },
  {
    id: 'TC-UI-ADM-004',
    title: 'Admin users tab',
    path: PATH,
    role: 'SUPER_ADMIN',
    visual: true,
    setup: withAdmin(),
    ready: tab('Users', (page) => expect(page.getByText('Total: 6 users')).toBeVisible().then(() => expect(page.getByRole('cell', { name: 'user1@qa.example.com' })).toBeVisible())),
  },
  {
    id: 'TC-UI-ADM-005',
    title: 'Admin users tab empty search result',
    path: PATH,
    role: 'SUPER_ADMIN',
    setup: withAdmin(emptyList('/admin/users', 'users', 'pagination')),
    ready: tab('Users', (page) => expect(page.getByText('No users match this search.')).toBeVisible()),
  },
  {
    id: 'TC-UI-ADM-006',
    title: 'Admin users tab loading',
    path: PATH,
    role: 'SUPER_ADMIN',
    settle: false,
    setup: withAdmin(hang('get', '/admin/users')),
    ready: tab('Users', (page) => expect(page.getByText('Loading...')).toBeVisible()),
  },
  {
    id: 'TC-UI-ADM-007',
    title: 'Admin interviews tab',
    path: PATH,
    role: 'SUPER_ADMIN',
    setup: withAdmin(),
    ready: tab('Interviews', (page) => expect(page.getByText('Total: 4 interviews')).toBeVisible()),
  },
  {
    id: 'TC-UI-ADM-008',
    title: 'Admin analytics tab charts',
    path: PATH,
    role: 'SUPER_ADMIN',
    setup: withAdmin(),
    ready: tab('Analytics', async (page) => {
      await expect(page.locator('.recharts-wrapper')).toHaveCount(2);
      await waitForChartsStable(page);
    }),
  },
  {
    id: 'TC-UI-ADM-009',
    title: 'Admin analytics tab error',
    path: PATH,
    role: 'SUPER_ADMIN',
    setup: withAdmin(failing('/admin/analytics', 500, 'Analytics pipeline failed')),
    ready: tab('Analytics', (page) => expect(page.getByRole('alert')).toContainText('Analytics pipeline failed')),
  },
  {
    id: 'TC-UI-ADM-010',
    title: 'Admin payments tab',
    path: PATH,
    role: 'SUPER_ADMIN',
    setup: withAdmin(),
    // QA-5 (QA-BL-284): the pack code is shown as a readable name, never the raw code.
    ready: tab('Payments', (page) => expect(page.getByRole('cell', { name: 'Credits 10' })).toBeVisible()),
  },
  {
    id: 'TC-UI-ADM-011',
    title: 'Admin jobs tab',
    path: PATH,
    role: 'SUPER_ADMIN',
    setup: withAdmin(),
    ready: tab('Jobs', (page) => expect(page.getByText('billing.reconcile')).toBeVisible()),
  },
  {
    id: 'TC-UI-ADM-012',
    title: 'Admin privacy tab',
    path: PATH,
    role: 'SUPER_ADMIN',
    setup: withAdmin(),
    ready: tab('Privacy', (page) => expect(page.getByText('account_deletion')).toBeVisible()),
  },
  {
    id: 'TC-UI-ADM-013',
    title: 'Admin privacy tab empty',
    path: PATH,
    role: 'SUPER_ADMIN',
    setup: withAdmin(emptyList('/admin/privacy-audit', 'entries')),
    ready: tab('Privacy', (page) => expect(page.getByText('No privacy audit entries yet.')).toBeVisible()),
  },
  {
    id: 'TC-UI-ADM-014',
    title: 'Admin email deliveries tab',
    path: PATH,
    role: 'SUPER_ADMIN',
    setup: withAdmin(),
    ready: tab('Email', (page) => expect(page.getByText('u***1@qa.example.com')).toBeVisible()),
  },
  {
    id: 'TC-UI-ADM-015',
    title: 'Admin email deliveries tab error',
    path: PATH,
    role: 'SUPER_ADMIN',
    setup: withAdmin(failing('/admin/email-deliveries', 500, 'Email outbox unavailable')),
    ready: tab('Email', (page) => expect(page.getByRole('alert')).toContainText('Email outbox unavailable')),
  },
  {
    id: 'TC-UI-ADM-016',
    title: 'Admin storage tab',
    path: PATH,
    role: 'SUPER_ADMIN',
    setup: withAdmin(),
    ready: tab('Storage', (page) => expect(page.getByText('resumes/org-1/res-1.pdf')).toBeVisible()),
  },
  {
    id: 'TC-UI-ADM-017',
    title: 'Admin storage tab provider error',
    path: PATH,
    role: 'SUPER_ADMIN',
    setup: withAdmin(failing('/admin/storage/orphan-scan', 503, 'Object storage is not configured')),
    ready: tab('Storage', (page) => expect(page.getByRole('alert')).toContainText('Object storage is not configured')),
  },  // QA-5 (QA-BL-141): credit-adjustment dialog — layout, axe and focus checks only (no screenshots).
  {
    id: 'TC-UI-ADM-023',
    title: 'Admin adjust credits dialog',
    path: PATH,
    role: 'SUPER_ADMIN',
    visual: false,
    setup: withAdmin(userCreditsHandler()),
    ready: tab('Users', async (page) => {
      await page.getByRole('button', { name: 'Adjust credits for Aarav Sharma' }).click();
      const dialog = page.getByRole('dialog', { name: 'Adjust interview credits' });
      await expect(dialog.getByTestId('current-balance')).toHaveText('3 credits');
      await expect(dialog.getByText('Correction for ticket QA-77')).toBeVisible();
    }),
  },
  {
    id: 'TC-UI-ADM-024',
    title: 'Admin adjust credits confirmation',
    path: PATH,
    role: 'SUPER_ADMIN',
    visual: false,
    setup: withAdmin(userCreditsHandler()),
    ready: tab('Users', async (page) => {
      await page.getByRole('button', { name: 'Adjust credits for Aarav Sharma' }).click();
      const dialog = page.getByRole('dialog', { name: 'Adjust interview credits' });
      await expect(dialog.getByTestId('current-balance')).toHaveText('3 credits');
      await dialog.getByLabel('Amount').fill('-2');
      await dialog.getByLabel('Reason').fill('Duplicate grant, ticket QA-91');
      await dialog.getByRole('button', { name: 'Review adjustment' }).click();
      const confirm = page.getByRole('alertdialog', { name: 'Confirm credit adjustment' });
      await expect(confirm.getByText('Remove 2 credits (-2)')).toBeVisible();
      await expect(confirm.getByRole('button', { name: 'Confirm adjustment' })).toBeFocused();
    }),
  },
]);

const ORGS_PATH = '/admin/organizations';
const orgsReady = (page: Page) => expect(page.getByRole('cell', { name: 'Acme Hiring' })).toBeVisible();
const openManage = async (page: Page) => {
  await orgsReady(page);
  await page.getByRole('row', { name: /Sunrise Institute/ }).getByRole('button', { name: 'Manage' }).click();
  const panel = page.getByRole('region', { name: 'Organization management' });
  await expect(panel.getByText('Owner and access')).toBeVisible();
  await expect(panel.getByText('CTR-101')).toBeVisible();
  await expect(panel.getByText('UTR 998871')).toBeVisible();
};

screenSuite('Super Admin organizations', [
  {
    id: 'TC-UI-ADM-018',
    title: 'Admin organizations list',
    path: ORGS_PATH,
    role: 'SUPER_ADMIN',
    setup: (app) => void app.api.use(...organizationsAdminHandlers()),
    ready: orgsReady,
  },
  {
    id: 'TC-UI-ADM-019',
    title: 'Admin organizations manage panel',
    path: ORGS_PATH,
    role: 'SUPER_ADMIN',
    visual: true,
    focusTabs: 20,
    setup: (app) => void app.api.use(...organizationsAdminHandlers()),
    ready: openManage,
  },
  {
    id: 'TC-UI-ADM-020',
    title: 'Admin organizations empty',
    path: ORGS_PATH,
    role: 'SUPER_ADMIN',
    setup: (app) => void app.api.use(...organizationsAdminHandlers([])),
    ready: (page) => expect(page.getByText('No organizations found.')).toBeVisible(),
  },
  {
    id: 'TC-UI-ADM-021',
    title: 'Admin organizations load error',
    path: ORGS_PATH,
    role: 'SUPER_ADMIN',
    setup: (app) => void app.api.use(failing('/admin/organizations', 500, 'Organization service unavailable'), ...organizationsAdminHandlers()),
    ready: (page) => expect(page.getByRole('alert')).toContainText('Organization service unavailable'),
  },
  {
    id: 'TC-UI-ADM-022',
    title: 'Admin organizations loading',
    path: ORGS_PATH,
    role: 'SUPER_ADMIN',
    settle: false,
    setup: (app) => void app.api.use(hang('get', '/admin/organizations'), ...organizationsAdminHandlers()),
    ready: (page) => expect(page.getByText('Loading organizations...')).toBeVisible(),
  },
  // QA-5 (QA-BL-297): organization credit-adjustment dialog — layout, axe and focus checks only (no screenshots).
  {
    id: 'TC-UI-ADM-025',
    title: 'Admin organization adjust credits dialog',
    path: ORGS_PATH,
    role: 'SUPER_ADMIN',
    visual: false,
    setup: (app) => void app.api.use(organizationCreditsHandler(), ...organizationsAdminHandlers()),
    ready: async (page) => {
      await openManage(page);
      await page.getByRole('button', { name: 'Adjust credits for Sunrise Institute' }).click();
      const dialog = page.getByRole('dialog', { name: 'Adjust interview credits' });
      await expect(dialog.getByTestId('current-balance')).toHaveText('120 credits');
      await expect(dialog.getByText('Priya Admin (priya.admin@qa.example.com)')).toBeVisible();
    },
  },
  {
    id: 'TC-UI-ADM-026',
    title: 'Admin organization adjust credits confirmation',
    path: ORGS_PATH,
    role: 'SUPER_ADMIN',
    visual: false,
    setup: (app) => void app.api.use(organizationCreditsHandler(), ...organizationsAdminHandlers()),
    ready: async (page) => {
      await openManage(page);
      await page.getByRole('button', { name: 'Adjust credits for Sunrise Institute' }).click();
      const dialog = page.getByRole('dialog', { name: 'Adjust interview credits' });
      await expect(dialog.getByTestId('current-balance')).toHaveText('120 credits');
      await dialog.getByLabel('Amount').fill('25');
      await dialog.getByLabel('Reason').fill('Contract amendment, ticket QA-204');
      await dialog.getByRole('button', { name: 'Review adjustment' }).click();
      const confirm = page.getByRole('alertdialog', { name: 'Confirm credit adjustment' });
      await expect(confirm.getByText('Add 25 credits (+25)')).toBeVisible();
      await expect(confirm.getByRole('button', { name: 'Confirm adjustment' })).toBeFocused();
    },
  },
]);
