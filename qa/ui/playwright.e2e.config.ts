import { defineConfig } from '@playwright/test';

/**
 * QA Phase 5: full-stack end-to-end journeys.
 *
 * Unlike the QA-4 visual suite (playwright.config.ts, in-process fake API), these tests drive the production
 * frontend build against the REAL backend and an isolated in-memory MongoDB, started by e2e/stack/stack.cjs.
 * Only external providers are replaced (OpenAI mock, Razorpay test-mode ledger, captured email); the
 * application's own API is never faked. Tests verify saved database state, not only screens.
 *
 *   QA_E2E_PORT     port base for this run (frontend = base, backend = base+1, control = base+2); default 4400.
 *                   Parallel runs (workstreams) use different bases and get their own stack and database.
 *   QA_E2E_WORKERS  worker processes sharing that stack (default 3). Tests isolate data by unique accounts.
 *   QA_E2E_REPORT_SUFFIX  suffix for report/output folders (default: -<port> unless the port is 4400).
 *
 * No screenshot baselines: E2E assertions are functional. Failure traces and screenshots are kept.
 */
const PORT = Number(process.env.QA_E2E_PORT || 4400);
const SUFFIX = process.env.QA_E2E_REPORT_SUFFIX ?? (PORT === 4400 ? '' : `-${PORT}`);

export default defineConfig({
  testDir: './e2e/specs',
  globalSetup: './e2e/stack/globalSetup.ts',
  fullyParallel: false,
  workers: Number(process.env.QA_E2E_WORKERS || 3),
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  forbidOnly: true,
  outputDir: `../reports/e2e/test-results${SUFFIX}`,
  reporter: [
    ['list'],
    ['json', { outputFile: `../reports/e2e/results${SUFFIX}.json` }],
    ['html', { outputFolder: `../reports/e2e/html${SUFFIX}`, open: 'never' }],
  ],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    serviceWorkers: 'block',
    acceptDownloads: true,
    actionTimeout: 20_000,
    navigationTimeout: 30_000,
  },
  projects: [
    { name: 'e2e-desktop', use: { browserName: 'chromium', viewport: { width: 1440, height: 900 } }, grepInvert: /@mobile-only/ },
    { name: 'e2e-mobile', use: { browserName: 'chromium', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, grep: /@mobile/ },
  ],
});
