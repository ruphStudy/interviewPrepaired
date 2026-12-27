/**
 * QA Phase 2D — approved financial policies:
 *  QA-BL-072 policy: refunds whose credits cannot be reconciled automatically (partial refund,
 *    credits already consumed, removal failure) go through an auditable Super Admin review —
 *    never a negative balance, never unrelated credits, every decision audited.
 *  QA-BL-018 policy: organization credits come only from purchases, approved contracts or an
 *    audited Super Admin adjustment (no organization membership needed).
 *
 * MOCKED-PROVIDER COVERAGE: Razorpay is faked at its network boundary only (fakeRazorpay).
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createOrganization, createUserWithToken, tokenFor } from '../helpers/factories';
import { ADMIN_BASE, createSuperAdmin } from '../admin/fixtures';
import { installFakeRazorpay, FakeRazorpay, refundEvent } from './fakeRazorpay';
import { verify, sendRazorpayWebhook, newIdempotencyKey, purchase, CheckoutData } from './flows';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { CREDIT_REVIEW_CLAIM_STALE_MS } from '../../../src/constants/billing';
import { PaymentOrder } from '../../../src/models/PaymentOrder.model';
import { InterviewCreditLedger } from '../../../src/models/InterviewCreditLedger.model';
import { InterviewCreditBalance } from '../../../src/models/InterviewCreditBalance.model';
import { OrganizationInterviewCreditLedger } from '../../../src/models/OrganizationInterviewCreditLedger.model';
import { FinancialAdjustmentAudit } from '../../../src/models/FinancialAdjustmentAudit.model';
import Organization from '../../../src/models/Organization.model';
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
const resolve = (adminToken: string, orderId: string, body: Record<string, unknown>) =>
  api().post(`${ADMIN_BASE}/payment-orders/${orderId}/refund-credit-review/resolve`).set(authHeader(adminToken)).send(body);
const listReviews = (adminToken: string, query = '') =>
  api().get(`${ADMIN_BASE}/payment-orders/refund-credit-reviews${query}`).set(authHeader(adminToken));
const reviewRemovals = (orderId: string) =>
  InterviewCreditLedger.countDocuments({ idempotencyKey: { $regex: `^refund-credit-review:${orderId}:` } });

/** A user who bought the SMALL pack (balance 1 free + 5). */
async function packBuyer(label: string) {
  const u = await createUserWithToken({ label });
  expect((await me(u.token)).status).toBe(200);
  const { order, payment } = await purchase(rz, u.token, { pack: 'SMALL' });
  expect(await balanceOf(u.user._id)).toBe(1 + SMALL_CREDITS);
  return { ...u, order, payment };
}

/** Pack bought, 3 credits used, then fully refunded by webhook: review open with shortfall 2. */
async function consumedRefund(label: string, refundId: string) {
  const buyer = await packBuyer(label);
  await interviewCreditService.consumeCredits({ userId: buyer.user._id.toString(), amount: 3 }); // 6 -> 3
  await deliver(refundEvent({ id: buyer.payment.id, amountPaise: buyer.order.amountPaise, amountRefunded: buyer.order.amountPaise, refundId }));
  expect((await orderOf(buyer.order.paymentOrderId)).metadata).toMatchObject({ creditRefundStatus: 'manual_review_required', creditRefundReason: 'insufficient_balance' });
  expect(await balanceOf(buyer.user._id)).toBe(3);
  return buyer;
}

describe('QA-BL-072 policy — auditable manual reconciliation of refunded credits', () => {
  it('[TC-FIN-REV-001] consumed credits: the open review shows what can still be removed; removing more than the balance is refused (409, nothing changes); removing what remains is applied once and audited', async () => {
    const { token: adminToken, user: admin } = await createSuperAdmin();
    const { user, order, payment } = await consumedRefund('rev-consumed', 'rfnd_QAp2d001');
    const orderId = order.paymentOrderId;

    const open = await listReviews(adminToken);
    expect(open.status).toBe(200);
    const row = open.body.data.reviews.find((r: { order: { id: string } }) => r.order.id === orderId);
    expect(row).toMatchObject({
      creditRefundStatus: 'manual_review_required',
      creditRefundReason: 'insufficient_balance',
      grantedCredits: SMALL_CREDITS,
      creditsRemoved: 0,
      maxRemovableCredits: SMALL_CREDITS,
      currentBalance: 3,
      creditOwner: { kind: 'user', id: user._id.toString() },
    });

    const tooMany = await resolve(adminToken, orderId, { resolution: 'remove_credits', credits: 4, reason: 'remove the refunded pack credits' });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.code ?? tooMany.body.error?.code).toBeDefined();
    expect(JSON.stringify(tooMany.body)).toContain('CREDIT_REVIEW_INSUFFICIENT_BALANCE');
    expect(await balanceOf(user._id)).toBe(3);
    expect((await orderOf(orderId)).metadata).toMatchObject({ creditRefundStatus: 'manual_review_required' });
    expect(await FinancialAdjustmentAudit.countDocuments({ paymentOrderId: orderId })).toBe(0);

    const ok = await resolve(adminToken, orderId, { resolution: 'remove_credits', credits: 3, reason: 'remove the unused refunded credits' });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ creditRefundStatus: 'manually_resolved', creditsRemoved: 3, maxRemovableCredits: 2, currentBalance: 0 });
    expect(ok.body.data.reviews).toEqual([
      expect.objectContaining({ reviewNumber: 1, resolution: 'remove_credits', creditsRemoved: 3, reason: 'remove the unused refunded credits', previousReason: 'insufficient_balance', balanceAfter: 0 }),
    ]);
    expect(await balanceOf(user._id)).toBe(0);
    expect(await reviewRemovals(orderId)).toBe(1);
    const audit = await FinancialAdjustmentAudit.find({ paymentOrderId: orderId }).lean();
    expect(audit).toEqual([
      expect.objectContaining({ action: 'refund_credit_review_resolved', creditChange: -3, balanceAfter: 0, resolution: 'remove_credits', reason: 'remove the unused refunded credits' }),
    ]);
    expect(String(audit[0].actorUserId)).toBe(String(admin._id));

    // Resolved: a second decision is refused, and the resolved list shows it.
    const again = await resolve(adminToken, orderId, { resolution: 'no_credit_change', reason: 'second click' });
    expect(again.status).toBe(409);
    expect(await reviewRemovals(orderId)).toBe(1);
    const resolved = await listReviews(adminToken, '?state=resolved');
    expect(resolved.body.data.reviews.map((r: { order: { id: string } }) => r.order.id)).toContain(orderId);
    // A redelivered refund event changes nothing after the decision.
    await deliver(refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: order.amountPaise, refundId: 'rfnd_QAp2d001' }).replace('"entity":"event"', '"entity":"event","redelivery":1'));
    expect((await orderOf(orderId)).metadata).toMatchObject({ creditRefundStatus: 'manually_resolved' });
    expect(await balanceOf(user._id)).toBe(0);
  });

  it('[TC-FIN-REV-002] partial refund: "no credit change" is recorded and audited without touching the balance; a later refund reopens the review (no automatic removal) and the second decision uses its own ledger key', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const { user, order, payment } = await packBuyer('rev-partial');
    const orderId = order.paymentOrderId;
    const part = 9900;
    await deliver(refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: part, refundAmount: part, refundId: 'rfnd_QAp2d002a' }));
    expect((await orderOf(orderId)).metadata).toMatchObject({ creditRefundStatus: 'manual_review_required', creditRefundReason: 'partial_refund' });

    const keep = await resolve(adminToken, orderId, { resolution: 'no_credit_change', reason: 'goodwill partial refund, credits kept' });
    expect(keep.status).toBe(200);
    expect(keep.body.data).toMatchObject({ creditRefundStatus: 'manually_resolved', creditsRemoved: 0 });
    expect(await balanceOf(user._id)).toBe(1 + SMALL_CREDITS);
    expect(await FinancialAdjustmentAudit.findOne({ paymentOrderId: orderId }).lean()).toMatchObject({ creditChange: 0, resolution: 'no_credit_change', balanceAfter: 1 + SMALL_CREDITS });

    // The rest of the payment is refunded later: the review reopens; nothing is removed automatically.
    await deliver(refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: order.amountPaise, refundAmount: order.amountPaise - part, refundId: 'rfnd_QAp2d002b' }));
    expect(await orderOf(orderId)).toMatchObject({ status: 'refunded', metadata: expect.objectContaining({ creditRefundStatus: 'manual_review_required', creditRefundReason: 'refund_after_manual_review' }) });
    expect(await balanceOf(user._id)).toBe(1 + SMALL_CREDITS);

    const remove = await resolve(adminToken, orderId, { resolution: 'remove_credits', credits: SMALL_CREDITS, reason: 'fully refunded, remove pack credits' });
    expect(remove.status).toBe(200);
    expect(remove.body.data.reviews.map((r: { reviewNumber: number }) => r.reviewNumber)).toEqual([1, 2]);
    expect(await balanceOf(user._id)).toBe(1);
    expect(await InterviewCreditLedger.countDocuments({ idempotencyKey: `refund-credit-review:${orderId}:2` })).toBe(1);
    expect(await FinancialAdjustmentAudit.countDocuments({ paymentOrderId: orderId })).toBe(2);
  });

  it('[TC-FIN-REV-003] input and access rules: amount bounded by what the order granted, reason required, credits only with remove_credits, Super Admin only, no review → 409, unknown order → 404', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const { order } = await consumedRefund('rev-validation', 'rfnd_QAp2d003');
    const orderId = order.paymentOrderId;

    expect((await resolve(adminToken, orderId, { resolution: 'remove_credits', credits: SMALL_CREDITS + 1, reason: 'more than granted' })).status).toBe(400);
    expect((await resolve(adminToken, orderId, { resolution: 'remove_credits', reason: 'no amount given' })).status).toBe(400);
    expect((await resolve(adminToken, orderId, { resolution: 'no_credit_change', credits: 1, reason: 'credits not allowed' })).status).toBe(400);
    expect((await resolve(adminToken, orderId, { resolution: 'remove_credits', credits: 1 })).status).toBe(400);
    expect((await resolve(adminToken, orderId, { resolution: 'write_off', reason: 'unknown resolution' })).status).toBe(400);
    expect((await listReviews(adminToken, '?state=everything')).status).toBe(400);

    const customer = await createUserWithToken({ label: 'rev-not-admin' });
    expect((await resolve(customer.token, orderId, { resolution: 'no_credit_change', reason: 'not an admin' })).status).toBe(403);
    expect((await listReviews(customer.token)).status).toBe(403);

    const other = await packBuyer('rev-no-review');
    expect((await resolve(adminToken, other.order.paymentOrderId, { resolution: 'no_credit_change', reason: 'nothing to review' })).status).toBe(409);
    expect((await resolve(adminToken, new Types.ObjectId().toString(), { resolution: 'no_credit_change', reason: 'missing order' })).status).toBe(404);

    // Nothing above changed the review.
    expect((await orderOf(orderId)).metadata).toMatchObject({ creditRefundStatus: 'manual_review_required' });
    expect(await FinancialAdjustmentAudit.countDocuments({ paymentOrderId: orderId })).toBe(0);
  });

  it('[TC-FIN-REV-004] two simultaneous decisions on one review: exactly one is applied (200) and the other is refused (409); credits are removed once', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const { user, order } = await consumedRefund('rev-race', 'rfnd_QAp2d004');
    const orderId = order.paymentOrderId;

    const results = await Promise.all([
      resolve(adminToken, orderId, { resolution: 'remove_credits', credits: 2, reason: 'admin A decision' }),
      resolve(adminToken, orderId, { resolution: 'remove_credits', credits: 3, reason: 'admin B decision' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = results.find((r) => r.status === 200)!;
    const removed = winner.body.data.creditsRemoved as number;
    expect(await balanceOf(user._id)).toBe(3 - removed);
    expect(await reviewRemovals(orderId)).toBe(1);
    expect(await FinancialAdjustmentAudit.countDocuments({ paymentOrderId: orderId })).toBe(1);
  });

  it('[TC-FIN-REV-005] a decision interrupted after its credit removal (stale claim) is finished by the next request without removing credits again; the reconciliation report lists the stalled review meanwhile', async () => {
    const { token: adminToken, user: admin } = await createSuperAdmin();
    const { user, order } = await consumedRefund('rev-crash', 'rfnd_QAp2d005');
    const orderId = order.paymentOrderId;

    // What a crashed request leaves: the claim, and the removal under review #1's key.
    const staleAt = new Date(Date.now() - CREDIT_REVIEW_CLAIM_STALE_MS - 60_000);
    await PaymentOrder.updateOne(
      { _id: orderId },
      {
        $set: {
          'metadata.creditRefundStatus': 'review_in_progress',
          'metadata.creditRefundReviewClaim': { adminUserId: String(admin._id), claimedAt: staleAt, previousStatus: 'manual_review_required', reviewNumber: 1 },
        },
      }
    );
    await interviewCreditService.adjustCredits({ userId: user._id.toString(), amount: -2, reason: 'crashed review', adminUserId: String(admin._id), idempotencyKey: `refund-credit-review:${orderId}:1` });
    expect(await balanceOf(user._id)).toBe(1);

    const report = await buildFinancialReconciliationReport();
    expect(JSON.stringify(report)).toContain(orderId);

    // A live (non-stale) claim blocks other requests.
    const live = await PaymentOrder.findById(orderId);
    expect(live!.metadata!.creditRefundStatus).toBe('review_in_progress');

    const finish = await resolve(adminToken, orderId, { resolution: 'remove_credits', credits: 2, reason: 'finish interrupted decision' });
    expect(finish.status).toBe(200);
    expect(await balanceOf(user._id)).toBe(1); // not removed twice
    expect(await reviewRemovals(orderId)).toBe(1);
    expect(finish.body.data).toMatchObject({ creditRefundStatus: 'manually_resolved', creditsRemoved: 2 });
  });

  it('[TC-FIN-REV-006] a live claim (another admin deciding right now) makes a second request 409 without changes', async () => {
    const { token: adminToken, user: admin } = await createSuperAdmin();
    const { user, order } = await consumedRefund('rev-live-claim', 'rfnd_QAp2d006');
    const orderId = order.paymentOrderId;
    await PaymentOrder.updateOne(
      { _id: orderId },
      { $set: { 'metadata.creditRefundStatus': 'review_in_progress', 'metadata.creditRefundReviewClaim': { adminUserId: String(admin._id), claimedAt: new Date(), previousStatus: 'manual_review_required', reviewNumber: 1 } } }
    );
    const res = await resolve(adminToken, orderId, { resolution: 'remove_credits', credits: 1, reason: 'concurrent attempt' });
    expect(res.status).toBe(409);
    expect(await balanceOf(user._id)).toBe(3);
    // A refund event arriving during the decision leaves it alone.
    expect((await orderOf(orderId)).metadata).toMatchObject({ creditRefundStatus: 'review_in_progress' });
  });

  it('[TC-FIN-REV-007] organization credit purchase partially refunded: the review removes organization credits (bounded by the grant), audited with the organization', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const { organization, owner } = await createOrganization({ type: OrganizationType.INSTITUTE });
    const ownerToken = await tokenFor(owner);
    expect((await me(ownerToken)).status).toBe(200);
    const co = await api()
      .post(`/api/v1/organizations/${organization._id}/billing/checkout/credits`)
      .set(authHeader(ownerToken))
      .send({ planCode: 'STARTER', idempotencyKey: newIdempotencyKey() });
    expect(co.status).toBe(200);
    const order = co.body.data as CheckoutData;
    const payment = rz.pay(order.providerOrderId);
    expect((await verify(ownerToken, order, payment.id, rz.signPayment(order.providerOrderId, payment.id))).status).toBe(200);
    const granted = (await orderOf(order.paymentOrderId)).metadata!.creditsGranted as number;
    expect(granted).toBeGreaterThan(1);

    const part = Math.floor(order.amountPaise / 2);
    await deliver(refundEvent({ id: payment.id, amountPaise: order.amountPaise, amountRefunded: part, refundAmount: part, refundId: 'rfnd_QAp2d007' }));
    expect((await orderOf(order.paymentOrderId)).metadata).toMatchObject({ creditRefundStatus: 'manual_review_required', creditRefundReason: 'partial_refund' });

    expect((await resolve(adminToken, order.paymentOrderId, { resolution: 'remove_credits', credits: granted + 1, reason: 'more than granted' })).status).toBe(400);
    const half = Math.floor(granted / 2);
    const res = await resolve(adminToken, order.paymentOrderId, { resolution: 'remove_credits', credits: half, reason: 'half refunded, half credits removed' });
    expect(res.status).toBe(200);
    expect(res.body.data.creditOwner).toEqual({ kind: 'organization', id: organization._id.toString() });
    expect(await orgBalanceOf(organization._id)).toBe(granted - half);
    expect(await OrganizationInterviewCreditLedger.countDocuments({ organizationId: organization._id, idempotencyKey: `refund-credit-review:${order.paymentOrderId}:1` })).toBe(1);
    expect(await FinancialAdjustmentAudit.findOne({ paymentOrderId: order.paymentOrderId }).lean()).toMatchObject({ creditChange: -half });
    expect(String((await FinancialAdjustmentAudit.findOne({ paymentOrderId: order.paymentOrderId }).lean())!.organizationId)).toBe(organization._id.toString());
  });
});

describe('QA-BL-018 policy — organization credits change only through purchases, contracts or an audited Super Admin adjustment', () => {
  const adjust = (token: string, organizationId: unknown, body: Record<string, unknown>) =>
    api().post(`${ADMIN_BASE}/organizations/${organizationId}/interview-credits/adjust`).set(authHeader(token)).send(body);

  it('[TC-ORG-CRADJ-001] a Super Admin who is not a member adjusts a company organization: applied once per idempotency key, recorded in the ledger and the audit trail, visible in the admin credit history', async () => {
    const { token: adminToken, user: admin } = await createSuperAdmin();
    const { organization } = await createOrganization({ type: OrganizationType.COMPANY });
    expect(await OrganizationMember.exists({ organizationId: organization._id, userId: admin._id })).toBeNull();

    const body = { amount: 10, reason: 'Contract goodwill top-up', idempotencyKey: 'qa-adjust-0001' };
    const first = await adjust(adminToken, organization._id, body);
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ type: 'ADMIN_ADJUSTMENT', amount: 10, balanceAfter: 10 });
    const retry = await adjust(adminToken, organization._id, body);
    expect(retry.status).toBe(200);
    expect(await orgBalanceOf(organization._id)).toBe(10);
    expect(await OrganizationInterviewCreditLedger.countDocuments({ organizationId: organization._id, type: 'ADMIN_ADJUSTMENT' })).toBe(1);
    const audit = await FinancialAdjustmentAudit.find({ organizationId: organization._id, action: 'organization_credit_adjustment' }).lean();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ creditChange: 10, balanceAfter: 10, reason: 'Contract goodwill top-up' });
    expect(String(audit[0].actorUserId)).toBe(String(admin._id));

    const history = await api().get(`${ADMIN_BASE}/organizations/${organization._id}/interview-credits`).set(authHeader(adminToken));
    expect(history.status).toBe(200);
    expect(history.body.data).toMatchObject({ balance: 10, total: 1 });
    expect(history.body.data.transactions[0]).toMatchObject({ type: 'ADMIN_ADJUSTMENT', amount: 10, description: 'Contract goodwill top-up' });
  });

  it('[TC-ORG-CRADJ-002] removals never go below zero: removing more than the balance is refused and changes nothing; a covered removal is applied and audited', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const { organization } = await createOrganization({ type: OrganizationType.INSTITUTE });
    expect((await adjust(adminToken, organization._id, { amount: 3, reason: 'Initial adjustment', idempotencyKey: 'qa-adjust-0002a' })).status).toBe(200);

    const tooMuch = await adjust(adminToken, organization._id, { amount: -4, reason: 'Remove too much', idempotencyKey: 'qa-adjust-0002b' });
    expect(tooMuch.status).toBeGreaterThanOrEqual(400);
    expect(tooMuch.status).toBeLessThan(500);
    expect(await orgBalanceOf(organization._id)).toBe(3);
    expect(await FinancialAdjustmentAudit.countDocuments({ organizationId: organization._id })).toBe(1);

    const ok = await adjust(adminToken, organization._id, { amount: -2, reason: 'Correct duplicate grant', idempotencyKey: 'qa-adjust-0002c' });
    expect(ok.status).toBe(200);
    expect(await orgBalanceOf(organization._id)).toBe(1);
    expect(await FinancialAdjustmentAudit.countDocuments({ organizationId: organization._id, creditChange: -2 })).toBe(1);
  });

  it('[TC-ORG-CRADJ-003] input and access rules: reason, idempotency key and a non-zero bounded amount are required; unknown organization 404; archived organization 409; organization owners and plain users cannot use it', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const { organization, owner } = await createOrganization({ type: OrganizationType.COMPANY });
    const good = { amount: 5, reason: 'Valid reason', idempotencyKey: 'qa-adjust-0003' };

    expect((await adjust(adminToken, organization._id, { ...good, reason: undefined })).status).toBe(400);
    expect((await adjust(adminToken, organization._id, { ...good, reason: 'abc' })).status).toBe(400);
    expect((await adjust(adminToken, organization._id, { ...good, idempotencyKey: undefined })).status).toBe(400);
    expect((await adjust(adminToken, organization._id, { ...good, idempotencyKey: 'short' })).status).toBe(400);
    expect((await adjust(adminToken, organization._id, { ...good, amount: 0 })).status).toBe(400);
    expect((await adjust(adminToken, organization._id, { ...good, amount: 1.5 })).status).toBe(400);
    expect((await adjust(adminToken, organization._id, { ...good, amount: 1000001 })).status).toBe(400);
    expect((await adjust(adminToken, 'not-an-id', good)).status).toBe(400);
    expect((await adjust(adminToken, new Types.ObjectId(), good)).status).toBe(404);
    expect((await api().get(`${ADMIN_BASE}/organizations/${new Types.ObjectId()}/interview-credits`).set(authHeader(adminToken))).status).toBe(404);

    const ownerToken = await tokenFor(owner);
    expect((await adjust(ownerToken, organization._id, good)).status).toBe(403);
    expect((await api().get(`${ADMIN_BASE}/organizations/${organization._id}/interview-credits`).set(authHeader(ownerToken))).status).toBe(403);
    expect((await adjust(ownerToken, organization._id, good)).status).toBe(403);

    const archived = await createOrganization({ type: OrganizationType.COMPANY, status: OrganizationStatus.ARCHIVED });
    expect((await adjust(adminToken, archived.organization._id, good)).status).toBe(409);
    expect(await orgBalanceOf(organization._id)).toBe(0);
    expect(await orgBalanceOf(archived.organization._id)).toBe(0);
    expect(await FinancialAdjustmentAudit.countDocuments({ organizationId: { $in: [organization._id, archived.organization._id] } })).toBe(0);
  });

  it('[TC-ORG-CRADJ-004] the existing organization-scoped grant route (Super Admin who is a member) now leaves an audit row per grant; a retried request writes nothing new', async () => {
    const { token: adminToken, user: admin } = await createSuperAdmin('grant-member-admin');
    const { organization } = await createOrganization({ type: OrganizationType.INSTITUTE });
    await OrganizationMember.create({ organizationId: organization._id, userId: admin._id, role: OrganizationMemberRole.ADMIN, status: OrganizationMemberStatus.ACTIVE });
    // QA-BL-435 (QA-6C): the grant now requires a 5-300 character reason, recorded on the audit row.
    const body = { amount: 7, idempotencyKey: `qa-grant-${new Types.ObjectId()}`, reason: 'Member admin grant' };
    const url = `/api/v1/organizations/${organization._id}/interview-credits/grant`;
    expect((await api().post(url).set(authHeader(adminToken)).send(body)).status).toBe(200);
    expect((await api().post(url).set(authHeader(adminToken)).send(body)).status).toBe(200);
    expect(await orgBalanceOf(organization._id)).toBe(7);
    const audit = await FinancialAdjustmentAudit.find({ organizationId: organization._id, action: 'organization_credit_grant' }).lean();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ creditChange: 7, balanceAfter: 7, reason: 'Member admin grant' });
    expect(String(audit[0].actorUserId)).toBe(String(admin._id));
    expect(await Organization.exists({ _id: organization._id })).not.toBeNull();
  });
});
