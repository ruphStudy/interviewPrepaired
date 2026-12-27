/**
 * QA Phase 2, group A: every /api/v1/admin route refuses non-admins with the REAL guards (no tagged doubles), and a
 * refused mutation leaves no trace in the database. Targets are real records, so a guard gap would show up as a
 * changed row, not only as a status code.
 */
import fs from 'fs';
import path from 'path';
import { api } from '../helpers/app';
import { createUser, createOrganization, authHeader, tokenFor } from '../helpers/factories';
import { User } from '../../../src/models/user.model';
import Organization from '../../../src/models/Organization.model';
import { Interview } from '../../../src/models/interview.model';
import { PaymentOrder } from '../../../src/models/PaymentOrder.model';
import { OrganizationContract } from '../../../src/models/OrganizationContract.model';
import { OrganizationManualPayment } from '../../../src/models/OrganizationManualPayment.model';
import { OperationalJob } from '../../../src/models/OperationalJob.model';
import { InterviewCreditLedger } from '../../../src/models/InterviewCreditLedger.model';
import { UserSubscription } from '../../../src/models/UserSubscription.model';
import { OperationalJobType } from '../../../src/constants/operationalJob';
import { InterviewReportRetryAudit } from '../../../src/models/InterviewReportRetryAudit.model';
import { ADMIN_BASE, createSuperAdmin, seedInterview, seedPaymentOrder } from './fixtures';
import { Types } from 'mongoose';

interface InventoryRoute {
  method: string;
  path: string;
  guards: string;
}

const inventory: InventoryRoute[] = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../../../qa/catalog/route-inventory.json'), 'utf8')
).routes.filter((r: InventoryRoute) => r.path.startsWith(`${ADMIN_BASE}/`));

interface Targets {
  userId: string;
  orgId: string;
  interviewId: string;
  orderId: string;
  contractId: string;
  jobId: string;
  deliveryId: string;
}

function urlFor(route: InventoryRoute, t: Targets): string {
  return route.path
    .replace(/\/users\/:id\b/, `/users/${t.userId}`)
    .replace(/\/interviews\/:id\b/, `/interviews/${t.interviewId}`)
    .replace(':userId', t.userId)
    .replace(':interviewId', t.interviewId)
    .replace(':organizationId', t.orgId)
    .replace(':contractId', t.contractId)
    .replace(':orderId', t.orderId)
    .replace(':jobId', t.jobId)
    .replace(':deliveryId', t.deliveryId);
}

/** A plausible, valid body for each mutating route, so a missing guard could not hide behind validation. */
function bodyFor(route: InventoryRoute): Record<string, unknown> {
  if (route.path.endsWith('/credits/adjust')) return { amount: 50, reason: 'guard probe', idempotencyKey: 'guard-probe-key' };
  if (route.path.endsWith('/subscription/plan')) return { planCode: 'PREMIUM' };
  if (route.path.endsWith('/refund')) return { reason: 'guard probe' };
  if (route.path.endsWith('/report/retry')) return { reason: 'guard probe retry' };
  if (route.path.endsWith('/contracts')) return { startDate: '2027-01-01', billingModel: 'prepaid', creditAllowance: 100 };
  if (route.path.endsWith('/manual-payments')) return { method: 'offline', amountPaise: 100, paymentDate: '2027-01-01' };
  if (route.path.endsWith('/change-owner')) return { email: 'guard-probe@qa.example.com' };
  if (route.path === `${ADMIN_BASE}/organizations`) return { name: 'QA Guard Probe', type: 'company', ownerEmail: 'guard-probe@qa.example.com', idempotencyKey: 'guard-probe' };
  if (route.path === `${ADMIN_BASE}/users/:id`) return { role: 'admin', isActive: false };
  return {};
}

async function seedTargets(): Promise<Targets> {
  const subject = await createUser({ label: 'acl-subject' });
  const { organization } = await createOrganization();
  const interview = await seedInterview(subject);
  const order = await seedPaymentOrder(subject);
  const admin = await createUser({ label: 'acl-seed-admin', role: 'admin' });
  const contract = await OrganizationContract.create({
    organizationId: organization._id,
    contractCode: `CONTRACT-QA${Date.now().toString(16).toUpperCase()}`,
    status: 'draft',
    startDate: new Date('2027-01-01'),
    billingModel: 'prepaid',
    creditAllowance: 100,
    createdByAdminUserId: admin._id,
  });
  const job = await OperationalJob.create({
    jobType: OperationalJobType.SUBSCRIPTION_EXPIRY,
    payload: { userId: subject._id.toString() },
    status: 'dead_letter',
    maxAttempts: 5,
    nextAttemptAt: new Date(),
  });
  return {
    userId: subject._id.toString(),
    orgId: organization._id.toString(),
    interviewId: interview._id.toString(),
    orderId: order._id.toString(),
    contractId: contract._id.toString(),
    jobId: job._id.toString(),
    deliveryId: new Types.ObjectId().toString(),
  };
}

async function expectTargetsUntouched(t: Targets): Promise<void> {
  expect(await User.findById(t.userId)).toMatchObject({ role: 'user', isActive: true, isDeleted: false });
  expect((await Organization.findById(t.orgId))!.status).toBe('active');
  expect(await Interview.findById(t.interviewId)).not.toBeNull();
  expect((await PaymentOrder.findById(t.orderId))!.status).toBe('paid');
  expect((await OrganizationContract.findById(t.contractId))!.status).toBe('draft');
  expect(await OrganizationContract.countDocuments({ organizationId: t.orgId })).toBe(1);
  expect(await OrganizationManualPayment.countDocuments({ organizationId: t.orgId })).toBe(0);
  expect((await OperationalJob.findById(t.jobId))!.status).toBe('dead_letter');
  expect(await InterviewCreditLedger.countDocuments({ userId: t.userId })).toBe(0);
  expect(await UserSubscription.countDocuments({ userId: t.userId })).toBe(0);
  expect(await Organization.countDocuments({ name: 'QA Guard Probe' })).toBe(0);
  expect(await InterviewReportRetryAudit.countDocuments({ interviewId: t.interviewId })).toBe(0);
}

describe('Admin route guards with real middleware', () => {
  it('[TC-ADM-ACL-001] the route inventory lists the 51 admin routes this suite probes (46 plus the 4 Phase 2D audited credit and refund-review routes and the QA-6C report retry)', () => {
    expect(inventory).toHaveLength(51);
    expect(inventory.every((r) => r.guards.includes('role:admin'))).toBe(true);
  });

  it('[TC-ADM-ACL-002] an organization owner (non-admin user) is refused with 403 on every admin route, and nothing changes', async () => {
    const targets = await seedTargets();
    const ownerOfTarget = (await Organization.findById(targets.orgId))!.ownerUserId;
    const ownerToken = await tokenFor((await User.findById(ownerOfTarget))!);
    const outcomes: string[] = [];
    for (const route of inventory) {
      const url = urlFor(route, targets);
      const method = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'delete';
      const res = await api()[method](url).set(authHeader(ownerToken)).send(bodyFor(route));
      if (res.status !== 403 || res.body.message !== "User role 'user' is not authorized to access this route") outcomes.push(`${route.method} ${route.path} -> ${res.status}`);
    }
    expect(outcomes).toEqual([]);
    await expectTargetsUntouched(targets);
  });

  it('[TC-ADM-ACL-003] a guest (no token) is refused with 401 on every mutating admin route, and nothing changes', async () => {
    const targets = await seedTargets();
    const mutating = inventory.filter((r) => r.method !== 'GET');
    expect(mutating.length).toBeGreaterThan(15);
    const outcomes: string[] = [];
    for (const route of mutating) {
      const method = route.method.toLowerCase() as 'post' | 'put' | 'delete';
      const res = await api()[method](urlFor(route, targets)).send(bodyFor(route));
      if (res.status !== 401) outcomes.push(`${route.method} ${route.path} -> ${res.status}`);
    }
    expect(outcomes).toEqual([]);
    await expectTargetsUntouched(targets);
  });

  it('[TC-ADM-ACL-004] a deactivated admin, a deleted admin and a signed-out admin session are all refused with 401', async () => {
    const { user: inactive, token: inactiveToken } = await createSuperAdmin('acl-inactive');
    await User.updateOne({ _id: inactive._id }, { $set: { isActive: false } });
    const r1 = await api().get(`${ADMIN_BASE}/dashboard`).set(authHeader(inactiveToken));
    expect(r1.status).toBe(401);
    expect(r1.body.code).toBe('ACCOUNT_INACTIVE');

    const { user: deleted, token: deletedToken } = await createSuperAdmin('acl-deleted');
    await User.updateOne({ _id: deleted._id }, { $set: { isDeleted: true, isActive: false } });
    const r2 = await api().get(`${ADMIN_BASE}/users`).set(authHeader(deletedToken));
    expect(r2.status).toBe(401);
    expect(r2.body.code).toBe('AUTH_SESSION_REVOKED');

    const { token: outToken } = await createSuperAdmin('acl-logout');
    expect((await api().post('/api/v1/auth/logout').set(authHeader(outToken))).status).toBe(200);
    const r3 = await api().get(`${ADMIN_BASE}/users`).set(authHeader(outToken));
    expect(r3.status).toBe(401);
    expect(r3.body.code).toBe('AUTH_SESSION_REVOKED');

    const forged = await api().get(`${ADMIN_BASE}/users`).set(authHeader('not.a.jwt'));
    expect(forged.status).toBe(401);
  });
});
