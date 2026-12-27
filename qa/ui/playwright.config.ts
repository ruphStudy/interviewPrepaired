/**
 * QA Phase 4: visual, responsive and accessibility regression (Playwright).
 *
 *   npm --prefix qa/ui test                 run the suite (builds the app, serves it on loopback)
 *   npm run test:ui                         same, from the repo root
 *
 * Baselines live in qa/ui/baselines/<project>/<spec>/<name>.png and are NEVER written by a normal
 * run (updateSnapshots: 'none'): a missing or different screenshot fails. Recording new baselines
 * requires QA_UI_APPROVE_BASELINES=1 and an explicit --update-snapshots flag; without the variable
 * the flag is refused here, so a failing comparison can never be "fixed" by overwriting.
 */
import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.QA_UI_PORT || 4317);
const approve = process.env.QA_UI_APPROVE_BASELINES === '1';
const updating = process.argv.some((a) => a === '-u' || a.startsWith('--update-snapshots'));
if (updating && !approve) {
  throw new Error('[qa:ui] --update-snapshots is refused: set QA_UI_APPROVE_BASELINES=1 only when a reviewed UI change is being approved.');
}
const defects = process.env.QA_UI_DEFECTS === '1';
// Parallel runs (one per port) must not share an output folder: Playwright empties it at start.
const SUFFIX = process.env.QA_UI_REPORT_SUFFIX || (PORT === 4317 ? '' : `-${PORT}`);

const desktop = { ...devices['Desktop Chrome'], deviceScaleFactor: 1 };
const phone = { ...devices['Desktop Chrome'], isMobile: true, hasTouch: true, deviceScaleFactor: 1 };

export default defineConfig({
  testDir: './specs',
  outputDir: `../reports/ui/test-results${SUFFIX}${defects ? '-defects' : ''}`,
  snapshotPathTemplate: '{testDir}/../baselines/{projectName}/{testFilePath}/{arg}{ext}',
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  workers: Number(process.env.QA_UI_WORKERS || 4),
  timeout: 60_000,
  reporter: [
    ['list'],
    ['json', { outputFile: `../reports/ui/results${defects ? '-defects' : ''}${SUFFIX}.json` }],
    ['html', { outputFolder: `../reports/ui/html${SUFFIX}${defects ? '-defects' : ''}`, open: 'never' }],
  ],
  updateSnapshots: approve ? 'missing' : 'none',
  expect: {
    timeout: 10_000,
    // Playwright applies the stricter of the two limits. The pixel cap matters on tall pages, where 0.2% would hide a
    // label collision of a few hundred pixels (QA-BL-178 moved ~400 pixels on a 2,500-pixel-tall report).
    toHaveScreenshot: { animations: 'disabled', caret: 'hide', scale: 'css', maxDiffPixelRatio: 0.002, maxDiffPixels: 100, threshold: 0.2 },
  },
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    browserName: 'chromium',
    headless: true,
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'node scripts/build-app.cjs && node scripts/serve.cjs',
    url: `http://127.0.0.1:${PORT}/`,
    env: { QA_UI_PORT: String(PORT) },
    reuseExistingServer: process.env.QA_UI_REUSE_SERVER === '1',
    timeout: 120_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
  // Layout / a11y checks (@layout) run at every width; screenshots (@visual) at the representative
  // phone, tablet and desktop widths only; 360px and 1280px add overflow coverage without new baselines.
  projects: defects
    ? [{ name: 'defects', grep: /@defect/, use: { ...desktop, viewport: { width: 1440, height: 900 } } }]
    : [
        { name: 'mobile-360', grep: /@layout/, use: { ...phone, viewport: { width: 360, height: 740 } } },
        { name: 'mobile-390', grepInvert: /@defect/, use: { ...phone, viewport: { width: 390, height: 844 } } },
        { name: 'tablet-768', grepInvert: /@defect/, use: { ...phone, viewport: { width: 768, height: 1024 } } },
        { name: 'desktop-1280', grep: /@layout/, use: { ...desktop, viewport: { width: 1280, height: 800 } } },
        { name: 'desktop-1440', grepInvert: /@defect/, use: { ...desktop, viewport: { width: 1440, height: 900 } } },
      ],
});
