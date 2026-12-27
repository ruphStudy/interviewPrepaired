/**
 * Playwright fixtures for the QA Phase 4 visual / responsive / accessibility suite.
 *
 *   import { test, expect } from '../support/test';
 *   test('...', async ({ app, page }) => {
 *     app.api.use(http.get(`${API}/history`, () => ok({ ... })));
 *     await app.open('/history', { role: 'INDIVIDUAL_USER', theme: 'dark' });
 *   });
 *
 * - Production build served on loopback; every API call is answered in-process (support/fakeApi.ts)
 *   with the Vitest suite's session fixtures (frontend/src/test/fakeBackend.ts).
 * - Every other external request (Razorpay, analytics, CDNs) is aborted and listed in `app.blocked`;
 *   Google Fonts is answered from local font files (support/fonts.ts).
 * - Date.now() is frozen at FIXED_NOW, the time zone and locale are pinned in the config, and CSS
 *   animations, transitions and the caret are disabled, so screenshots are deterministic.
 */
import { test as base, expect, type Page } from '@playwright/test';
import { API, API_HOST, FakeApi } from './fakeApi';
import { installLocalFonts } from './fonts';
import { guestHandlers, sessionHandlers, SESSION_OPTIONS, ok, fail } from '../../../frontend/src/test/fakeBackend';
import type { HttpHandler } from './msw';
import { commonHandlers } from './fixtures/common';

export { expect, API, ok, fail };
export type Role = 'GUEST' | keyof typeof SESSION_OPTIONS;
export type Theme = 'light' | 'dark';
export const THEMES: Theme[] = ['light', 'dark'];

/** Wall-clock time every page sees (fixture dates are around 2026-12-01). */
export const FIXED_NOW = new Date('2026-12-15T05:00:00.000Z');

export interface OpenOptions {
  role?: Role;
  theme?: Theme;
  /** Extra localStorage entries written before the app starts. */
  storage?: Record<string, string>;
  /** Wait for spinners / "Loading" text to disappear (default true). Use false to capture a loading state. */
  settle?: boolean;
}

export interface App {
  api: FakeApi;
  /** External (non-loopback, non-API, non-font) requests that were aborted. */
  blocked: string[];
  open(path: string, options?: OpenOptions): Promise<void>;
  /** Handlers for a role's session (useful to compose role-specific fixtures). */
  sessionFor(role: Role): HttpHandler[];
  settle(): Promise<void>;
}

const STABILIZE_CSS = `
*, *::before, *::after {
  animation-duration: 0s !important; animation-delay: 0s !important; animation-iteration-count: 1 !important;
  transition-duration: 0s !important; transition-delay: 0s !important;
  caret-color: transparent !important; scroll-behavior: auto !important;
}`;

function handlersFor(role: Role): { handlers: HttpHandler[]; storage: Record<string, string> } {
  if (role === 'GUEST') return { handlers: guestHandlers(), storage: {} };
  const { handlers, storage } = sessionHandlers(SESSION_OPTIONS[role]);
  return { handlers, storage };
}

export async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded');
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  // Spinners and "Loading..." placeholders gone (a page that legitimately keeps one is opened with settle: false).
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const visible = (el: Element) => {
            const r = (el as HTMLElement).getBoundingClientRect();
            const s = getComputedStyle(el as HTMLElement);
            return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
          };
          const spinners = [...document.querySelectorAll('.animate-spin, [aria-busy="true"]')].filter(visible).length;
          const loadingText = [...document.querySelectorAll('body *')].filter(
            (el) => el.childElementCount === 0 && /^\s*Loading\b.*$/i.test(el.textContent || '') && visible(el)
          ).length;
          const images = [...document.images].filter((img) => visible(img) && !img.complete).length;
          return spinners + loadingText + images;
        }),
      { timeout: 10_000, intervals: [100, 200, 300] }
    )
    .toBe(0);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

export const test = base.extend<{ app: App }>({
  app: async ({ page, context }, use) => {
    const api = new FakeApi();
    const blocked: string[] = [];
    await installLocalFonts(context);
    // Registered first, so it runs last: anything not answered by the API or font routes.
    await context.route(
      (url) => !['127.0.0.1', 'localhost', API_HOST].includes(url.hostname) && !url.hostname.startsWith('fonts.'),
      (route) => {
        blocked.push(route.request().url());
        return route.abort('blockedbyclient');
      }
    );
    await api.install(context);
    api.useDefaults(...commonHandlers());
    await page.clock.setFixedTime(FIXED_NOW);
    await page.addInitScript((css) => {
      const add = () => {
        if (document.getElementById('qa-stabilize')) return;
        const style = document.createElement('style');
        style.id = 'qa-stabilize';
        style.textContent = css;
        document.head.appendChild(style);
      };
      if (document.head) add();
      else document.addEventListener('DOMContentLoaded', add);
    }, STABILIZE_CSS);

    let seeded = false;
    const app: App = {
      api,
      blocked,
      sessionFor: (role) => handlersFor(role).handlers,
      settle: () => settle(page),
      async open(path, options = {}) {
        const role = options.role ?? 'GUEST';
        const { handlers, storage } = handlersFor(role);
        // Session handlers go underneath test handlers, so a test can still override /auth/me etc.
        // Session handlers sit above the common defaults but below the test's own handlers.
        api.useFallback(...handlers);
        if (!seeded) {
          seeded = true;
          const seed = { ...storage, ...(options.theme ? { theme: options.theme } : {}), ...(options.storage ?? {}) };
          // Seed once per page: a reload keeps whatever the app stored (theme persistence, active organization).
          await page.addInitScript((entries) => {
            if (sessionStorage.getItem('__qa_seeded')) return;
            localStorage.clear();
            for (const [k, v] of Object.entries(entries)) localStorage.setItem(k, v);
            sessionStorage.setItem('__qa_seeded', '1');
          }, seed);
        }
        await page.goto(path);
        if (options.settle !== false) await settle(page);
      },
    };
    await use(app);
  },
});
