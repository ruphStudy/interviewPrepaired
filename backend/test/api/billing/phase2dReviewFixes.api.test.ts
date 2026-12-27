/**
 * QA Phase 2D — review fixes for the refund credit review and the organization credit adjustment:
 *  QA-BL-133 (refund credit review): once a Super Admin decision exists, a reopened review or a
 *    duplicate/redelivered refund event never runs the automatic removal again; the removal bound
 *    counts removals found in the ledger (not only the order metadata); a stale re-claim whose
 *    decision differs from what an interrupted attempt already removed is refused (409).
 *  QA-BL-134 (credit adjustment audit/idempotency): a reused adjustment/grant idempotency key with a
 *    different amount or organization is refused (409 IDEMPOTENCY_KEY_CONFLICT); the audit row is
 *    written (pending) before the ledger change and finalized after it; the reconciliation report
 *    lists pending rows left by an interruption.
 *
 * MOCKED-PROVIDER COVERAGE: Razorpay is faked at its network boundary only (fakeRazorpay).
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createOrganization, createUserWithToken } from '../helpers/factories';
import { ADMIN_BASE, createSuperAdmin } from '../admin/fixtures';
import { installFakeRazorpay, FakeRazorpay, refundEvent } from './fakeRazorpay';
import { sendRazorpayWebhook, purchase } from './flows';
import { OrganizationType } from '../../../src/constants/organization';
import { CREDIT_REVIEW_CLAIM_STALE_MS, FINANCIAL_AUDIT_PENDING_STALE_MS } from '../../../src/constants/billing';
import { PaymentOrder } from '../../../src/models/PaymentOrder.model';
import { InterviewCreditLedger } from '../../../src/models/InterviewCreditLedger.model';
import { InterviewCreditBalance } from '../../../src/models/InterviewCreditBalance.model';
import { OrganizationInterviewCreditLedger } from '../../../src/models/OrganizationInterviewCreditLedger.model';
import { FinancialAdjustmentAudit, beginFinancialAdjustment } from '../../../src/models/FinancialAdjustmentAudit.model';
import OrganizationMember from '../../../src/models/OrganizationMember.model';
import { OrganizationMemberRole, OrganizationMemberStatus } from '../../../src/constants/organizationMember';
import { interviewCreditService } from '../../../src/services/InterviewCreditService';
import { organizationInterviewCreditService } from '../../../src/services/OrganizationInterviewCreditService';
import { buildFinancialReconciliationReport } from '../../../src/migrations/financialReconciliationReport';

let rz: FakeRazorpay;
beforeEach(() => {
  rz = installFakeRazorpay();
});
afterEach(() => {
  rz.restore();
  jest.restoreAllMocks();
});

const SMALL_CREDITS = 5;
const balanceOf = async (userId: Types.ObjectId) => (await InterviewCreditBalance.findOne({ userId }))?.balance ?? 0;
const orgBalanceOf = (organizationId: Types.ObjectId) => organizationInterviewCreditService.getBalance(organizationId.toString());
const orderOf = async (id: string) => (await PaymentOrder.findById(id).lean())!;
const me = (token: string) => api().get('/api/v1/subscription/me').set(authHeader(token));
const deliver = async (body: string) => {
  const res = await sendRazorpayWebhook(body, rz.signWebhook(body));
  expect(res.status).toBe(200);
  return res;
};
const redelivered = (body: string) => body.replace('"entity":"event"', '"entity":"event","redelivery":1');
const resolve = (adminToken: string, orderId: string, body: Record<string, unknown>) =>
  api().post(`${ADMIN_BASE}/payment-orders/${orderId}/refund-credit-review/resolve`).set(authHeader(adminToken)).send(body);
const listReviews = (adminToken: string) => api().get(`${ADMIN_BASE}/payment-orders/refund-credit-reviews`).set(authHeader(adminToken));
const refundLedgerRows = (orderId: string) =>
  InterviewCreditLedger.find({ idempotencyKey: { $in: [`refund-credit-removal:${orderId}`, new RegExp(`^refund-credit-review:${orderId}:`)] } }).lean();
/** Calls the real (unmocked) model method from inside a spy. */
type PassThrough = (...args: unknown[]) => Promise<unknown>;
const futureReport = () => buildFinancialReconciliationReport({ now: new Date(Date.now() + FINANCIAL_AUDIT_PENDING_STALE_MS + 60_000) });

/** A user who bought the SMALL pack (1 free + 5) and also holds 20 unrelated credits. */
async function buyerWithUnrelatedCredits(label: string) {
  const u = await createUserWithToken({ label });
  expect((await me(u.token)).status).toBe(200);
  const { order, payment } = await purchase(rz, u.token, { pack: 'SMALL' });
  await interviewCreditService.adjustCredits({ userId: u.user._id.toString(), amount: 20, reason: 'unrelated goodwill', idempotencyKey: `unrelated-${label}` });
  expect(await balanceOf(u.user._id)).toBe(1 + SMALL_CREDITS + 20);
  return { ...u, order, payment };
}

describe('QA-BL-133 — refund credit review: automation never overrides a manual decision', () => {
  it('[TC-FIN-P2D-RF-001] a reopened review plus a duplicate refund event removes nothing automatically: unrelated credits stay, creditsRemoved is kept, the review stays open and the next decision is bounded by what is left', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const { user, order, payment } = await buyerWithUnrelatedCredits('rf-reopen-dup');
    const orderId = order.paymentOrderId;
    const start = 1 + SMALL_CREDITS + 20;
    const part = 9900;

    await deliver(refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: part, refundAmount: part, refundId: 'rfnd_QAp2dRF1a' }));
    const first = await resolve(adminToken, orderId, { resolution: 'remove_credits', credits: 3, reason: 'partial refund proportional' });
    expect(first.status).toBe(200);
    expect(await balanceOf(user._id)).toBe(start - 3);

    const full = refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: order.amountPaise, refundAmount: order.amountPaise - part, refundId: 'rfnd_QAp2dRF1b' });
    await deliver(full);
    expect((await orderOf(orderId)).metadata).toMatchObject({ creditRefundStatus: 'manual_review_required', creditRefundReason: 'refund_after_manual_review', creditsRemoved: 3 });
    await deliver(redelivered(full));

    expect(await balanceOf(user._id)).toBe(start - 3);
    expect((await orderOf(orderId)).metadata).toMatchObject({ creditRefundStatus: 'manual_review_required', creditRefundReason: 'refund_after_manual_review', creditsRemoved: 3 });
    expect(await InterviewCreditLedger.countDocuments({ idempotencyKey: `refund-credit-removal:${orderId}` })).toBe(0);

    const row = (await listReviews(adminToken)).body.data.reviews.find((r: { order: { id: string } }) => r.order.id === orderId);
    expect(row).toMatchObject({ creditsRemoved: 3, maxRemovableCredits: SMALL_CREDITS - 3 });
    expect((await resolve(adminToken, orderId, { resolution: 'remove_credits', credits: 3, reason: 'more than what is left' })).status).toBe(400);
    const second = await resolve(adminToken, orderId, { resolution: 'remove_credits', credits: 2, reason: 'fully refunded, remove the rest' });
    expect(second.status).toBe(200);
    expect(second.body.data).toMatchObject({ creditRefundStatus: 'manually_resolved', creditsRemoved: SMALL_CREDITS, maxRemovableCredits: 0 });
    expect(await balanceOf(user._id)).toBe(start - SMALL_CREDITS); // the 20 unrelated credits are untouched
    expect(await FinancialAdjustmentAudit.countDocuments({ paymentOrderId: orderId })).toBe(2);

    // Another redelivery after the final decision changes nothing.
    await deliver(redelivered(full));
    expect(await balanceOf(user._id)).toBe(start - SMALL_CREDITS);
    expect((await orderOf(orderId)).metadata).toMatchObject({ creditRefundStatus: 'manually_resolved', creditsRemoved: SMALL_CREDITS });
  });

  it('[TC-FIN-P2D-RF-002] a reopened review is not relabelled partial_refund by a further partial refund, so the later full refund (and its duplicate) still removes nothing automatically', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const { user, order, payment } = await buyerWithUnrelatedCredits('rf-reopen-partial');
    const orderId = order.paymentOrderId;
    const start = 1 + SMALL_CREDITS + 20;
    const step = 5000;

    await deliver(refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: step, refundAmount: step, refundId: 'rfnd_QAp2dRF2a' }));
    expect((await resolve(adminToken, orderId, { resolution: 'no_credit_change', reason: 'goodwill, credits kept' })).status).toBe(200);
    await deliver(refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: 2 * step, refundAmount: step, refundId: 'rfnd_QAp2dRF2b' }));
    expect((await orderOf(orderId)).metadata).toMatchObject({ creditRefundStatus: 'manual_review_required', creditRefundReason: 'refund_after_manual_review' });
    await deliver(refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: 3 * step, refundAmount: step, refundId: 'rfnd_QAp2dRF2c' }));
    expect((await orderOf(orderId)).metadata).toMatchObject({ creditRefundReason: 'refund_after_manual_review' });

    const full = refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: order.amountPaise, refundAmount: order.amountPaise - 3 * step, refundId: 'rfnd_QAp2dRF2d' });
    await deliver(full);
    await deliver(redelivered(full));
    expect(await orderOf(orderId)).toMatchObject({ status: 'refunded', metadata: expect.objectContaining({ creditRefundStatus: 'manual_review_required', creditRefundReason: 'refund_after_manual_review' }) });
    expect(await balanceOf(user._id)).toBe(start);
    expect(await refundLedgerRows(orderId)).toHaveLength(0);
  });

  it('[TC-FIN-P2D-RF-003] an automatic removal that reached the ledger while the order update failed (removal_failed, creditsRemoved 0) cannot be removed again by a review; the next event records it as removed without removing twice', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const { user, order, payment } = await buyerWithUnrelatedCredits('rf-ledger-only');
    const orderId = order.paymentOrderId;
    const start = 1 + SMALL_CREDITS + 20;

    // The order update that records the removal fails once, after the ledger removal succeeded.
    const realUpdateOne = PaymentOrder.updateOne.bind(PaymentOrder);
    let failed = false;
    const spy = jest.spyOn(PaymentOrder, 'updateOne').mockImplementation(((filter: unknown, update: { $set?: Record<string, unknown> }, ...rest: unknown[]) => {
      if (!failed && update?.$set?.['metadata.creditRefundStatus'] === 'removed') {
        failed = true;
        return Promise.reject(new Error('QA transient write failure')) as never;
      }
      return (realUpdateOne as unknown as PassThrough)(filter, update, ...rest);
    }) as never);
    const full = refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: order.amountPaise, refundId: 'rfnd_QAp2dRF3' });
    await sendRazorpayWebhook(full, rz.signWebhook(full));
    spy.mockRestore(); // only this spy: the fake Razorpay spies stay installed
    expect(failed).toBe(true);
    expect(await balanceOf(user._id)).toBe(start - SMALL_CREDITS);
    const stuck = (await orderOf(orderId)).metadata!;
    expect(stuck).toMatchObject({ creditRefundStatus: 'removal_failed' });
    expect(Number(stuck.creditsRemoved ?? 0)).toBe(0);

    const row = (await listReviews(adminToken)).body.data.reviews.find((r: { order: { id: string } }) => r.order.id === orderId);
    expect(row).toMatchObject({ creditRefundStatus: 'removal_failed', maxRemovableCredits: 0 });
    const again = await resolve(adminToken, orderId, { resolution: 'remove_credits', credits: SMALL_CREDITS, reason: 'remove the refunded credits' });
    expect(again.status).toBe(400);
    expect(await balanceOf(user._id)).toBe(start - SMALL_CREDITS);

    await deliver(redelivered(full));
    expect((await orderOf(orderId)).metadata).toMatchObject({ creditRefundStatus: 'removed', creditsRemoved: SMALL_CREDITS });
    expect(await balanceOf(user._id)).toBe(start - SMALL_CREDITS);
    expect(await refundLedgerRows(orderId)).toHaveLength(1);
  });

  it('[TC-FIN-P2D-RF-004] a stale re-claim whose decision differs from what the interrupted attempt removed is refused (409 CREDIT_REVIEW_LEDGER_CONFLICT) without changes; the matching decision completes it once, consistently audited', async () => {
    const { token: adminToken, user: admin } = await createSuperAdmin();
    const { user, order, payment } = await buyerWithUnrelatedCredits('rf-stale-conflict');
    const orderId = order.paymentOrderId;
    const part = 9900;
    await deliver(refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: part, refundAmount: part, refundId: 'rfnd_QAp2dRF4' }));

    // What a crashed request leaves: a stale claim, and -2 under review #1's key with no audit row.
    const staleAt = new Date(Date.now() - CREDIT_REVIEW_CLAIM_STALE_MS - 60_000);
    await PaymentOrder.updateOne(
      { _id: orderId },
      { $set: { 'metadata.creditRefundStatus': 'review_in_progress', 'metadata.creditRefundReviewClaim': { adminUserId: String(admin._id), claimedAt: staleAt, previousStatus: 'manual_review_required', reviewNumber: 1 } } }
    );
    await interviewCreditService.adjustCredits({ userId: user._id.toString(), amount: -2, reason: 'crashed review', adminUserId: String(admin._id), idempotencyKey: `refund-credit-review:${orderId}:1` });
    const afterCrash = await balanceOf(user._id);

    const keep = await resolve(adminToken, orderId, { resolution: 'no_credit_change', reason: 'keep the credits' });
    expect(keep.status).toBe(409);
    expect(JSON.stringify(keep.body)).toContain('CREDIT_REVIEW_LEDGER_CONFLICT');
    expect((await orderOf(orderId)).metadata).toMatchObject({ creditRefundStatus: 'manual_review_required' });
    const other = await resolve(adminToken, orderId, { resolution: 'remove_credits', credits: 3, reason: 'a different amount' });
    expect(other.status).toBe(409);
    expect(JSON.stringify(other.body)).toContain('CREDIT_REVIEW_LEDGER_CONFLICT');
    expect(await balanceOf(user._id)).toBe(afterCrash);
    expect(await FinancialAdjustmentAudit.countDocuments({ paymentOrderId: orderId })).toBe(0);

    const finish = await resolve(adminToken, orderId, { resolution: 'remove_credits', credits: 2, reason: 'record the interrupted removal' });
    expect(finish.status).toBe(200);
    expect(finish.body.data).toMatchObject({ creditRefundStatus: 'manually_resolved', creditsRemoved: 2, maxRemovableCredits: SMALL_CREDITS - 2 });
    expect(await balanceOf(user._id)).toBe(afterCrash);
    expect(await refundLedgerRows(orderId)).toHaveLength(1);
    expect(await FinancialAdjustmentAudit.find({ paymentOrderId: orderId }).lean()).toEqual([expect.objectContaining({ creditChange: -2, resolution: 'remove_credits' })]);
  });
});

describe('QA-BL-134 — Super Admin credit adjustment and legacy grant: idempotency key reuse and pending-first audit', () => {
  const adjust = (token: string, organizationId: unknown, body: Record<string, unknown>) =>
    api().post(`${ADMIN_BASE}/organizations/${organizationId}/interview-credits/adjust`).set(authHeader(token)).send(body);

  it('[TC-ORG-CRADJ-P2D-001] the same adjustment key with a different amount, or on another organization, is refused (409 IDEMPOTENCY_KEY_CONFLICT) and changes nothing; an identical replay stays 200 and idempotent', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const { organization } = await createOrganization({ type: OrganizationType.COMPANY });
    const { organization: second } = await createOrganization({ type: OrganizationType.COMPANY });
    const body = { amount: 50, reason: 'Contract top-up', idempotencyKey: 'qa-adjust-p2d-0001' };

    expect((await adjust(adminToken, organization._id, body)).status).toBe(200);
    const reversed = await adjust(adminToken, organization._id, { ...body, amount: -50, reason: 'Reverse the top-up' });
    expect(reversed.status).toBe(409);
    expect(JSON.stringify(reversed.body)).toContain('IDEMPOTENCY_KEY_CONFLICT');
    const crossOrg = await adjust(adminToken, second._id, body);
    expect(crossOrg.status).toBe(409);
    expect(JSON.stringify(crossOrg.body)).toContain('IDEMPOTENCY_KEY_CONFLICT');

    const replay = await adjust(adminToken, organization._id, body);
    expect(replay.status).toBe(200);
    expect(replay.body.data).toMatchObject({ amount: 50, balanceAfter: 50 });
    expect(await orgBalanceOf(organization._id)).toBe(50);
    expect(await orgBalanceOf(second._id)).toBe(0);
    const audit = await FinancialAdjustmentAudit.find({ action: 'organization_credit_adjustment', organizationId: { $in: [organization._id, second._id] } }).lean();
    expect(audit).toEqual([expect.objectContaining({ creditChange: 50, status: 'completed', requestedCreditChange: 50, reason: 'Contract top-up' })]);
  });

  it('[TC-ORG-CRADJ-P2D-002] the legacy grant route refuses a reused idempotency key with a different amount (409) and stays idempotent for an identical replay', async () => {
    const { token: adminToken, user: admin } = await createSuperAdmin('grant-p2d-admin');
    const { organization } = await createOrganization({ type: OrganizationType.INSTITUTE });
    await OrganizationMember.create({ organizationId: organization._id, userId: admin._id, role: OrganizationMemberRole.ADMIN, status: OrganizationMemberStatus.ACTIVE });
    const url = `/api/v1/organizations/${organization._id}/interview-credits/grant`;
    const idempotencyKey = `qa-grant-p2d-${new Types.ObjectId()}`;
    const reason = 'Legacy grant replay check'; // QA-BL-435 (QA-6C): reason now mandatory

    expect((await api().post(url).set(authHeader(adminToken)).send({ amount: 7, idempotencyKey, reason })).status).toBe(200);
    const different = await api().post(url).set(authHeader(adminToken)).send({ amount: 70, idempotencyKey, reason });
    expect(different.status).toBe(409);
    expect(JSON.stringify(different.body)).toContain('IDEMPOTENCY_KEY_CONFLICT');
    expect((await api().post(url).set(authHeader(adminToken)).send({ amount: 7, idempotencyKey, reason })).status).toBe(200);
    expect(await orgBalanceOf(organization._id)).toBe(7);
    expect(await FinancialAdjustmentAudit.find({ organizationId: organization._id, action: 'organization_credit_grant' }).lean()).toEqual([
      expect.objectContaining({ creditChange: 7, balanceAfter: 7, status: 'completed' }),
    ]);
  });

  it('[TC-ORG-CRADJ-P2D-003] an adjustment interrupted after the ledger change leaves a pending audit row (listed by the reconciliation report as applied), and the retry completes it without applying the change twice', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const { organization } = await createOrganization({ type: OrganizationType.INSTITUTE });
    const body = { amount: 10, reason: 'Contract allowance', idempotencyKey: 'qa-adjust-p2d-0003' };

    // The audit finalization fails once (the write that turns the pending row into a completed one).
    const realUpdateOne = FinancialAdjustmentAudit.updateOne.bind(FinancialAdjustmentAudit);
    let failed = false;
    const spy = jest.spyOn(FinancialAdjustmentAudit, 'updateOne').mockImplementation(((filter: Record<string, unknown>, update: unknown, ...rest: unknown[]) => {
      if (!failed && filter?.status === 'pending') {
        failed = true;
        return Promise.reject(new Error('QA transient write failure')) as never;
      }
      return (realUpdateOne as unknown as PassThrough)(filter, update, ...rest);
    }) as never);
    const crashed = await adjust(adminToken, organization._id, body);
    spy.mockRestore(); // only this spy: the fake Razorpay spies stay installed
    expect(failed).toBe(true);
    expect(crashed.status).toBe(500);
    expect(await orgBalanceOf(organization._id)).toBe(10);
    expect(await FinancialAdjustmentAudit.findOne({ organizationId: organization._id }).lean()).toMatchObject({ status: 'pending', requestedCreditChange: 10 });

    const report = await futureReport();
    expect(report.items.pendingFinancialAudits).toEqual(
      expect.arrayContaining([expect.objectContaining({ organizationId: organization._id.toString(), ledgerChangeApplied: true, requestedCreditChange: 10 })])
    );

    const retry = await adjust(adminToken, organization._id, body);
    expect(retry.status).toBe(200);
    expect(await orgBalanceOf(organization._id)).toBe(10);
    expect(await OrganizationInterviewCreditLedger.countDocuments({ organizationId: organization._id, type: 'ADMIN_ADJUSTMENT' })).toBe(1);
    expect(await FinancialAdjustmentAudit.find({ organizationId: organization._id }).lean()).toEqual([
      expect.objectContaining({ status: 'completed', creditChange: 10, balanceAfter: 10 }),
    ]);
    const after = await futureReport();
    expect(after.items.pendingFinancialAudits.map((a) => a.organizationId)).not.toContain(organization._id.toString());
  });

  it('[TC-ORG-CRADJ-P2D-004] a ledger failure before any credit moved withdraws the pending row; a row left by a crash before the ledger is reported as not applied', async () => {
    const { token: adminToken, user: admin } = await createSuperAdmin();
    const { organization } = await createOrganization({ type: OrganizationType.COMPANY });

    const spy = jest.spyOn(organizationInterviewCreditService, 'adjustCredits').mockRejectedValueOnce(new Error('QA ledger unavailable'));
    const failed = await adjust(adminToken, organization._id, { amount: 4, reason: 'Ledger down', idempotencyKey: 'qa-adjust-p2d-0004a' });
    spy.mockRestore(); // only this spy: the fake Razorpay spies stay installed
    expect(failed.status).toBe(500);
    expect(await orgBalanceOf(organization._id)).toBe(0);
    expect(await FinancialAdjustmentAudit.countDocuments({ organizationId: organization._id })).toBe(0);

    // A process that died right after writing the pending row.
    await beginFinancialAdjustment({
      action: 'organization_credit_adjustment',
      auditKey: `${organization._id}:admin-org-adjust:qa-adjust-p2d-0004b`,
      actorUserId: admin._id as Types.ObjectId,
      organizationId: organization._id as Types.ObjectId,
      reason: 'Crashed before the ledger',
      metadata: { ledgerIdempotencyKey: 'admin-org-adjust:qa-adjust-p2d-0004b' },
      requestedCreditChange: 6,
    });
    expect((await buildFinancialReconciliationReport()).items.pendingFinancialAudits.map((a) => a.organizationId)).not.toContain(organization._id.toString()); // not stale yet
    expect((await futureReport()).items.pendingFinancialAudits).toEqual(
      expect.arrayContaining([expect.objectContaining({ organizationId: organization._id.toString(), ledgerChangeApplied: false, requestedCreditChange: 6 })])
    );
    // The retry applies it once and completes the row.
    const retry = await adjust(adminToken, organization._id, { amount: 6, reason: 'Crashed before the ledger', idempotencyKey: 'qa-adjust-p2d-0004b' });
    expect(retry.status).toBe(200);
    expect(await orgBalanceOf(organization._id)).toBe(6);
    expect(await FinancialAdjustmentAudit.find({ organizationId: organization._id }).lean()).toEqual([expect.objectContaining({ status: 'completed', creditChange: 6 })]);
  });

  it('[TC-ORG-CRADJ-P2D-005] the legacy grant writes its audit row before the ledger: an interrupted finalization leaves a pending row and the retry completes it once', async () => {
    const { token: adminToken, user: admin } = await createSuperAdmin('grant-p2d-crash');
    const { organization } = await createOrganization({ type: OrganizationType.INSTITUTE });
    await OrganizationMember.create({ organizationId: organization._id, userId: admin._id, role: OrganizationMemberRole.ADMIN, status: OrganizationMemberStatus.ACTIVE });
    const url = `/api/v1/organizations/${organization._id}/interview-credits/grant`;
    const body = { amount: 9, idempotencyKey: `qa-grant-p2d-${new Types.ObjectId()}`, reason: 'Interrupted grant check' }; // QA-BL-435: reason mandatory

    const realUpdateOne = FinancialAdjustmentAudit.updateOne.bind(FinancialAdjustmentAudit);
    let failed = false;
    const spy = jest.spyOn(FinancialAdjustmentAudit, 'updateOne').mockImplementation(((filter: Record<string, unknown>, update: unknown, ...rest: unknown[]) => {
      if (!failed && filter?.status === 'pending') {
        failed = true;
        return Promise.reject(new Error('QA transient write failure')) as never;
      }
      return (realUpdateOne as unknown as PassThrough)(filter, update, ...rest);
    }) as never);
    expect((await api().post(url).set(authHeader(adminToken)).send(body)).status).toBe(500);
    spy.mockRestore(); // only this spy: the fake Razorpay spies stay installed
    expect(failed).toBe(true);
    expect(await FinancialAdjustmentAudit.findOne({ organizationId: organization._id, action: 'organization_credit_grant' }).lean()).toMatchObject({ status: 'pending', requestedCreditChange: 9 });
    expect((await futureReport()).items.pendingFinancialAudits).toEqual(
      expect.arrayContaining([expect.objectContaining({ organizationId: organization._id.toString(), action: 'organization_credit_grant', ledgerChangeApplied: true })])
    );

    expect((await api().post(url).set(authHeader(adminToken)).send(body)).status).toBe(200);
    expect(await orgBalanceOf(organization._id)).toBe(9);
    expect(await FinancialAdjustmentAudit.find({ organizationId: organization._id, action: 'organization_credit_grant' }).lean()).toEqual([
      expect.objectContaining({ status: 'completed', creditChange: 9, balanceAfter: 9 }),
    ]);
  });
});
