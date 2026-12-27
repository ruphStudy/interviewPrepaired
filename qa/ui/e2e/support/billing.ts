/**
 * QA Phase 5 E2E workstream E3 helpers: subscriptions, credits, payments and Super Admin operations.
 *
 * Setup helpers call the REAL backend (organizations, members, Super Admin seed) for steps that are not the
 * subject of a test; DB helpers only read this run's in-memory QA database. Nothing here answers an
 * application API request: the browser always talks to the real backend.
 */
import type { Page, Response } from '@playwright/test';
import type { Db } from '../../../../backend/node_modules/mongodb';
import { expect, stackInfo, ObjectId, mailbox, seed, qaEmail, QA_PASSWORD, type Api, type Account } from './e2e';

export const oid = (id: unknown) => new ObjectId(String(id));

/** Matches a backend response by path (exact, or regex on the full URL) and method. */
export const isApi = (path: string | RegExp, method?: string) => (r: Response) => {
  const url = r.url().split('?')[0];
  const hit = typeof path === 'string' ? url === `${stackInfo().apiBase}${path}` : path.test(url);
  return hit && (!method || r.request().method() === method);
};

// ---------------------------------------------------------------------------------------------
// Accounts and organizations (setup through the real API)
// ---------------------------------------------------------------------------------------------
export async function superAdmin(api: Api, name = 'Priya Raman (Platform Admin)'): Promise<Account> {
  const email = qaEmail('superadmin');
  const { id } = await seed.superAdmin(email, QA_PASSWORD, name);
  const token = await api.login(email);
  return { email, password: QA_PASSWORD, name, token, id };
}

/** An owner creates their own organization through the real self-service endpoint. */
export async function createOrganization(api: Api, owner: Account, type: 'company' | 'institute', name: string): Promise<string> {
  const res = await api.call('POST', '/organizations', { token: owner.token, data: { name, type }, expected: 201 });
  const org = res.body.data.organization ?? res.body.data;
  return String(org.id ?? org._id);
}

/**
 * Adds a member with `role` the way the product does: the owner invites the address, the invitee opens the
 * emailed link and sets a password (public activation endpoint). Returns the member's signed-in account.
 */
export async function addInvitedMember(
  api: Api,
  owner: Account,
  organizationId: string,
  role: 'admin' | 'trainer' | 'recruiter' | 'member',
  name: string
): Promise<Account> {
  const email = qaEmail(role);
  const since = new Date().toISOString();
  await api.call('POST', `/organizations/${organizationId}/invitations`, { token: owner.token, data: { email, role }, expected: [200, 201] });
  const message = await mailbox.waitFor(email, /invited to join/i, { since });
  const token = inviteTokenOf(mailbox.linkIn(message, '/accept-invite/'));
  const res = await api.call('POST', `/organization-invitations/${token}/activate`, { data: { password: QA_PASSWORD }, expected: 200 });
  const id = String(res.body.data.user?._id ?? res.body.data.user?.id);
  return { email, password: QA_PASSWORD, name, token: res.body.data.token, id };
}

export const inviteTokenOf = (link: string) => decodeURIComponent(new URL(link).pathname.split('/accept-invite/')[1]);

// ---------------------------------------------------------------------------------------------
// Database checks (read-only)
// ---------------------------------------------------------------------------------------------
export async function userCredits(db: Db, userId: unknown) {
  const balance = await db.collection('interviewcreditbalances').findOne({ userId: oid(userId) });
  const ledger = await db.collection('interviewcreditledgers').find({ userId: oid(userId) }).sort({ createdAt: 1, _id: 1 }).toArray();
  return { balance: balance ? (balance.balance as number) : 0, ledger };
}

export async function orgCredits(db: Db, organizationId: unknown) {
  const balance = await db.collection('organization_interview_credit_balances').findOne({ organizationId: oid(organizationId) });
  const ledger = await db
    .collection('organization_interview_credit_ledgers')
    .find({ organizationId: oid(organizationId) })
    .sort({ createdAt: 1, _id: 1 })
    .toArray();
  return { balance: balance ? (balance.balance as number) : 0, ledger };
}

export const ordersOfUser = (db: Db, userId: unknown) =>
  db.collection('paymentorders').find({ userId: oid(userId), buyerType: { $ne: 'organization' } }).sort({ createdAt: 1, _id: 1 }).toArray();

export const ordersOfOrg = (db: Db, organizationId: unknown) =>
  db.collection('paymentorders').find({ organizationId: oid(organizationId) }).sort({ createdAt: 1, _id: 1 }).toArray();

export const webhookEventsFor = (db: Db, providerOrderId: string) =>
  db.collection('paymentwebhookevents').find({ providerOrderId }).toArray();

export const adjustmentAudits = (db: Db, filter: Record<string, unknown>) =>
  db.collection('financialadjustmentaudits').find(filter).sort({ createdAt: 1 }).toArray();

// ---------------------------------------------------------------------------------------------
// Browser helpers
// ---------------------------------------------------------------------------------------------
/** What the fake checkout widget does on the next open: pay, fail, or capture without the browser hearing back. */
export async function nextCheckout(page: Page, outcome: 'success' | 'failed' | 'pending' | 'dismiss') {
  await page.evaluate((o) => {
    (window as unknown as { __QA_RZP_OUTCOME: string }).__QA_RZP_OUTCOME = o;
  }, outcome);
}

export async function checkoutsOpened(page: Page): Promise<Array<{ key: string; order_id: string; amount: number; currency: string }>> {
  return page.evaluate(() => (window as unknown as { __QA_RZP_OPENED?: [] }).__QA_RZP_OPENED || []);
}

/** "Print / Save PDF" uses the browser print dialog; record the call instead of opening a native dialog. */
export async function recordPrint(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __QA_PRINTS: number }).__QA_PRINTS = 0;
    window.print = () => {
      (window as unknown as { __QA_PRINTS: number }).__QA_PRINTS += 1;
    };
  });
}

export const printsOf = (page: Page) => page.evaluate(() => (window as unknown as { __QA_PRINTS: number }).__QA_PRINTS);

/** The provider delivers a signed payment.captured webhook for an order (Razorpay calls the backend). */
export async function deliverCaptured(
  rzp: { webhook: (b: unknown) => Promise<{ backendStatus: number; backendBody: string }>; paymentEvent: (...a: any[]) => unknown },
  p: { paymentId: string; providerOrderId: string; amountPaise: number }
) {
  const res = await rzp.webhook(rzp.paymentEvent('payment.captured', { id: p.paymentId, orderId: p.providerOrderId, amountPaise: p.amountPaise }));
  expect(res.backendStatus, `webhook accepted: ${res.backendBody}`).toBe(200);
  return res;
}

export { expect };
