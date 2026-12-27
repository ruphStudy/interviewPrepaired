/**
 * Screen-suite runner (QA Phase 4). A spec lists its screens (each with a permanent TC-UI-… ID, written in
 * the spec file itself so the catalog check can find it) and calls screenSuite(). For every screen:
 *
 *   @layout  (360, 390, 768, 1280, 1440 px; light): no page overflow, no control outside the viewport,
 *            no overlapping controls, and axe WCAG 2.2 AA passes.
 *   @visual  (390, 768, 1440 px): light screenshot, keyboard focus walk, then dark theme (switched the way
 *            the app stores it and reloaded): axe again (contrast differs per theme) and dark screenshot.
 *            Screenshots are taken only for screens marked `visual`.
 *
 * Checks use expect.soft, so one run reports every problem on a screen, not just the first.
 */
import type { Locator, Page, TestInfo } from '@playwright/test';
import { test, expect, type App, type Role, settle } from './test';
import { axeViolations, focusIssues, layoutIssues, type AxeOptions } from './checks';

export interface Screen {
  /** Permanent case ID, e.g. TC-UI-PUB-001. */
  id: string;
  /** Short title; also the screenshot name (slugified). */
  title: string;
  path: string;
  role: Role;
  /** Fixtures for this screen (fake API handlers etc.). */
  setup?: (app: App) => void | Promise<void>;
  /** Wait until the screen's real content is shown (default: the first h1 is visible). */
  ready?: (page: Page) => Promise<void>;
  /** Take light and dark screenshots (key screens only). */
  visual?: boolean;
  /** Full-page screenshot (default true). */
  fullPage?: boolean;
  /** Regions with legitimately changing content (video frames, canvases) to mask in screenshots. */
  mask?: (page: Page) => Locator[];
  /** Pass false to keep a loading state (no settle). */
  settle?: boolean;
  axe?: AxeOptions;
  /** Max Tab stops for the focus walk (default 12). */
  focusTabs?: number;
  /**
   * Recorded defects on this screen. The main suite ignores ONLY issues matching these entries; an extra
   * `@defect` test (project "defects", QA_UI_DEFECTS=1) re-runs the same checks unfiltered and fails until
   * the defect is fixed. `match` is an axe rule id (check 'axe') or a substring of the layout / focus issue.
   */
  known?: KnownDefect[];
}

export interface KnownDefect {
  defect: string;
  check: 'axe' | 'layout' | 'focus';
  match: string;
  /** Theme the issue occurs in (default both). */
  theme?: 'light' | 'dark';
}

const knownFor = (s: Screen, check: KnownDefect['check'], theme: 'light' | 'dark') =>
  (s.known ?? []).filter((k) => k.check === check && (!k.theme || k.theme === theme));

function validateKnown(s: Screen) {
  for (const k of s.known ?? []) {
    if (!/^QA-BL-\d+$/.test(k.defect)) throw new Error(`${s.id}: known defect must name a QA-BL id, got ${k.defect}`);
    if (!k.match) throw new Error(`${s.id}: known defect ${k.defect} needs a match`);
  }
}

async function checkLayout(page: Page, s: Screen, theme: 'light' | 'dark', strict: boolean) {
  const known = strict ? [] : knownFor(s, 'layout', theme);
  const issues = (await layoutIssues(page)).filter((i) => !known.some((k) => i.detail.includes(k.match) || i.kind === k.match));
  expect.soft(issues, `layout issues (${theme}):\n${issues.map((i) => `- ${i.kind}: ${i.detail}`).join('\n')}`).toEqual([]);
}

async function checkAxe(page: Page, testInfo: TestInfo, s: Screen, theme: 'light' | 'dark', strict: boolean) {
  const known = strict ? [] : knownFor(s, 'axe', theme);
  const all = await axeViolations(page, s.axe);
  const violations = all.filter((v) => !known.some((k) => k.match === v.id));
  if (violations.length) {
    await testInfo.attach(`axe-${theme}.json`, { body: JSON.stringify(violations, null, 2), contentType: 'application/json' });
  }
  const summary = violations
    .map((v) => `- [${v.impact}] ${v.id}: ${v.help} (${v.nodes.length}x) e.g. ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`)
    .join('\n');
  expect.soft(violations.length, `axe violations (${theme}):\n${summary}`).toBe(0);
}

async function checkFocus(page: Page, s: Screen, theme: 'light' | 'dark', strict: boolean) {
  const known = strict ? [] : knownFor(s, 'focus', theme);
  const issues = (await focusIssues(page, s.focusTabs ?? 12)).filter((i) => !known.some((k) => i.includes(k.match)));
  expect.soft(issues, `focus issues (${theme}):\n${issues.join('\n')}`).toEqual([]);
}

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function openScreen(app: App, page: Page, s: Screen, theme: 'light' | 'dark') {
  if (s.setup) await s.setup(app);
  await app.open(s.path, { role: s.role, theme, settle: s.settle });
  if (s.ready) await s.ready(page);
  else await expect(page.locator('h1').first()).toBeVisible();
  if (s.settle !== false) await settle(page);
}

async function switchTheme(page: Page, s: Screen, theme: 'light' | 'dark') {
  await page.evaluate((t) => localStorage.setItem('theme', t), theme);
  await page.reload();
  if (s.ready) await s.ready(page);
  else await expect(page.locator('h1').first()).toBeVisible();
  if (s.settle !== false) await settle(page);
  await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /(^|\s)dark(\s|$)/ : /^(?!.*\bdark\b).*$/);
}

export function screenSuite(group: string, screens: Screen[]): void {
  const ids = new Set<string>();
  for (const s of screens) {
    validateKnown(s);
    if (ids.has(s.id)) throw new Error(`duplicate screen id ${s.id}`);
    ids.add(s.id);
  }
  test.describe(group, () => {
    for (const s of screens) {
      test(`[${s.id}] ${s.title}: layout and accessibility (light) @layout`, async ({ app, page }, testInfo) => {
        await openScreen(app, page, s, 'light');
        await checkLayout(page, s, 'light', false);
        await checkAxe(page, testInfo, s, 'light', false);
        expect.soft(app.api.unhandled, 'every API request has a fixture').toEqual([]);
      });

      test(`[${s.id}] ${s.title}: ${s.visual ? 'screenshots, ' : ''}focus and dark theme @visual`, async ({ app, page }, testInfo) => {
        await openScreen(app, page, s, 'light');
        const name = slug(s.title);
        if (s.visual) await snapshot(page, `${name}-light.png`, { fullPage: s.fullPage ?? true, mask: s.mask });
        await checkFocus(page, s, 'light', false);
        await switchTheme(page, s, 'dark');
        await checkAxe(page, testInfo, s, 'dark', false);
        if (s.visual) await snapshot(page, `${name}-dark.png`, { fullPage: s.fullPage ?? true, mask: s.mask });
        expect.soft(app.api.unhandled, 'every API request has a fixture').toEqual([]);
      });

      if (s.known?.length) {
        const defects = [...new Set(s.known.map((k) => k.defect))].join(', ');
        test(`[${s.id}] ${s.title}: recorded defects ${defects} are fixed @defect`, async ({ app, page }, testInfo) => {
          await openScreen(app, page, s, 'light');
          await checkLayout(page, s, 'light', true);
          await checkAxe(page, testInfo, s, 'light', true);
          await checkFocus(page, s, 'light', true);
          await switchTheme(page, s, 'dark');
          await checkAxe(page, testInfo, s, 'dark', true);
        });
      }
    }
  });
}

/**
 * Recharts animates with JavaScript (requestAnimationFrame), which the CSS stabilizer cannot stop.
 * Wait until every chart's SVG geometry is unchanged across two consecutive samples.
 */
export async function waitForChartsStable(page: Page, timeout = 8_000): Promise<void> {
  const sample = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.recharts-wrapper svg')].map((svg) =>
        [...svg.querySelectorAll('path, rect, circle, line, polyline, polygon')]
          .map((el) => ['d', 'width', 'height', 'x', 'y', 'cx', 'cy', 'r', 'points'].map((a) => el.getAttribute(a) ?? '').join(','))
          .join('|')
      ).join('#')
    );
  const deadline = Date.now() + timeout;
  let previous = await sample();
  for (;;) {
    await page.waitForTimeout(300);
    const current = await sample();
    if (current === previous) return;
    if (Date.now() > deadline) throw new Error('charts did not stop animating');
    previous = current;
  }
}

/**
 * Screenshot comparison (soft). A Playwright full-page capture temporarily resizes the viewport; that fires
 * Recharts' ResizeObserver and restarts its JavaScript animation, so the capture would record an early
 * animation frame. For a page with charts the viewport is instead grown to the document height, the charts
 * are allowed to settle, and the (now complete) viewport is captured; the viewport is then restored.
 */
export async function snapshot(
  page: Page,
  name: string,
  options: { fullPage?: boolean; mask?: (page: Page) => Locator[] } = {}
): Promise<void> {
  const fullPage = options.fullPage ?? true;
  const mask = () => (options.mask ? options.mask(page) : []);
  const hasCharts = (await page.locator('.recharts-wrapper').count()) > 0;
  const viewport = page.viewportSize();
  if (!fullPage || !hasCharts || !viewport) {
    if (hasCharts) await waitForChartsStable(page);
    await expect.soft(page).toHaveScreenshot(name, { fullPage, mask: mask() });
    return;
  }
  const height = await page.evaluate(() => Math.ceil(document.documentElement.scrollHeight));
  try {
    if (height > viewport.height) await page.setViewportSize({ width: viewport.width, height });
    await waitForChartsStable(page);
    await expect.soft(page).toHaveScreenshot(name, { fullPage: false, mask: mask() });
  } finally {
    await page.setViewportSize(viewport);
    await waitForChartsStable(page);
  }
}
