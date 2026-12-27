/**
 * QA Phase 5 E2E workstream E5 helpers: institutes (setup, branches, courses, batches, trainers, students,
 * people import, templates, interview assignments, placement readiness) and the student / trainer portals.
 *
 * Setup helpers call the REAL backend for steps that are not the subject of a test (an institute, credits
 * bought through the test-mode checkout, a roster); DB helpers only READ this run's in-memory QA database.
 * Nothing here answers an application API request: the browser always talks to the real backend. Answer
 * evaluation comes from the stack's deterministic OpenAI mock.
 */
import type { Browser, Page } from '@playwright/test';
import type { Db } from '../../../../backend/node_modules/mongodb';
import { expect, mailbox, razorpay, QA_PASSWORD, qaEmail, type Api, type Account } from './e2e';
import { createOrganization, addInvitedMember, isApi, oid, orgCredits } from './billing';
import { secondDevice } from './auth';
import { withoutBrowserSpeech } from './individual';

export { createOrganization, addInvitedMember, isApi, oid, orgCredits, secondDevice, withoutBrowserSpeech };

export const inst = (orgId: string, page: string) => `/organizations/${orgId}/institute/${page}`;
export const short = () => Date.now().toString(36).slice(-5);

// ---------------------------------------------------------------------------------------------
// Synthetic data
// ---------------------------------------------------------------------------------------------
/** Realistic question set for a campus-placement mock interview (2 questions keeps journeys short). */
export const PLACEMENT_QUESTIONS = [
  {
    questionText: 'Explain the difference between a process and a thread, and when you would use each.',
    referenceAnswer: 'A process has its own address space; threads share one. Threads suit shared-memory concurrency, processes isolation.',
  },
  {
    questionText: 'How would you find a duplicate number in an array of n+1 integers between 1 and n?',
    referenceAnswer: 'Floyd cycle detection or a hash set; Floyd gives O(n) time and O(1) space without modifying the array.',
  },
];

export const STUDENT_ANSWERS = [
  'A process owns a separate memory space and resources, while threads inside one process share memory. I use processes for isolation, for example separate workers, and threads when tasks share data, such as a web server handling requests concurrently.',
  'I would use Floyd’s tortoise and hare: treat each value as a pointer to an index, find the meeting point, then the cycle entrance is the duplicate. It runs in O(n) time with O(1) extra space and does not modify the array.',
];

/** People-import CSV (columns: name, email, userType). */
export function peopleCsv(rows: Array<{ name: string; email: string; userType: string }>): Buffer {
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return Buffer.from(['name,email,userType', ...rows.map((r) => [r.name, r.email, r.userType].map(esc).join(','))].join('\n') + '\n', 'utf8');
}

// ---------------------------------------------------------------------------------------------
// Setup through the real API (only for steps that are not the subject of a test)
// ---------------------------------------------------------------------------------------------
async function ok<T = any>(api: Api, method: 'POST' | 'GET' | 'PUT' | 'PATCH', path: string, token: string, data?: unknown): Promise<T> {
  const res = await api.call(method, path, { token, data: method === 'GET' ? undefined : data ?? {}, expected: [200, 201] });
  return res.body.data as T;
}

/** A verified user who created an institute through the real self-service endpoint. */
export async function instituteOwner(api: Api, label: string, ownerName: string, orgName: string): Promise<{ owner: Account; orgId: string }> {
  const owner = await api.registerVerified(label, { name: ownerName });
  const orgId = await createOrganization(api, owner, 'institute', orgName);
  return { owner, orgId };
}

/** The owner buys an institute credit plan: real checkout endpoint, the provider stand-in pays, real verify. */
export async function buyInstituteCredits(api: Api, owner: Account, orgId: string, planCode = 'STARTER'): Promise<void> {
  const checkout = await ok<{ paymentOrderId: string; providerOrderId: string }>(api, 'POST', `/organizations/${orgId}/billing/checkout/credits`, owner.token, {
    planCode,
    idempotencyKey: `qa-e5-${orgId}-${Date.now()}`,
  });
  const paid = await razorpay.pay(checkout.providerOrderId, 'success');
  await api.call('POST', '/billing/payments/verify', {
    token: owner.token,
    data: { paymentOrderId: checkout.paymentOrderId, razorpay_order_id: paid.orderId, razorpay_payment_id: paid.paymentId, razorpay_signature: paid.signature },
    expected: 200,
  });
}

export async function apiBranch(api: Api, token: string, orgId: string, name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const d = await ok(api, 'POST', `/organizations/${orgId}/branches`, token, { name, ...extra });
  return String((d.branch ?? d).id);
}

export async function apiCourse(api: Api, token: string, orgId: string, name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const d = await ok(api, 'POST', `/organizations/${orgId}/courses`, token, { name, ...extra });
  return String((d.course ?? d).id);
}

export async function apiBatch(api: Api, token: string, orgId: string, name: string, courseId: string, extra: Record<string, unknown> = {}): Promise<string> {
  const d = await ok(api, 'POST', `/organizations/${orgId}/batches`, token, { name, courseId, ...extra });
  return String((d.batch ?? d).id);
}

/** Adds a student with an email (creates the roster row + an account awaiting activation, as the product does). */
export async function apiStudent(api: Api, token: string, orgId: string, s: { firstName: string; lastName?: string; email?: string; enrollmentNumber?: string; batchId?: string }): Promise<string> {
  const d = await ok(api, 'POST', `/organizations/${orgId}/students`, token, s);
  return String((d.student ?? d).id);
}

export async function apiQuestionSetAndTemplate(api: Api, token: string, orgId: string, name: string, extra: Record<string, unknown> = {}): Promise<{ questionSetId: string; templateId: string }> {
  const qs = await ok(api, 'POST', `/organizations/${orgId}/question-sets`, token, { name: `${name} questions`, questions: PLACEMENT_QUESTIONS });
  const questionSetId = String((qs.questionSet ?? qs).id ?? (qs.questionSet ?? qs)._id);
  const t = await ok(api, 'POST', `/organizations/${orgId}/interview-templates`, token, { name, questionSetId, ...extra });
  return { questionSetId, templateId: String((t.template ?? t).id) };
}

export async function apiAssign(api: Api, token: string, orgId: string, templateId: string, studentIds: string[]): Promise<string[]> {
  const d = await ok(api, 'POST', `/organizations/${orgId}/interview-assignments`, token, { templateId, studentIds });
  return (d.results as Array<{ assignmentId?: string; id?: string }>).map((r) => String(r.assignmentId ?? r.id));
}

/** The student opens the emailed "Set up your account" link and chooses a password (public reset endpoint). */
export async function activateStudentViaApi(api: Api, email: string): Promise<string> {
  const message = await mailbox.waitFor(email, /set up your/i);
  const token = mailbox.linkIn(message, '/reset-password/').split('/reset-password/')[1];
  await api.call('PUT', `/auth/reset-password/${token}`, { data: { password: QA_PASSWORD }, expected: 200 });
  return api.login(email);
}

export { qaEmail, QA_PASSWORD };

// ---------------------------------------------------------------------------------------------
// Browser helpers
// ---------------------------------------------------------------------------------------------
/** Clicks a button and waits for the matching backend response; asserts its status. */
export async function clickAndWait(page: Page, name: string | RegExp, path: string | RegExp, method: string, status: number | number[] = [200, 201]) {
  const res = page.waitForResponse(isApi(path, method));
  await page.getByRole('button', { name, exact: typeof name === 'string' }).click();
  const response = await res;
  const want = Array.isArray(status) ? status : [status];
  expect(want, `${method} ${response.url()} -> ${response.status()}: ${(await response.text().catch(() => '')).slice(0, 300)}`).toContain(response.status());
  return response;
}

/** The visible sidebar navigation (the mobile drawer's copy is hidden at desktop width). */
export const sidebar = (page: Page) => page.locator('nav:visible').first();

export async function navLabels(page: Page): Promise<string[]> {
  const nav = sidebar(page);
  await expect(nav.getByRole('link').first()).toBeVisible();
  return (await nav.getByRole('link').allInnerTexts()).map((t) => t.replace(/\s+\d+$/, '').trim()).filter(Boolean);
}

/** The student opens the emailed set-up link in the browser and activates the account. */
export async function activateFromEmailInBrowser(page: Page, email: string) {
  const message = await mailbox.waitFor(email, /set up your/i);
  await page.goto(mailbox.linkIn(message, '/reset-password/'));
  await page.getByLabel('New Password', { exact: true }).fill(QA_PASSWORD);
  await page.getByLabel('Confirm New Password').fill(QA_PASSWORD);
  const reset = page.waitForResponse(isApi(/\/auth\/reset-password\//, 'PUT'));
  await page.getByRole('button', { name: 'Reset Password' }).click();
  expect((await reset).status()).toBe(200);
  await expect(page.getByRole('status')).toContainText('Your account is now active');
  await expect(page).toHaveURL(/\/login$/, { timeout: 10_000 });
}

/** Signs in through the real login form. */
export async function loginInBrowser(page: Page, email: string, password = QA_PASSWORD) {
  if (!/\/login$/.test(page.url())) await page.goto('/login');
  await page.getByLabel('Email Address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  const res = page.waitForResponse(isApi('/auth/login', 'POST'));
  await page.getByRole('button', { name: 'Sign in' }).click();
  expect((await res).status()).toBe(200);
  await expect(page).not.toHaveURL(/\/login$/);
}

/** In the interview room: Start, then answer every question by typing until the report opens. */
export async function completeAssignedInterviewByTyping(page: Page, interviewId: string, answers: string[]) {
  await expect(page).toHaveURL(new RegExp(`/interview/${interviewId}$`));
  await expect(page.getByRole('heading', { name: 'Ready to begin?' })).toBeVisible();
  await page.getByRole('button', { name: 'Start Interview' }).click();
  for (const text of answers) {
    const box = page.locator('#typedInterviewAnswer');
    await expect(box).toBeVisible();
    await box.fill(text);
    const res = page.waitForResponse(isApi('/interview/answer', 'POST'));
    await page.getByRole('button', { name: 'Submit Answer' }).click();
    expect((await res).status(), 'answer accepted').toBe(200);
  }
}

/**
 * Another browser (separate device/session), network-limited like the main page. Browser speech is removed
 * (headless Chromium has no voices), so the interview room takes its typed-answer path.
 */
export async function otherBrowser(browser: Browser, baseURL: string) {
  const device = await secondDevice(browser, baseURL);
  await withoutBrowserSpeech(device.page);
  return device;
}

// ---------------------------------------------------------------------------------------------
// Database checks (read-only)
// ---------------------------------------------------------------------------------------------
export const orgDoc = (db: Db, orgId: string) => db.collection('organizations').findOne({ _id: oid(orgId) });
export const branchesOf = (db: Db, orgId: string) => db.collection('institute_branches').find({ organizationId: oid(orgId) }).toArray();
export const coursesOf = (db: Db, orgId: string) => db.collection('institute_courses').find({ organizationId: oid(orgId) }).toArray();
export const batchesOf = (db: Db, orgId: string) => db.collection('institute_batches').find({ organizationId: oid(orgId) }).toArray();
export const studentsOf = (db: Db, orgId: string) => db.collection('institute_students').find({ organizationId: oid(orgId) }).sort({ createdAt: 1, _id: 1 }).toArray();
export const studentByEmail = (db: Db, orgId: string, email: string) => db.collection('institute_students').findOne({ organizationId: oid(orgId), email: email.toLowerCase() });
export const userByEmail = (db: Db, email: string) => db.collection('users').findOne({ email: email.toLowerCase() });
export const membership = (db: Db, orgId: string, userId: unknown) => db.collection('organization_members').findOne({ organizationId: oid(orgId), userId: oid(userId) });
export const assignmentsOf = (db: Db, orgId: string) =>
  db.collection('institute_student_interview_assignments').find({ organizationId: oid(orgId) }).sort({ createdAt: 1, _id: 1 }).toArray();
export const assignmentById = (db: Db, id: string) => db.collection('institute_student_interview_assignments').findOne({ _id: oid(id) });
export const interviewById = (db: Db, id: unknown) => db.collection('interviews').findOne({ _id: oid(id) });

export { expect };
