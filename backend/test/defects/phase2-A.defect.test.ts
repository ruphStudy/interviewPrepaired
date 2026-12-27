/**
 * QA Phase 2, group A (Super Admin, operations, AI usage): regression tests for OPEN defects.
 * Each test asserts the CORRECT behaviour, so it fails until the defect is fixed. Placeholder bug ids
 * (QA-BL-P2-A<n>) are renumbered centrally.
 */
import { api } from '../api/helpers/app';
import { createUser, createOrganization, authHeader, testEmail } from '../api/helpers/factories';
import { captureEmails, EmailSink } from '../api/helpers/emailSink';
import { ADMIN_BASE, createSuperAdmin, seedInterview, seedPaymentOrder, installFakePaymentProvider, oid } from '../api/admin/fixtures';
import { User } from '../../src/models/user.model';
import Organization from '../../src/models/Organization.model';
import { PrivacyActionAudit } from '../../src/models/PrivacyActionAudit.model';
import { UserSubscription } from '../../src/models/UserSubscription.model';
import { OrganizationSubscription } from '../../src/models/OrganizationSubscription.model';
import { OrganizationContract } from '../../src/models/OrganizationContract.model';
import { OrganizationManualPayment } from '../../src/models/OrganizationManualPayment.model';
import { PaymentOrder } from '../../src/models/PaymentOrder.model';
import { OperationalJob } from '../../src/models/OperationalJob.model';
import { EmailDelivery } from '../../src/models/EmailDelivery.model';
import { OperationalJobType } from '../../src/constants/operationalJob';
import { OrganizationStatus } from '../../src/constants/organization';
import { EmailTemplateCode } from '../../src/constants/email';
import { interviewCreditService } from '../../src/services/InterviewCreditService';
import { operationalJobService } from '../../src/services/OperationalJobService';
import { emailRetryService } from '../../src/services/EmailRetryService';
import { raceBarrier, restoreRaceBarriers, sameId } from './helpers/raceBarrier';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => {
  mail.restore();
  restoreRaceBarriers();
});

describe('Phase 2 group A open defects', () => {
  it('[TC-ADM-USR-019] QA-BL-078: admin user search and interview topic filter treat text literally (searching "C++" is not a 500)', async () => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'regex', name: 'QA C++ Developer' });
    await seedInterview(user, { topic: 'C++ memory model' });
    const users = await api().get(`${ADMIN_BASE}/users?search=${encodeURIComponent('C++')}`).set(authHeader(token));
    expect(users.status).toBe(200);
    expect(users.body.data.users.map((u: { _id: string }) => u._id)).toEqual([user._id.toString()]);
    const interviews = await api().get(`${ADMIN_BASE}/interviews?topic=${encodeURIComponent('C++')}`).set(authHeader(token));
    expect(interviews.status).toBe(200);
    expect(interviews.body.data.pagination.total).toBe(1);
  });

  it('[TC-ADM-USR-020] QA-BL-055: the only Super Admin cannot demote or deactivate their own account', async () => {
    const { user: admin, token } = await createSuperAdmin('sole-admin');
    await User.updateMany({ role: 'admin', _id: { $ne: admin._id } }, { $set: { role: 'user' } });
    const demote = await api().put(`${ADMIN_BASE}/users/${admin._id}`).set(authHeader(token)).send({ role: 'user' });
    expect(demote.status).toBe(400);
    const deactivate = await api().put(`${ADMIN_BASE}/users/${admin._id}`).set(authHeader(token)).send({ isActive: false });
    expect(deactivate.status).toBe(400);
    expect(await User.findById(admin._id)).toMatchObject({ role: 'admin', isActive: true });
    expect(await User.countDocuments({ role: 'admin', isActive: true })).toBe(1);
  });

  it('[TC-ADM-USR-021] QA-BL-104: two simultaneous admin deletions of one account write a single deletion audit entry', async () => {
    const { token } = await createSuperAdmin();
    const subject = await createUser({ label: 'double-delete' });
    // Deterministic interleaving: both deletions must pass the "already deleted?" check before either writes its audit.
    raceBarrier({ model: 'PrivacyActionAudit', op: 'save', isNew: true, where: (d) => sameId(d.get('subjectUserId'), subject._id) });
    const results = await Promise.all([
      api().delete(`${ADMIN_BASE}/users/${subject._id}`).set(authHeader(token)),
      api().delete(`${ADMIN_BASE}/users/${subject._id}`).set(authHeader(token)),
    ]);
    expect(results.map((r) => r.status)).toEqual([202, 202]);
    expect(await PrivacyActionAudit.countDocuments({ subjectUserId: subject._id, action: 'deletion_requested' })).toBe(1);
  });

  it('[TC-ADM-BIL-012] QA-BL-051: an idempotency key already used for one user does not swallow (and leak) another user\'s credit adjustment', async () => {
    const { token } = await createSuperAdmin();
    const a = await createUser({ label: 'idem-a' });
    const b = await createUser({ label: 'idem-b' });
    const first = await api().post(`${ADMIN_BASE}/users/${a._id}/credits/adjust`).set(authHeader(token)).send({ amount: 7, reason: 'Ticket 1', idempotencyKey: 'support-ticket-1' });
    expect(first.status).toBe(200);
    // QA-BL-318 (QA-5B): reuse for another user is an explicit 409 (not swallowed, nothing of A disclosed); a new key applies.
    const second = await api().post(`${ADMIN_BASE}/users/${b._id}/credits/adjust`).set(authHeader(token)).send({ amount: 2, reason: 'Ticket 1 follow-up', idempotencyKey: 'support-ticket-1' });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(JSON.stringify(second.body)).not.toContain('Ticket 1"');
    expect(await interviewCreditService.getBalance(b._id.toString())).toBe(0);
    const fresh = await api().post(`${ADMIN_BASE}/users/${b._id}/credits/adjust`).set(authHeader(token)).send({ amount: 2, reason: 'Ticket 1 follow-up', idempotencyKey: 'support-ticket-1b' });
    expect(fresh.status).toBe(200);
    expect(fresh.body.data).toMatchObject({ amount: 2, balanceAfter: 2, description: 'Ticket 1 follow-up' });
    expect(await interviewCreditService.getBalance(b._id.toString())).toBe(2);
    expect(await interviewCreditService.getBalance(a._id.toString())).toBe(7);
  });

  it('[TC-ADM-BIL-013] QA-BL-056: two simultaneous admin plan changes leave one active subscription and grant the plan credits once', async () => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'plan-race' });
    // Deterministic interleaving: both plan changes must read the current subscription before either creates the new one.
    raceBarrier({ model: 'UserSubscription', op: 'save', isNew: true, where: (d) => sameId(d.get('userId'), user._id) });
    const results = await Promise.all([
      api().post(`${ADMIN_BASE}/users/${user._id}/subscription/plan`).set(authHeader(token)).send({ planCode: 'PRO' }),
      api().post(`${ADMIN_BASE}/users/${user._id}/subscription/plan`).set(authHeader(token)).send({ planCode: 'PRO' }),
    ]);
    expect(results.some((r) => r.status === 200)).toBe(true);
    expect(await UserSubscription.countDocuments({ userId: user._id, status: 'active' })).toBe(1);
    expect(await interviewCreditService.getBalance(user._id.toString())).toBe(10);
  });

  it('[TC-ADM-ORG-017] QA-BL-057: an owner change refused for a suspended organization leaves ownership and memberships unchanged', async () => {
    const { token } = await createSuperAdmin();
    const { organization, owner } = await createOrganization({ status: OrganizationStatus.SUSPENDED });
    const newEmail = testEmail('suspended-transfer');
    const res = await api().post(`${ADMIN_BASE}/organizations/${organization._id}/change-owner`).set(authHeader(token)).send({ email: newEmail });
    expect(res.status).toBe(409);
    expect((await Organization.findById(organization._id))!.ownerUserId.toString()).toBe(owner._id.toString());
    expect(await User.countDocuments({ email: newEmail })).toBe(0);
  });

  it('[TC-ADM-ORG-018] QA-BL-080: a provisioning request that fails validation creates no owner account and its idempotency key can be retried', async () => {
    const { token } = await createSuperAdmin();
    const ownerEmail = testEmail('failed-provisioning');
    const bad = await api()
      .post(`${ADMIN_BASE}/organizations`)
      .set(authHeader(token))
      .send({ name: 'QA Failed Provisioning', type: 'company', ownerEmail, companyProfile: { companySize: 'gigantic' }, idempotencyKey: 'qa-failed-provisioning' });
    expect(bad.status).toBe(400);
    expect(await User.countDocuments({ email: ownerEmail })).toBe(0);
    const retry = await api()
      .post(`${ADMIN_BASE}/organizations`)
      .set(authHeader(token))
      .send({ name: 'QA Failed Provisioning', type: 'company', ownerEmail, idempotencyKey: 'qa-failed-provisioning' });
    expect(retry.status).toBe(201);
  });

  it('[TC-ADM-ORG-019] QA-BL-071: a plan code outside the organization plan catalogue never becomes an active organization subscription', async () => {
    const { token } = await createSuperAdmin();
    const created = await api()
      .post(`${ADMIN_BASE}/organizations`)
      .set(authHeader(token))
      .send({ name: 'QA Bogus Plan Co', type: 'company', ownerEmail: testEmail('bogus-plan'), planCode: 'NOT_A_PLAN', idempotencyKey: 'qa-bogus-plan' });
    expect(created.status).toBe(201);
    expect(await OrganizationSubscription.countDocuments({ organizationId: created.body.data.organization.id, planCode: 'NOT_A_PLAN' })).toBe(0);

    const { organization } = await createOrganization();
    const contract = await api()
      .post(`${ADMIN_BASE}/organizations/${organization._id}/contracts`)
      .set(authHeader(token))
      .send({ startDate: '2027-01-01', billingModel: 'annual', planCode: 'NOT_A_PLAN' });
    expect(contract.status).toBe(400);
  });

  it('[TC-ADM-CON-009] QA-BL-081: contracts and manual payments cannot be recorded against an organization that does not exist', async () => {
    const { token } = await createSuperAdmin();
    const ghost = oid();
    const c = await api().post(`${ADMIN_BASE}/organizations/${ghost}/contracts`).set(authHeader(token)).send({ startDate: '2027-01-01', billingModel: 'annual' });
    const p = await api().post(`${ADMIN_BASE}/organizations/${ghost}/manual-payments`).set(authHeader(token)).send({ method: 'invoice', amountPaise: 100, paymentDate: '2027-01-01' });
    expect([c.status, p.status]).toEqual([404, 404]);
    expect(await OrganizationContract.countDocuments({ organizationId: ghost })).toBe(0);
    expect(await OrganizationManualPayment.countDocuments({ organizationId: ghost })).toBe(0);
  });

  it('[TC-ADM-CON-010] QA-BL-079: a manual payment cannot reference another organization\'s contract', async () => {
    const { token } = await createSuperAdmin();
    const { organization: a } = await createOrganization();
    const { organization: b } = await createOrganization();
    const contract = await api().post(`${ADMIN_BASE}/organizations/${a._id}/contracts`).set(authHeader(token)).send({ startDate: '2027-01-01', billingModel: 'annual' });
    const res = await api()
      .post(`${ADMIN_BASE}/organizations/${b._id}/manual-payments`)
      .set(authHeader(token))
      .send({ method: 'invoice', amountPaise: 100, paymentDate: '2027-01-01', contractId: contract.body.data.id });
    expect(res.status).toBe(400);
    expect(await OrganizationManualPayment.countDocuments({ organizationId: b._id })).toBe(0);
  });

  it('[TC-ADM-CON-011] QA-BL-102: a cancelled contract cannot be re-labelled expired, and a draft cannot be expired without ever being active', async () => {
    const { token } = await createSuperAdmin();
    const { organization } = await createOrganization();
    const base = `${ADMIN_BASE}/organizations/${organization._id}/contracts`;
    const cancelled = (await api().post(base).set(authHeader(token)).send({ startDate: '2027-01-01', billingModel: 'annual' })).body.data.id;
    await api().post(`${base}/${cancelled}/cancel`).set(authHeader(token));
    expect((await api().post(`${base}/${cancelled}/expire`).set(authHeader(token))).status).toBe(409);
    expect((await OrganizationContract.findById(cancelled))!.status).toBe('cancelled');
    const draft = (await api().post(base).set(authHeader(token)).send({ startDate: '2027-01-01', billingModel: 'annual' })).body.data.id;
    expect((await api().post(`${base}/${draft}/expire`).set(authHeader(token))).status).toBe(409);
  });

  it('[TC-ADM-PAY-012] QA-BL-054: two simultaneous partial refunds are both reflected locally (no lost update against the provider)', async () => {
    const { token } = await createSuperAdmin();
    const buyer = await createUser({ label: 'refund-race' });
    const order = await seedPaymentOrder(buyer, { purchaseType: 'subscription', planCode: 'BASIC', amountPaise: 30000 });
    const fake = installFakePaymentProvider({ refundDelayMs: 50 });
    // Deterministic interleaving: both refunds must load the order before either persists its refunded amount.
    raceBarrier({ model: 'PaymentOrder', op: 'save', where: (d) => sameId(d._id, order._id) });
    try {
      await Promise.all([1, 2].map(() => api().post(`${ADMIN_BASE}/payment-orders/${order._id}/refund`).set(authHeader(token)).send({ amountPaise: 10000, reason: 'race' })));
      const providerTotal = fake.state.refunds.reduce((s, r) => s + (r.amountPaise ?? 0), 0);
      expect((await PaymentOrder.findById(order._id))!.refundedAmountPaise).toBe(providerTotal);
    } finally {
      fake.restore();
    }
  });

  it('[TC-ADM-PAY-013] QA-BL-083: a payment-provider refund failure is reported as a 502 provider error, not an unhandled 500', async () => {
    const { token } = await createSuperAdmin();
    const buyer = await createUser({ label: 'refund-502' });
    const order = await seedPaymentOrder(buyer);
    const fake = installFakePaymentProvider({ failRefund: true });
    try {
      const res = await api().post(`${ADMIN_BASE}/payment-orders/${order._id}/refund`).set(authHeader(token)).send({ reason: 'provider down' });
      expect(res.status).toBe(502);
      expect(res.body.message).not.toContain('QA provider refund failure');
    } finally {
      fake.restore();
    }
  });

  it('[TC-ADM-ANL-002] QA-BL-103: a perfect 10 score is counted in the top score bucket, not "Other"', async () => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'perfect' });
    await seedInterview(user, { status: 'evaluated', averageOverallScore: 10 });
    const res = await api().get(`${ADMIN_BASE}/analytics`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data.scoreDistribution.find((b: { _id: unknown }) => b._id === 'Other')).toBeUndefined();
  });

  it('[TC-OPS-JOB-012] QA-BL-070: an operational job left "active" by a crashed worker is reclaimed and completed by a later tick', async () => {
    const job = await OperationalJob.create({
      jobType: OperationalJobType.STORAGE_DELETE_RETRY,
      payload: { objectKey: 'qa-phase2-defects/already-gone.txt' },
      status: 'active',
      nextAttemptAt: new Date(Date.now() - 3 * 3600_000),
    });
    await OperationalJob.collection.updateOne({ _id: job._id }, { $set: { updatedAt: new Date(Date.now() - 3 * 3600_000) } });
    await operationalJobService.runOnce();
    expect((await OperationalJob.findById(job._id))!.status).toBe('completed');
  });

  it('[TC-OPS-EML-007] QA-BL-070: an email delivery left "sending" by a crashed worker is retried by a later tick', async () => {
    const delivery = await EmailDelivery.create({
      recipient: testEmail('stuck-sending'),
      recipientHash: 'qa-hash',
      templateCode: EmailTemplateCode.PASSWORD_RESET,
      status: 'sending',
      provider: 'dev-console',
      subjectSnapshot: 'QA stuck',
      attemptCount: 1,
      maxAttempts: 5,
      idempotencyKey: `qa-stuck-sending-${oid()}`,
      pendingContent: { html: '<p>QA</p>', text: 'QA' },
      nextAttemptAt: new Date(Date.now() - 3 * 3600_000),
    });
    await EmailDelivery.collection.updateOne({ _id: delivery._id }, { $set: { updatedAt: new Date(Date.now() - 3 * 3600_000) } });
    await emailRetryService.runOnce();
    expect((await EmailDelivery.findById(delivery._id))!.status).toBe('sent');
  });

  it('[TC-OPS-JOB-013] QA-BL-113: a job dead-lettered after exhausting transient retries reports every attempt it made', async () => {
    const job = await operationalJobService.enqueue({
      jobType: OperationalJobType.STORAGE_DELETE_RETRY,
      payload: { objectKey: '../../outside-root-defect.txt' },
      maxAttempts: 2,
    });
    await operationalJobService.runOnce();
    await OperationalJob.updateOne({ _id: job._id }, { $set: { nextAttemptAt: new Date(Date.now() - 1000) } });
    await operationalJobService.runOnce();
    expect(await OperationalJob.findById(job._id).lean()).toMatchObject({ status: 'dead_letter', attemptCount: 2, maxAttempts: 2 });
  });
});
