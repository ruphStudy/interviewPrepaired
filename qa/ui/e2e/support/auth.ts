/**
 * QA Phase 5 E2E workstream E1 helpers: authentication, session and account journeys.
 *
 * UI helpers drive the real screens; the DB helpers only read this run's in-memory QA database (or, for
 * clock-dependent steps, move a server-side timestamp into the past instead of waiting real minutes, which is
 * stated at each call site). Nothing here answers an application API request.
 */
import type { Browser, Page } from '@playwright/test';
import type { Db } from '../../../../backend/node_modules/mongodb';
import { expect, stackInfo } from './e2e';
import { installLocalFonts } from '../../support/fonts';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const jwt = require('../../../../backend/node_modules/jsonwebtoken');

/**
 * The QA-only JWT secret the guard (qa/safety/guard.js) forces on every QA backend. Used solely to mint an
 * already-expired token for the session-expiry journey; it is useless outside local tests by design.
 */
const QA_JWT_SECRET = 'qa-only-jwt-secret-not-used-outside-local-tests';

export function mintExpiredToken(userId: string, sessionId: string): string {
  const past = Math.floor(Date.now() / 1000) - 3600;
  return jwt.sign({ id: userId, role: 'user', sessionId, iat: past - 60, exp: past }, QA_JWT_SECRET);
}

export function sessionIdOf(token: string): string {
  return (jwt.decode(token) as { sessionId: string }).sessionId;
}

export const apiUrl = (path: string) => `${stackInfo().apiBase}${path}`;
export const isApi = (path: string | RegExp, method?: string) => (r: { url(): string; request(): { method(): string } }) =>
  (typeof path === 'string' ? r.url() === apiUrl(path) || r.url().startsWith(`${apiUrl(path)}?`) : path.test(r.url())) &&
  (!method || r.request().method() === method);

export const SESSION_EXPIRED_NOTICE = 'Your session has expired. Please sign in again.';
export const DEACTIVATED_NOTICE = 'Your account has been deactivated. Contact support if you think this is a mistake.';

export async function fillRegistration(page: Page, { name, email, password, confirm }: { name: string; email: string; password: string; confirm?: string }) {
  await page.getByLabel('Full Name').fill(name);
  await page.getByLabel('Email Address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel('Confirm Password').fill(confirm ?? password);
}

export async function acceptPolicies(page: Page) {
  await page.getByRole('checkbox', { name: /Terms of Service/ }).check();
  await page.getByRole('checkbox', { name: /Privacy Policy/ }).check();
}

/** Signs in through the real login form and waits for the dashboard. */
export async function loginViaUi(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Email Address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  const res = page.waitForResponse(isApi('/auth/login', 'POST'));
  await page.getByRole('button', { name: 'Sign in' }).click();
  const response = await res;
  return response;
}

export async function expectLoginRefused(page: Page, email: string, password: string, message: string | RegExp) {
  const response = await loginViaUi(page, email, password);
  expect(response.status()).toBe(401);
  await expect(page.getByRole('alert')).toContainText(message);
  await expect(page).toHaveURL(/\/login$/);
  expect(await page.evaluate(() => localStorage.getItem('authToken'))).toBeNull();
}

export async function openProfileMenu(page: Page) {
  await page.locator('header button[aria-expanded]').click();
}

export async function storedToken(page: Page): Promise<string | null> {
  return page.evaluate(() => localStorage.getItem('authToken'));
}

/** A second, independent browser (another device) with the same network limits as the main page fixture. */
export async function secondDevice(browser: Browser, baseURL: string) {
  const context = await browser.newContext({ baseURL, locale: 'en-IN', timezoneId: 'Asia/Kolkata', serviceWorkers: 'block' });
  const blocked: string[] = [];
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1' || url.protocol === 'data:' || url.protocol === 'blob:') return route.continue();
    blocked.push(route.request().url());
    return route.abort('blockedbyclient');
  });
  await installLocalFonts(context);
  const page = await context.newPage();
  return { context, page, blocked };
}

export async function userByEmail(db: Db, email: string) {
  return db.collection('users').findOne({ email: email.toLowerCase() });
}

export async function sessionsOf(db: Db, userId: unknown) {
  return db.collection('authsessions').find({ userId }).sort({ createdAt: 1 }).toArray();
}

export async function securityEvents(db: Db, userId: unknown) {
  return (await db.collection('authsecurityevents').find({ userId }).toArray()).map((e) => e.eventType as string);
}
