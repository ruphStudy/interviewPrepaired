/**
 * QA Phase 2, group A: background/operational jobs (the work worker.ts schedules) run directly against the
 * in-memory database, plus the Super Admin job console over real HTTP.
 * OperationalJobService.runOnce / scanForExpiredSubscriptions / cleanupExpiredPrivacyExports are the exact calls the
 * worker makes on each tick; here they are invoked once per step so their effects can be asserted.
 */
import { api } from '../helpers/app';
import { createUser, createOrganization, authHeader } from '../helpers/factories';
import { operationalJobService } from '../../../src/services/OperationalJobService';
import { OperationalJob } from '../../../src/models/OperationalJob.model';
import { OperationalJobType } from '../../../src/constants/operationalJob';
import { UserSubscription } from '../../../src/models/UserSubscription.model';
import { UserSubscriptionHistory } from '../../../src/models/UserSubscriptionHistory.model';
import { OrganizationSubscription } from '../../../src/models/OrganizationSubscription.model';
import { PrivacyExportRequest } from '../../../src/models/PrivacyExportRequest.model';
import { PrivacyActionAudit } from '../../../src/models/PrivacyActionAudit.model';
import { EmailSuppression } from '../../../src/models/EmailSuppression.model';
import { Interview } from '../../../src/models/interview.model';
import { PaymentOrder } from '../../../src/models/PaymentOrder.model';
import { userSubscriptionService } from '../../../src/services/UserSubscriptionService';
import { getObjectStorageProvider } from '../../../src/storage';
import { ADMIN_BASE, createSuperAdmin, seedInterview, seedPaymentOrder, installFakePaymentProvider, oid } from '../admin/fixtures';
import { Types } from 'mongoose';

const JOBS = `${ADMIN_BASE}/operational-jobs`;
const past = (ms = 60_000) => new Date(Date.now() - ms);

/** Makes every pending job due now, so the next runOnce() tick can claim it (the backoff schedule is minutes long). */
async function makeDue(): Promise<void> {
  await OperationalJob.updateMany({ status: 'pending' }, { $set: { nextAttemptAt: past() } });
}

/** A user on PRO whose paid period has already ended. */
async function userWithLapsedPro() {
  const user = await createUser({ label: 'lapsed' });
  const sub = await userSubscriptionService.changePlan(user._id.toString(), 'PRO', 'admin');
  await UserSubscription.updateOne({ _id: sub._id }, { $set: { currentPeriodEnd: past(24 * 3600_000) } });
  return { user, subscriptionId: sub._id };
}

afterEach(async () => {
  // Jobs from one test must never be claimed by the next test's runOnce().
  await OperationalJob.updateMany({ status: { $in: ['pending', 'active'] } }, { $set: { status: 'cancelled' } });
});

describe('Enqueue', () => {
  it('[TC-OPS-JOB-001] enqueue is idempotent by key, including two simultaneous enqueues', async () => {
    const params = { jobType: OperationalJobType.STORAGE_DELETE_RETRY, payload: { objectKey: 'qa/idem.txt' }, idempotencyKey: `qa-enqueue-${oid()}` };
    const [a, b] = await Promise.all([operationalJobService.enqueue(params), operationalJobService.enqueue(params)]);
    const c = await operationalJobService.enqueue(params);
    expect(a._id.toString()).toBe(b._id.toString());
    expect(c._id.toString()).toBe(a._id.toString());
    expect(await OperationalJob.countDocuments({ idempotencyKey: params.idempotencyKey })).toBe(1);
    expect(a).toMatchObject({ status: 'pending', attemptCount: 0, maxAttempts: 5, manualRetryCount: 0 });
  });
});

describe('Subscription expiry sweep', () => {
  it('[TC-OPS-JOB-002] the sweep enqueues one job per lapsed paid subscription (twice-run safe); the job expires it and records history once', async () => {
    const { user, subscriptionId } = await userWithLapsedPro();
    const current = await createUser({ label: 'current-pro' });
    await userSubscriptionService.changePlan(current._id.toString(), 'PRO', 'admin');

    await operationalJobService.scanForExpiredSubscriptions();
    await operationalJobService.scanForExpiredSubscriptions();
    const jobs = await OperationalJob.find({ jobType: OperationalJobType.SUBSCRIPTION_EXPIRY, status: 'pending' });
    expect(jobs).toHaveLength(1);
    expect(jobs[0].payload).toEqual({ userId: user._id.toString() });

    await operationalJobService.runOnce();
    expect((await OperationalJob.findById(jobs[0]._id))!.status).toBe('completed');
    expect((await UserSubscription.findById(subscriptionId))!.status).toBe('expired');
    expect(await UserSubscription.findOne({ userId: current._id, planCode: 'PRO' })).toMatchObject({ status: 'active' });
    const history = await UserSubscriptionHistory.find({ userId: user._id, action: 'expired' });
    expect(history).toHaveLength(1);

    // A later sweep finds nothing new and a second tick has nothing to claim.
    await operationalJobService.scanForExpiredSubscriptions();
    await operationalJobService.runOnce();
    expect(await OperationalJob.countDocuments({ jobType: OperationalJobType.SUBSCRIPTION_EXPIRY })).toBe(1);
    expect(await UserSubscriptionHistory.countDocuments({ userId: user._id, action: 'expired' })).toBe(1);
  });

  it('[TC-OPS-JOB-003] an organization subscription past its period end is expired by its own job', async () => {
    const { organization } = await createOrganization();
    const sub = await OrganizationSubscription.create({
      organizationId: organization._id,
      planCode: 'COMPANY_STARTER',
      status: 'active',
      currentPeriodStart: past(40 * 24 * 3600_000),
      currentPeriodEnd: past(24 * 3600_000),
      cancelAtPeriodEnd: false,
      autoRenew: true,
      source: 'contract',
    });
    await operationalJobService.scanForExpiredSubscriptions();
    const job = await OperationalJob.findOne({ jobType: OperationalJobType.ORGANIZATION_SUBSCRIPTION_EXPIRY, status: 'pending' });
    expect(job!.payload).toEqual({ organizationId: organization._id.toString() });
    expect(job!.idempotencyKey).toBe(`organization-subscription-expiry:${organization._id}:${sub.currentPeriodEnd!.getTime()}`);
    await operationalJobService.runOnce();
    expect((await OperationalJob.findById(job!._id))!.status).toBe('completed');
    expect(await OrganizationSubscription.findById(sub._id)).toMatchObject({ status: 'expired', autoRenew: false });
  });

  it('[TC-OPS-JOB-004] two overlapping ticks process each job exactly once', async () => {
    const { user } = await userWithLapsedPro();
    await operationalJobService.scanForExpiredSubscriptions();
    await Promise.all([operationalJobService.runOnce(), operationalJobService.runOnce()]);
    expect(await OperationalJob.countDocuments({ jobType: OperationalJobType.SUBSCRIPTION_EXPIRY, payload: { userId: user._id.toString() }, status: 'completed' })).toBe(1);
    expect(await UserSubscriptionHistory.countDocuments({ userId: user._id, action: 'expired' })).toBe(1);
  });
});

describe('Account deletion job', () => {
  it('[TC-OPS-JOB-005] the queued deletion job removes interview history, suppresses the old address and completes the privacy audit; re-running is harmless', async () => {
    const { token } = await createSuperAdmin();
    const subject = await createUser({ label: 'job-delete' });
    const originalEmail = subject.email;
    await seedInterview(subject);
    await seedInterview(subject);
    const bystander = await createUser({ label: 'job-bystander' });
    await seedInterview(bystander);
    expect((await api().delete(`${ADMIN_BASE}/users/${subject._id}`).set(authHeader(token))).status).toBe(202);

    await operationalJobService.runOnce();
    const job = await OperationalJob.findOne({ idempotencyKey: `account-deletion:${subject._id}` });
    expect(job!.status).toBe('completed');
    expect(await Interview.countDocuments({ userId: subject._id })).toBe(0);
    expect(await Interview.countDocuments({ userId: bystander._id })).toBe(1);
    expect(await EmailSuppression.countDocuments({ normalizedEmail: originalEmail })).toBe(1);
    const audit = await PrivacyActionAudit.findOne({ subjectUserId: subject._id, action: 'deletion_requested' });
    expect(audit!.status).toBe('completed');
    expect(audit!.completedAt).toBeInstanceOf(Date);

    const { accountDeletionService } = await import('../../../src/services/AccountDeletionService');
    await accountDeletionService.processAccountDeletion(subject._id.toString(), originalEmail);
    expect(await EmailSuppression.countDocuments({ normalizedEmail: originalEmail })).toBe(1);
  });
});

describe('Failure handling, retries and dead letters', () => {
  it('[TC-OPS-JOB-006] a permanent (4xx) failure dead-letters at once with the reason recorded and is not retried', async () => {
    const job = await operationalJobService.enqueue({ jobType: OperationalJobType.SUBSCRIPTION_EXPIRY, payload: {} });
    await operationalJobService.runOnce();
    const stored = await OperationalJob.findById(job._id);
    expect(stored).toMatchObject({ status: 'dead_letter', attemptCount: 1, failureMessage: 'SUBSCRIPTION_EXPIRY job payload missing userId' });
    expect(stored!.firstFailedAt).toBeInstanceOf(Date);
  });

  it('[TC-OPS-JOB-007] a transient failure is retried with backoff (not claimable early) until maxAttempts, then dead-lettered', async () => {
    const job = await operationalJobService.enqueue({
      jobType: OperationalJobType.STORAGE_DELETE_RETRY,
      payload: { objectKey: '../../outside-the-storage-root.txt' },
      maxAttempts: 3,
    });
    const t0 = Date.now();
    await operationalJobService.runOnce();
    let stored = await OperationalJob.findById(job._id);
    expect(stored).toMatchObject({ status: 'pending', attemptCount: 1 });
    expect(stored!.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(t0 + 60_000);

    // Not due yet: another tick leaves it alone.
    await operationalJobService.runOnce();
    expect((await OperationalJob.findById(job._id))!.attemptCount).toBe(1);

    await makeDue();
    await operationalJobService.runOnce();
    stored = await OperationalJob.findById(job._id);
    expect(stored).toMatchObject({ status: 'pending', attemptCount: 2 });
    expect(stored!.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(Date.now() + 4 * 60_000);

    await makeDue();
    await operationalJobService.runOnce();
    stored = await OperationalJob.findById(job._id);
    expect(stored).toMatchObject({ status: 'dead_letter', failureCode: 'TransientOperationalError' });
  });

  it('[TC-OPS-JOB-008] payment reconciliation without a provider is retried as transient; with the provider it completes and never alters the order', async () => {
    const buyer = await createUser({ label: 'recon-job' });
    const order = await seedPaymentOrder(buyer, { status: 'payment_pending' });
    const job = await operationalJobService.enqueue({ jobType: OperationalJobType.PAYMENT_RECONCILIATION, payload: { orderId: order._id.toString() } });
    await operationalJobService.runOnce();
    expect(await OperationalJob.findById(job._id)).toMatchObject({ status: 'pending', attemptCount: 1 });

    const fake = installFakePaymentProvider({ paymentStatus: 'captured' });
    try {
      await makeDue();
      await operationalJobService.runOnce();
      expect((await OperationalJob.findById(job._id))!.status).toBe('completed');
      expect((await PaymentOrder.findById(order._id))!.status).toBe('payment_pending');
    } finally {
      fake.restore();
    }
  });
});

describe('Super Admin operational job console', () => {
  it('[TC-OPS-JOB-009] jobs are listed newest first with filters and paging, and the detail shows attempt bookkeeping', async () => {
    const { token } = await createSuperAdmin();
    const a = await OperationalJob.create({ jobType: OperationalJobType.STORAGE_DELETE_RETRY, payload: { objectKey: 'qa/list-a' }, status: 'dead_letter', nextAttemptAt: new Date(), attemptCount: 5, failureCode: 'X' });
    const newest = await OperationalJob.create({ jobType: OperationalJobType.PRIVACY_EXPORT_GENERATION, payload: { exportRequestId: oid() }, status: 'completed', nextAttemptAt: new Date() });
    await OperationalJob.collection.updateOne({ _id: newest._id }, { $set: { createdAt: new Date(Date.now() + 60_000) } });
    const total = await OperationalJob.countDocuments();

    const all = await api().get(JOBS).set(authHeader(token));
    expect(all.status).toBe(200);
    expect(all.body.data).toMatchObject({ page: 1, limit: 20, total });
    expect(all.body.data.jobs[0].jobType).toBe(OperationalJobType.PRIVACY_EXPORT_GENERATION);

    const dead = await api().get(`${JOBS}?status=dead_letter&jobType=STORAGE_DELETE_RETRY`).set(authHeader(token));
    expect(dead.body.data.jobs.map((j: { id: string }) => j.id)).toContain(a._id.toString());
    expect(dead.body.data.jobs.every((j: { status: string; jobType: string }) => j.status === 'dead_letter' && j.jobType === 'STORAGE_DELETE_RETRY')).toBe(true);

    const paged = await api().get(`${JOBS}?limit=1&page=2`).set(authHeader(token));
    expect(paged.body.data.jobs).toHaveLength(1);

    const detail = await api().get(`${JOBS}/${a._id}`).set(authHeader(token));
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({ id: a._id.toString(), status: 'dead_letter', attemptCount: 5, failureCode: 'X', payload: { objectKey: 'qa/list-a' }, manualRetryCount: 0 });

    expect((await api().get(`${JOBS}?status=stuck`).set(authHeader(token))).status).toBe(400);
    expect((await api().get(`${JOBS}?jobType=SEND_SPAM`).set(authHeader(token))).status).toBe(400);
    const missing = await api().get(`${JOBS}/${oid()}`).set(authHeader(token));
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('JOB_NOT_FOUND');
  });

  it('[TC-OPS-JOB-010] manual retry re-runs only a dead-lettered job with its own stored payload (body ignored), records the admin, and the next tick completes it', async () => {
    const { user: admin, token } = await createSuperAdmin();
    const key = `qa-phase2-ops/${new Types.ObjectId()}/retry-me.txt`;
    const provider = getObjectStorageProvider()!;
    await provider.uploadObject({ objectKey: key, body: Buffer.from('QA'), contentType: 'text/plain' });
    const job = await OperationalJob.create({ jobType: OperationalJobType.STORAGE_DELETE_RETRY, payload: { objectKey: key }, status: 'dead_letter', nextAttemptAt: past(), attemptCount: 5, maxAttempts: 5 });

    const res = await api()
      .post(`${JOBS}/${job._id}/retry`)
      .set(authHeader(token))
      .send({ reason: 'Storage recovered', jobType: 'ACCOUNT_DELETION', payload: { userId: admin._id.toString() } });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'pending', manualRetryCount: 1, adminReviewStatus: 'retried', lastRetriedByAdminUserId: admin._id.toString(), jobType: 'STORAGE_DELETE_RETRY', payload: { objectKey: key } });

    const again = await api().post(`${JOBS}/${job._id}/retry`).set(authHeader(token)).send({});
    expect(again.status).toBe(400);
    expect(again.body.code).toBe('JOB_RETRY_NOT_ALLOWED');

    await operationalJobService.runOnce();
    expect((await OperationalJob.findById(job._id))!.status).toBe('completed');
    expect((await provider.headObject(key)).exists).toBe(false);
    expect(await OperationalJob.countDocuments({ jobType: OperationalJobType.ACCOUNT_DELETION, 'payload.userId': admin._id.toString() })).toBe(0);

    expect((await api().post(`${JOBS}/${oid()}/retry`).set(authHeader(token)).send({})).status).toBe(404);
    expect((await api().post(`${JOBS}/bad/retry`).set(authHeader(token)).send({})).status).toBe(400);
  });
});

describe('Privacy export retention sweep', () => {
  it('[TC-OPS-JOB-011] expired completed exports lose their stored archive and become expired; unexpired ones are kept; a second sweep changes nothing', async () => {
    const provider = getObjectStorageProvider()!;
    const user = await createUser({ label: 'export-retention' });
    const other = await createUser({ label: 'export-keep' });
    const oldKey = `qa-phase2-ops/${new Types.ObjectId()}/export-old.zip`;
    const freshKey = `qa-phase2-ops/${new Types.ObjectId()}/export-fresh.zip`;
    await provider.uploadObject({ objectKey: oldKey, body: Buffer.from('old'), contentType: 'application/zip' });
    await provider.uploadObject({ objectKey: freshKey, body: Buffer.from('fresh'), contentType: 'application/zip' });
    try {
      const expired = await PrivacyExportRequest.create({ userId: user._id, status: 'completed', objectKey: oldKey, storageProvider: 'local', checksumSha256: 'abc', completedAt: past(8 * 24 * 3600_000), expiresAt: past() });
      const fresh = await PrivacyExportRequest.create({ userId: other._id, status: 'completed', objectKey: freshKey, storageProvider: 'local', completedAt: new Date(), expiresAt: new Date(Date.now() + 24 * 3600_000) });

      await operationalJobService.cleanupExpiredPrivacyExports();
      const e = await PrivacyExportRequest.findById(expired._id).lean();
      expect(e!.status).toBe('expired');
      expect(e!.objectKey).toBeUndefined();
      expect(e!.checksumSha256).toBeUndefined();
      expect((await provider.headObject(oldKey)).exists).toBe(false);
      expect(await PrivacyExportRequest.findById(fresh._id)).toMatchObject({ status: 'completed', objectKey: freshKey });
      expect((await provider.headObject(freshKey)).exists).toBe(true);

      await operationalJobService.cleanupExpiredPrivacyExports();
      expect((await PrivacyExportRequest.findById(expired._id))!.status).toBe('expired');
      expect((await PrivacyExportRequest.findById(fresh._id))!.status).toBe('completed');
    } finally {
      await provider.deleteObject(freshKey);
      await provider.deleteObject(oldKey);
    }
  });
});
