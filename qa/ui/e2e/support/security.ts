/**
 * QA Phase 5 E2E workstream E6 helpers: cross-organization isolation, suspended / archived organizations,
 * permission-derived role expectations and the connected page-health smoke.
 *
 * Setup helpers call the REAL backend for steps that are not the subject of a test (a second organization with
 * data, members, a roster); DB helpers only READ this run's in-memory QA database. Nothing here answers an
 * application API request: the browser always talks to the real backend.
 */
import type { Page, Response } from '@playwright/test';
import type { Db } from '../../../../backend/node_modules/mongodb';
import { expect, stackInfo, mailbox, QA_PASSWORD, qaEmail, type Api, type Account } from './e2e';
import { createOrganization, addInvitedMember, isApi, oid, superAdmin } from './billing';

export { createOrganization, addInvitedMember, isApi, oid, superAdmin, qaEmail, QA_PASSWORD };

export const short = () => Date.now().toString(36).slice(-5);

// ---------------------------------------------------------------------------------------------
// The permission matrix (qa/catalog/roles.json): expectations are derived from it, never from the UI
// ---------------------------------------------------------------------------------------------
// eslint-disable-next-line @typescript-eslint/no-var-requires
const ROLES_CATALOG: { permissionMatrix: { roles: string[]; permissions: Record<string, boolean[]> } } = require('../../../catalog/roles.json');

export type OrgRole = 'owner' | 'admin' | 'trainer' | 'recruiter' | 'member';
export type Permission = keyof typeof ROLES_CATALOG.permissionMatrix.permissions | string;

/** True when the catalog's permission matrix grants `permission` to the organization role. */
export function can(role: OrgRole, permission: Permission): boolean {
  const column = ROLES_CATALOG.permissionMatrix.roles.indexOf(role);
  const row = ROLES_CATALOG.permissionMatrix.permissions[permission];
  if (column < 0 || !row) throw new Error(`roles.json has no ${role} / ${permission}`);
  return row[column];
}

/**
 * Navigation entries of an organization and the permission each screen needs (the permission its primary list
 * endpoint enforces). `null` = every member (organization:view is held by all roles); 'trainer-role' = the trainer
 * portal, which the backend gates on the TRAINER membership itself, not on a permission.
 */
export const ORG_NAV: Array<{ label: string; needs: Permission | null }> = [
  { label: 'Dashboard', needs: null },
  { label: 'Organization Profile', needs: null },
  { label: 'Members', needs: 'members:view' },
  { label: 'Settings', needs: null },
];
export const COMPANY_NAV: Array<{ label: string; needs: Permission | null }> = [
  { label: 'Employer Profile', needs: null },
  { label: 'Jobs', needs: 'organization:view' },
  { label: 'Candidates', needs: 'candidates:view' },
  { label: 'Recruiters', needs: 'members:view' },
  { label: 'Talent Skills', needs: 'candidates:view' },
  { label: 'Talent Intelligence', needs: 'analytics:view' },
  { label: 'Knowledge Base', needs: 'question-sets:view' },
  { label: 'Coding Assessments', needs: 'organization:view' },
  { label: 'Integrations', needs: 'organization:view' },
  { label: 'Mentions', needs: 'organization:view' },
  { label: 'Notifications', needs: 'organization:view' },
  { label: 'Billing & Subscription', needs: 'organization:view' },
];
export const INSTITUTE_NAV: Array<{ label: string; needs: Permission | 'trainer-role' | null }> = [
  { label: 'Institute Profile', needs: null },
  { label: 'Branches', needs: null },
  { label: 'Courses', needs: null },
  { label: 'Batches', needs: null },
  // QA-BL-434 (QA-6C): student records and assignment records need candidates:view (not a plain member).
  { label: 'Students', needs: 'candidates:view' },
  { label: 'Trainers', needs: 'members:view' },
  { label: 'Interview Templates', needs: 'question-sets:view' },
  { label: 'Interview Assignments', needs: 'candidates:view' },
  { label: 'Placement Readiness', needs: 'analytics:view' },
  { label: 'Billing & Credits', needs: 'organization:view' },
  { label: 'Trainer Dashboard', needs: 'trainer-role' },
];

/** The organization's nav labels the role must see, and the ones it must not see, derived from roles.json. */
export function expectedNav(role: OrgRole, type: 'company' | 'institute'): { shown: string[]; hidden: string[] } {
  const entries = [...ORG_NAV, ...(type === 'company' ? COMPANY_NAV : INSTITUTE_NAV)];
  const shown: string[] = [];
  const hidden: string[] = [];
  for (const e of entries) {
    const ok = e.needs === null ? true : e.needs === 'trainer-role' ? role === 'trainer' : can(role, e.needs);
    (ok ? shown : hidden).push(e.label);
  }
  // The other organization type's sections are never offered.
  const other = (type === 'company' ? INSTITUTE_NAV : COMPANY_NAV).map((e) => e.label).filter((l) => !shown.includes(l));
  return { shown, hidden: [...hidden, ...other] };
}

/** The visible labels of the sidebar's links (desktop column), with unread badges stripped. */
export async function sidebarLabels(page: Page): Promise<string[]> {
  const nav = page.locator('nav:visible').first();
  await expect(nav.getByRole('link').first()).toBeVisible();
  return (await nav.getByRole('link').allInnerTexts()).map((t) => t.replace(/\s+\d+\+?$/, '').trim()).filter(Boolean);
}

// ---------------------------------------------------------------------------------------------
// Organizations with data (setup through the real API)
// ---------------------------------------------------------------------------------------------
async function ok<T = any>(api: Api, method: 'POST' | 'GET' | 'PUT' | 'PATCH', path: string, token: string, data?: unknown): Promise<T> {
  const res = await api.call(method, path, { token, data: method === 'GET' ? undefined : data ?? {}, expected: [200, 201] });
  return res.body.data as T;
}

export interface CompanyFixture {
  owner: Account;
  orgId: string;
  orgName: string;
  jobId: string;
  jobTitle: string;
  candidateId: string;
  candidateName: string;
  candidateEmail: string;
  applicationId: string;
}

/** A company with one open job, one candidate and one application (no AI steps). */
/**
 * `candidateEmail` (QA-6B): pass the address of a candidate ACCOUNT registered before this call when a test needs the
 * record visible in that account's Candidate Portal without claiming an invitation (QA-BL-046/047 rule b: an unlinked
 * record is shown only when it was created/first invited after the account verified its address).
 */
export async function companyWithData(
  api: Api,
  label: string,
  p: { ownerName: string; orgName: string; jobTitle: string; candidate: [string, string]; candidateEmail?: string }
): Promise<CompanyFixture> {
  const owner = await api.registerVerified(label, { name: p.ownerName });
  const orgId = await createOrganization(api, owner, 'company', p.orgName);
  const base = `/organizations/${orgId}`;
  const job = await ok(api, 'POST', `${base}/jobs`, owner.token, { title: p.jobTitle, department: 'Engineering', location: 'Hyderabad' });
  const jobId = String(job.job.id);
  await ok(api, 'POST', `${base}/jobs/${jobId}/status`, owner.token, { status: 'open' });
  const candidateEmail = p.candidateEmail ?? qaEmail(`${label}cand`);
  const cand = await ok(api, 'POST', `${base}/candidates`, owner.token, { firstName: p.candidate[0], lastName: p.candidate[1], email: candidateEmail, source: 'referral' });
  const candidateId = String(cand.candidate.id);
  const app = await ok(api, 'POST', `${base}/applications`, owner.token, { jobId, candidateId, source: 'referral' });
  return {
    owner,
    orgId,
    orgName: p.orgName,
    jobId,
    jobTitle: p.jobTitle,
    candidateId,
    candidateName: `${p.candidate[0]} ${p.candidate[1]}`,
    candidateEmail,
    applicationId: String(app.application.id),
  };
}

export interface InstituteFixture {
  owner: Account;
  orgId: string;
  orgName: string;
  branchId: string;
  branchName: string;
  courseId: string;
  courseName: string;
  batchId: string;
  batchName: string;
  studentId: string;
  studentName: string;
  studentEmail: string;
  templateId: string;
  templateName: string;
  assignmentId: string;
}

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

/** An institute with a branch, course, batch, one student (account awaiting activation), a template and an assignment. */
export async function instituteWithData(
  api: Api,
  label: string,
  p: { ownerName: string; orgName: string; branch: string; course: string; batch: string; student: [string, string]; template: string }
): Promise<InstituteFixture> {
  const owner = await api.registerVerified(label, { name: p.ownerName });
  const orgId = await createOrganization(api, owner, 'institute', p.orgName);
  const base = `/organizations/${orgId}`;
  const branch = await ok(api, 'POST', `${base}/branches`, owner.token, { name: p.branch });
  const course = await ok(api, 'POST', `${base}/courses`, owner.token, { name: p.course });
  const courseId = String((course.course ?? course).id);
  const batch = await ok(api, 'POST', `${base}/batches`, owner.token, { name: p.batch, courseId });
  const batchId = String((batch.batch ?? batch).id);
  const studentEmail = qaEmail(`${label}stud`);
  const student = await ok(api, 'POST', `${base}/students`, owner.token, { firstName: p.student[0], lastName: p.student[1], email: studentEmail, batchId });
  const studentId = String((student.student ?? student).id);
  const qs = await ok(api, 'POST', `${base}/question-sets`, owner.token, { name: `${p.template} questions`, questions: PLACEMENT_QUESTIONS });
  const questionSetId = String((qs.questionSet ?? qs).id ?? (qs.questionSet ?? qs)._id);
  const t = await ok(api, 'POST', `${base}/interview-templates`, owner.token, { name: p.template, questionSetId });
  const templateId = String((t.template ?? t).id);
  const assigned = await ok(api, 'POST', `${base}/interview-assignments`, owner.token, { templateId, studentIds: [studentId] });
  const first = (assigned.results as Array<{ assignmentId?: string; id?: string }>)[0];
  return {
    owner,
    orgId,
    orgName: p.orgName,
    branchId: String((branch.branch ?? branch).id),
    branchName: p.branch,
    courseId,
    courseName: p.course,
    batchId,
    batchName: p.batch,
    studentId,
    studentName: `${p.student[0]} ${p.student[1]}`,
    studentEmail,
    templateId,
    templateName: p.template,
    assignmentId: String(first.assignmentId ?? first.id),
  };
}

/** The student opens the emailed "Set up your account" link and chooses a password (public reset endpoint). */
export async function activateStudent(api: Api, email: string): Promise<string> {
  const message = await mailbox.waitFor(email, /set up your/i);
  const token = mailbox.linkIn(message, '/reset-password/').split('/reset-password/')[1];
  await api.call('PUT', `/auth/reset-password/${token}`, { data: { password: QA_PASSWORD }, expected: 200 });
  return api.login(email);
}

// ---------------------------------------------------------------------------------------------
// Isolation checks
// ---------------------------------------------------------------------------------------------
export interface SeenResponse {
  url: string;
  method: string;
  status: number;
  body: string;
}

/** Records every backend response the page receives (with its body), for leak checks. */
export function watchBackend(page: Page) {
  const seen: SeenResponse[] = [];
  const pending: Promise<unknown>[] = [];
  const apiBase = stackInfo().apiBase;
  const onResponse = (r: Response) => {
    if (!r.url().startsWith(apiBase)) return;
    const entry: SeenResponse = { url: r.url().slice(apiBase.length), method: r.request().method(), status: r.status(), body: '' };
    seen.push(entry);
    pending.push(
      r.text().then(
        (b) => (entry.body = b),
        () => undefined
      )
    );
  };
  page.on('response', onResponse);
  return {
    seen,
    async settle() {
      await Promise.all(pending);
      return seen;
    },
    stop() {
      page.off('response', onResponse);
    },
  };
}

/** Any successful backend response about `orgId`, or any response body carrying one of `secrets`. */
export function leaksIn(seen: SeenResponse[], orgId: string, secrets: string[]): string[] {
  const problems: string[] = [];
  for (const r of seen) {
    if (r.url.includes(`/organizations/${orgId}`) && r.status < 400) problems.push(`${r.method} ${r.url} -> ${r.status}`);
    for (const s of secrets) if (r.body.includes(s)) problems.push(`${r.method} ${r.url} -> ${r.status} carries "${s}"`);
  }
  return problems;
}

/** The page's visible text never contains another organization's data. */
export async function expectNoSecretsOnPage(page: Page, secrets: string[]) {
  const text = await page.locator('body').innerText();
  for (const s of secrets) expect(text, `page ${page.url()} shows "${s}"`).not.toContain(s);
}

/** The product's "no access to this organization" screen. */
export async function expectOrganizationUnavailable(page: Page) {
  await expect(page.getByRole('heading', { name: "Couldn't load organization" })).toBeVisible();
  // With another organization still active the page explains it generically; with none, the backend's refusal is shown.
  await expect(page.getByText(/You don't have access to this organization, or it no longer exists\.|You do not have access to this organization/)).toBeVisible();
}

/** Everything stored for an organization in the given collections (plus the organization itself), as JSON. */
export async function orgFingerprint(db: Db, orgId: string, collections: string[]): Promise<string> {
  const out: Record<string, unknown> = { organization: await db.collection('organizations').findOne({ _id: oid(orgId) }) };
  for (const c of collections) {
    const docs = await db.collection(c).find({ organizationId: oid(orgId) }).sort({ _id: 1 }).toArray();
    // Every request of the owner re-synchronizes the owner's membership row with the same values
    // (organizationAccess -> ensureOwnerMembership upsert), which only bumps its updatedAt: not a data change.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    out[c] = c === 'organization_members' ? docs.map(({ updatedAt, ...rest }) => rest) : docs;
  }
  return JSON.stringify(out);
}

export const COMPANY_COLLECTIONS = [
  'organization_members',
  'organization_invitations',
  'employer_jobs',
  'employer_candidates',
  'employer_job_applications',
  'employer_job_application_notes',
  'employer_job_status_history',
  'employer_interview_invitations',
  'paymentorders',
];
export const INSTITUTE_COLLECTIONS = [
  'organization_members',
  'organization_invitations',
  'institute_branches',
  'institute_courses',
  'institute_batches',
  'institute_students',
  'institute_student_interview_assignments',
  'institute_interview_templates',
  'institute_trainer_assignments',
  'questionsets',
  'organization_interview_credit_balances',
  'organization_interview_credit_ledgers',
  'paymentorders',
];

// ---------------------------------------------------------------------------------------------
// Super Admin console
// ---------------------------------------------------------------------------------------------
export async function openAdminOrganization(page: Page, name: string) {
  await page.goto('/admin/organizations');
  await page.getByRole('textbox', { name: 'Search organizations by name' }).fill(name);
  const row = page.getByRole('region', { name: 'Organizations' }).getByRole('row').filter({ hasText: name });
  await expect(row).toHaveCount(1);
  await row.getByRole('button', { name: 'Manage' }).click();
  const panel = page.getByRole('region', { name: 'Organization management' });
  await expect(panel.getByRole('heading', { name })).toBeVisible();
  await expect(panel.getByText('Loading details...')).toHaveCount(0);
  return panel;
}

/** Super Admin suspends the organization from Organizations > Manage (confirms the browser prompt). */
export async function suspendInConsole(page: Page, orgId: string, name: string) {
  const panel = await openAdminOrganization(page, name);
  page.once('dialog', (d) => void d.accept());
  const res = page.waitForResponse(isApi(`/admin/organizations/${orgId}/suspend`, 'POST'));
  await panel.getByRole('button', { name: 'Suspend' }).click();
  expect((await res).status()).toBe(200);
  await expect(panel.getByText('suspended', { exact: true })).toBeVisible();
  return panel;
}

export async function reactivateInConsole(page: Page, orgId: string, name: string) {
  const panel = await openAdminOrganization(page, name);
  const res = page.waitForResponse(isApi(`/admin/organizations/${orgId}/reactivate`, 'POST'));
  await panel.getByRole('button', { name: 'Reactivate' }).click();
  expect((await res).status()).toBe(200);
  await expect(panel.getByText('active', { exact: true })).toBeVisible();
}

/** Switches the signed-in browser to another account and active organization (same tab, fresh load). */
export async function actAs(page: Page, token: string, orgId?: string) {
  await page.evaluate(
    ([t, o]) => {
      localStorage.setItem('authToken', t);
      if (o) localStorage.setItem('activeOrganizationId', o);
      else localStorage.removeItem('activeOrganizationId');
    },
    [token, orgId || ''] as const
  );
}

// ---------------------------------------------------------------------------------------------
// Page health (connected smoke)
// ---------------------------------------------------------------------------------------------
/** Records console errors, uncaught page errors, failed requests and unexpected HTTP errors while a page is used. */
export function healthMonitor(page: Page) {
  const problems: string[] = [];
  let allowed: Array<{ status: number; url: RegExp }> = [];
  let where = '';
  const apiBase = stackInfo().apiBase;
  page.on('console', (m) => {
    // Chromium also logs every non-2xx resource as "Failed to load resource"; those are judged by status below.
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(`${where} console.error: ${m.text().slice(0, 300)}`);
  });
  page.on('pageerror', (e) => problems.push(`${where} pageerror: ${e.message.slice(0, 300)}`));
  page.on('requestfailed', (r) => {
    const failure = r.failure()?.errorText || '';
    // A navigation away cancels in-flight requests of the previous page; that is not a failure of the page.
    if (/ERR_ABORTED|NS_BINDING_ABORTED/.test(failure)) return;
    problems.push(`${where} request failed: ${r.method()} ${r.url()} (${failure})`);
  });
  page.on('response', (r) => {
    const status = r.status();
    if (status < 400) return;
    const url = r.url();
    if (status < 500 && allowed.some((a) => a.status === status && a.url.test(url))) return;
    problems.push(`${where} HTTP ${status}: ${r.request().method()} ${url.startsWith(apiBase) ? url.slice(apiBase.length) : url}`);
  });
  return {
    problems,
    at(label: string, allow: Array<{ status: number; url: RegExp }> = []) {
      where = `[${label}]`;
      allowed = allow;
    },
  };
}
