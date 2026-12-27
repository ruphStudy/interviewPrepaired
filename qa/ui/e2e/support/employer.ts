/**
 * QA Phase 5 E2E workstream E4 helpers: company organizations, recruiters, jobs, candidates, hiring assessments
 * and the candidate portal.
 *
 * Setup helpers call the REAL backend for steps that are not the subject of a test (another organization, a
 * second member, a ready-to-invite application). DB helpers only READ this run's in-memory QA database.
 * Nothing here answers an application API request: the browser always talks to the real backend. AI output
 * comes from the stack's deterministic OpenAI fixtures (qa/ui/e2e/stack/openai-fixtures.cjs, E2E_HIRING).
 */
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import type { Db } from '../../../../backend/node_modules/mongodb';
import { expect, mailbox, stackInfo, ObjectId, type Api, type Account } from './e2e';
import { createOrganization, addInvitedMember, inviteTokenOf, isApi, oid } from './billing';
import { pdfWithText, docxWithParagraphs } from './individual';

export { createOrganization, addInvitedMember, inviteTokenOf, isApi, oid, pdfWithText, docxWithParagraphs };

/** Same deterministic hiring output the stack installs. */
// eslint-disable-next-line @typescript-eslint/no-var-requires
export const HIRING: {
  competencies: string[];
  questionTexts: string[];
  evaluationScores: number[];
  screeningScore: number;
  executiveSummary: string;
  blueprintTitle: string;
} = require('../stack/openai-fixtures.cjs').E2E_HIRING;

/** A realistic job description (over the 50-character minimum). */
export const JD_TEXT = [
  'Senior Backend Engineer, Payments Platform (Pune, hybrid).',
  'You will design and operate TypeScript REST APIs on Node.js backed by MongoDB, model payment data, and lead design reviews.',
  'Must have: 4+ years with Node.js and TypeScript, REST API design and versioning, MongoDB schema design and indexing.',
  'Nice to have: Kubernetes, event-driven architectures, mentoring junior engineers.',
].join('\n');

export const RESUME_LINES = (name: string, email: string) => [
  name,
  `${email} | +91 98200 11223 | Pune`,
  'Senior Software Engineer, Globex Payments (2020 - present)',
  'Built versioned public REST APIs in TypeScript; owned MongoDB schemas for the ledger service.',
  'Cut p99 latency by 40% by redesigning indexes. BTech Computer Science, 2018.',
];

/** Candidate answers typed into the public assessment (one per materialized question). */
export const ASSESSMENT_ANSWERS = [
  'I add a version segment to the path, keep the old version running until clients migrate, and send deprecation headers with a sunset date.',
  'I reference by id with an index on the parent key; I embed only when the child set is small, bounded and always read together.',
  'In a design review we disagreed on pagination; I wrote a one-page comparison and we agreed on cursor pagination for the ledger API.',
];

export const appBase = (orgId: string) => `/organizations/${orgId}`;

// ---------------------------------------------------------------------------------------------
// Accounts and organizations
// ---------------------------------------------------------------------------------------------
/** A verified user who owns a company created through the real self-service endpoint. */
export async function companyOwner(api: Api, label: string, ownerName: string, orgName: string): Promise<{ owner: Account; orgId: string }> {
  const owner = await api.registerVerified(label, { name: ownerName });
  const orgId = await createOrganization(api, owner, 'company', orgName);
  return { owner, orgId };
}

// ---------------------------------------------------------------------------------------------
// Hiring pipeline setup through the real API (for tests whose subject is a later step)
// ---------------------------------------------------------------------------------------------
async function ok(api: Api, method: 'POST' | 'GET' | 'PUT' | 'PATCH', path: string, token: string, data: unknown = {}) {
  return api.call(method, path, { token, data: method === 'GET' ? undefined : data, expected: [200, 201] });
}

/** Creates an OPEN job with a finalized JD intelligence snapshot (JD -> analysis -> skills -> competencies -> finalize). */
export async function jobWithFinalizedJd(api: Api, token: string, orgId: string, title = 'Senior Backend Engineer'): Promise<string> {
  const base = appBase(orgId);
  const job = await ok(api, 'POST', `${base}/jobs`, token, { title, department: 'Engineering', location: 'Pune' });
  const jobId = String(job.body.data.job.id);
  await ok(api, 'POST', `${base}/jobs/${jobId}/status`, token, { status: 'open' });
  await ok(api, 'POST', `${base}/jobs/${jobId}/jd`, token, { rawText: JD_TEXT, sourceType: 'pasted' });
  for (const step of ['analyze', 'skills/extract', 'competencies/generate', 'intelligence/finalize']) {
    await ok(api, 'POST', `${base}/jobs/${jobId}/jd/${step}`, token);
  }
  return jobId;
}

/** Creates a candidate, uploads a PDF résumé (multipart, real endpoint) and analyzes it. */
export async function candidateWithAnalyzedResume(
  api: Api,
  request: APIRequestContext,
  token: string,
  orgId: string,
  c: { firstName: string; lastName: string; email: string }
): Promise<string> {
  const base = appBase(orgId);
  const created = await ok(api, 'POST', `${base}/candidates`, token, { ...c, source: 'referral' });
  const candidateId = String(created.body.data.candidate.id);
  const res = await request.post(`${stackInfo().apiBase}${base}/candidates/${candidateId}/resumes`, {
    headers: { Authorization: `Bearer ${token}` },
    multipart: {
      resume: { name: `${c.firstName}-${c.lastName}-resume.pdf`, mimeType: 'application/pdf', buffer: pdfWithText(RESUME_LINES(`${c.firstName} ${c.lastName}`, c.email)) },
    },
  });
  expect(res.status(), `resume upload: ${await res.text()}`).toBe(201);
  await ok(api, 'POST', `${base}/candidates/${candidateId}/resumes/analyze`, token);
  return candidateId;
}

/** Application -> screening (AI) -> score -> gaps -> shortlist -> blueprint (AI) -> rubric. Returns the application id. */
export async function shortlistedApplication(api: Api, token: string, orgId: string, jobId: string, candidateId: string): Promise<string> {
  const base = appBase(orgId);
  const created = await ok(api, 'POST', `${base}/applications`, token, { jobId, candidateId, source: 'referral' });
  const applicationId = String(created.body.data.application.id);
  const app = `${base}/applications/${applicationId}`;
  await ok(api, 'POST', `${app}/status`, token, { status: 'screening' });
  for (const step of ['screening', 'screening/score', 'screening/gaps', 'shortlist', 'interview-blueprint', 'interview-blueprint/rubric']) {
    await ok(api, 'POST', `${app}/${step}`, token);
  }
  return applicationId;
}

/** Creates the interview invitation over HTTP and returns the public link from the captured email. */
export async function inviteViaApi(api: Api, token: string, orgId: string, applicationId: string, candidateEmail: string): Promise<string> {
  const since = new Date().toISOString();
  await ok(api, 'POST', `${appBase(orgId)}/applications/${applicationId}/interview-invitation`, token, { expiresInDays: 7 });
  const mail = await mailbox.waitFor(candidateEmail, /interview invitation/i, { since });
  return mailbox.linkIn(mail, '/candidate/interview-invite/');
}

/** A full ready-to-take assessment: job + JD, candidate + résumé, shortlisted application, emailed invitation. */
export async function invitedCandidate(
  api: Api,
  request: APIRequestContext,
  token: string,
  orgId: string,
  c: { firstName: string; lastName: string; email: string; jobTitle?: string }
): Promise<{ jobId: string; candidateId: string; applicationId: string; link: string }> {
  const jobId = await jobWithFinalizedJd(api, token, orgId, c.jobTitle);
  const candidateId = await candidateWithAnalyzedResume(api, request, token, orgId, c);
  const applicationId = await shortlistedApplication(api, token, orgId, jobId, candidateId);
  const link = await inviteViaApi(api, token, orgId, applicationId, c.email);
  return { jobId, candidateId, applicationId, link };
}

export const publicTokenOf = (link: string) => decodeURIComponent(new URL(link).pathname.split('/candidate/interview-invite/')[1]);

// ---------------------------------------------------------------------------------------------
// Browser helpers
// ---------------------------------------------------------------------------------------------
/** Clicks a button and waits for the matching backend response; asserts its status. */
export async function clickAndWait(page: Page, target: string | RegExp | Locator, path: string | RegExp, method: string, status: number | number[] = [200, 201]) {
  const res = page.waitForResponse(isApi(path, method));
  const button = typeof target === 'string' || target instanceof RegExp ? page.getByRole('button', { name: target, exact: typeof target === 'string' }) : target;
  await button.click();
  const response = await res;
  const want = Array.isArray(status) ? status : [status];
  expect(want, `${method} ${response.url()} -> ${response.status()}: ${(await response.text().catch(() => '')).slice(0, 300)}`).toContain(response.status());
  return response;
}

/** Accepts the next window.confirm() and returns the list its message is pushed to (assert it after the action). */
export function acceptNextConfirm(page: Page): string[] {
  const messages: string[] = [];
  page.once('dialog', (d) => {
    messages.push(d.message());
    void d.accept();
  });
  return messages;
}

/** The visible desktop sidebar navigation (the mobile drawer's copy of Sidebar stays hidden at desktop width). */
export const sidebar = (page: Page) => page.locator('nav:visible').first();

/** The labels of the sidebar's links, in order. */
export async function navLabels(page: Page): Promise<string[]> {
  const nav = sidebar(page);
  await expect(nav.getByRole('link').first()).toBeVisible();
  return (await nav.getByRole('link').allInnerTexts()).map((t) => t.replace(/\s+\d+$/, '').trim()).filter(Boolean);
}

// ---------------------------------------------------------------------------------------------
// Database checks (read-only)
// ---------------------------------------------------------------------------------------------
export const membership = (db: Db, orgId: string, userId: unknown) => db.collection('organization_members').findOne({ organizationId: oid(orgId), userId: oid(userId) });

export const userByEmail = (db: Db, email: string) => db.collection('users').findOne({ email: email.toLowerCase() });

export const jobsOf = (db: Db, orgId: string) => db.collection('employer_jobs').find({ organizationId: oid(orgId) }).toArray();

export const candidateByEmail = (db: Db, orgId: string, email: string) => db.collection('employer_candidates').findOne({ organizationId: oid(orgId), email: email.toLowerCase() });

export const applicationById = (db: Db, id: string) => db.collection('employer_job_applications').findOne({ _id: oid(id) });

export const invitationOf = (db: Db, applicationId: string) =>
  db.collection('employer_interview_invitations').find({ applicationId: oid(applicationId) }).sort({ createdAt: -1 }).limit(1).next();

export const hiringInterviewOf = (db: Db, applicationId: string) => db.collection('interviews').findOne({ employerApplicationId: oid(applicationId) });

export { ObjectId };
