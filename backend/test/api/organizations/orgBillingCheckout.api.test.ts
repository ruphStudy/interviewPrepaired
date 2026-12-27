/**
 * QA Phase 2, group E — M14 organization billing: plan catalog, billing profile
 * and checkout (order creation). The payment provider is replaced at its factory
 * boundary by an in-memory fake (see fixtures.ts) — no real payment, no network.
 */
import { createUserWithToken } from '../helpers/factories';
import { installFakePaymentGateway, FakePaymentGateway, orgWithStaff, orgUrl, as, idemKey, errorFields } from './fixtures';
import { PaymentOrder } from '../../../src/models/PaymentOrder.model';
import { OrganizationBillingProfile } from '../../../src/models/OrganizationBillingProfile.model';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';

let gateway: FakePaymentGateway;
beforeEach(() => {
  gateway = installFakePaymentGateway();
});
afterEach(() => gateway.restore());

const institute = () => orgWithStaff({ type: OrganizationType.INSTITUTE });
const company = () => orgWithStaff({ type: OrganizationType.COMPANY });

describe('Plan catalog', () => {
  it('[TC-OBILL-001] each organization type sees only its own catalog, readable by every member role', async () => {
    const inst = await institute();
    const instMember = await inst.staff(OrganizationMemberRole.MEMBER);
    const instPlans = await as(instMember.token).get(orgUrl(inst.organization, '/billing/plans'));
    expect(instPlans.status).toBe(200);
    expect(instPlans.body.data.plans.map((p: { code: string }) => p.code)).toEqual(['STARTER', 'GROWTH', 'PRO', 'ENTERPRISE']);
    expect(instPlans.body.data.plans[0]).toMatchObject({ organizationType: 'institute', billingModel: 'prepaid_credits', priceInrPaise: 299900, interviewCredits: 100 });
    expect(instPlans.body.data.plans[3]).toMatchObject({ code: 'ENTERPRISE', customPrice: true, priceInrPaise: null });

    const comp = await company();
    const compRecruiter = await comp.staff(OrganizationMemberRole.RECRUITER);
    const compPlans = await as(compRecruiter.token).get(orgUrl(comp.organization, '/billing/plans'));
    expect(compPlans.status).toBe(200);
    expect(compPlans.body.data.plans.map((p: { code: string }) => p.code)).toEqual(['COMPANY_STARTER', 'COMPANY_GROWTH', 'COMPANY_PRO', 'COMPANY_ENTERPRISE']);
    expect(compPlans.body.data.plans.every((p: { organizationType: string }) => p.organizationType === 'company')).toBe(true);

    const outsider = await createUserWithToken({ label: 'plan-outsider' });
    expect((await as(outsider.token).get(orgUrl(comp.organization, '/billing/plans'))).status).toBe(403);
  });
});

describe('Billing profile', () => {
  it('[TC-OBILL-002] the profile starts empty with INR defaults; owner and admin PATCH fields (merge, persisted, normalised); every member can read it', async () => {
    const inst = await institute();
    const url = orgUrl(inst.organization, '/billing/profile');
    const empty = await as(inst.ownerToken).get(url);
    expect(empty.status).toBe(200);
    expect(empty.body.data).toEqual({ organizationId: inst.organization._id.toString(), currency: 'INR', status: 'active' });

    const first = await as(inst.ownerToken).patch(url, { legalName: 'North Campus Trust', billingEmail: 'Accounts@QA.example.com', gstin: '27aapfu0939f1zv' });
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ billingType: 'prepaid_credits', legalName: 'North Campus Trust', billingEmail: 'accounts@qa.example.com', gstin: '27AAPFU0939F1ZV', currency: 'INR' });

    const admin = await inst.staff(OrganizationMemberRole.ADMIN);
    const second = await as(admin.token).patch(url, { billingAddress: '1 Campus Road, Pune' });
    expect(second.status).toBe(200);
    expect(second.body.data).toMatchObject({ legalName: 'North Campus Trust', billingAddress: '1 Campus Road, Pune' });

    const stored = await OrganizationBillingProfile.find({ organizationId: inst.organization._id }).lean();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ legalName: 'North Campus Trust', billingAddress: '1 Campus Road, Pune', gstin: '27AAPFU0939F1ZV', billingType: 'prepaid_credits' });

    const member = await inst.staff(OrganizationMemberRole.MEMBER);
    const read = await as(member.token).get(url);
    expect(read.body.data).toMatchObject({ legalName: 'North Campus Trust', billingAddress: '1 Campus Road, Pune' });

    const comp = await company();
    const compProfile = await as(comp.ownerToken).patch(orgUrl(comp.organization, '/billing/profile'), { legalName: 'Hiring Co Pvt Ltd' });
    expect(compProfile.body.data.billingType).toBe('subscription');
  });

  it('[TC-OBILL-003] recruiter, trainer and member cannot change the billing profile; oversized fields are 400; nothing is written', async () => {
    const inst = await institute();
    const url = orgUrl(inst.organization, '/billing/profile');
    for (const role of [OrganizationMemberRole.RECRUITER, OrganizationMemberRole.TRAINER, OrganizationMemberRole.MEMBER]) {
      const s = await inst.staff(role);
      expect((await as(s.token).patch(url, { legalName: `Set by ${role}` })).status).toBe(403);
    }
    for (const [body, field] of [
      [{ legalName: 'x'.repeat(201) }, 'legalName'],
      [{ billingAddress: 'x'.repeat(501) }, 'billingAddress'],
      [{ gstin: 'x'.repeat(16) }, 'gstin'],
      [{ taxId: 'x'.repeat(51) }, 'taxId'],
    ] as Array<[object, string]>) {
      const res = await as(inst.ownerToken).patch(url, body);
      expect(res.status).toBe(400);
      expect(errorFields(res)).toContain(field);
    }
    expect(await OrganizationBillingProfile.countDocuments({ organizationId: inst.organization._id })).toBe(0);
  });
});

describe('Institute credit checkout', () => {
  it('[TC-OBILL-004] the owner starts a credit checkout: amount, currency and credits come from the server catalog, never the client; the order is persisted for the organization', async () => {
    const inst = await institute();
    const key = idemKey('credits');
    const res = await as(inst.ownerToken).post(orgUrl(inst.organization, '/billing/checkout/credits'), {
      planCode: 'GROWTH',
      idempotencyKey: key,
      amountPaise: 100,
      currency: 'USD',
      creditsGranted: 999999,
      organizationId: '0123456789abcdef01234567',
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      amountPaise: 699900,
      currency: 'INR',
      purchaseType: 'organization_credit_pack',
      organizationId: inst.organization._id.toString(),
      planCode: 'GROWTH',
      keyId: 'rzp_test_qa_fake_gateway',
    });
    expect(JSON.stringify(res.body)).not.toMatch(/secret/i);

    const order = await PaymentOrder.findById(res.body.data.paymentOrderId).lean();
    expect(order).toMatchObject({
      buyerType: 'organization',
      purchaseType: 'organization_credit_pack',
      planCode: 'GROWTH',
      amountPaise: 699900,
      currency: 'INR',
      status: 'provider_created',
      idempotencyKey: key,
      providerOrderId: res.body.data.providerOrderId,
      metadata: { creditsGranted: 300 },
    });
    expect(order!.organizationId!.toString()).toBe(inst.organization._id.toString());
    expect(order!.userId.toString()).toBe(inst.owner._id.toString());
    expect(gateway.createOrder).toHaveBeenCalledTimes(1);
    expect(gateway.createOrder.mock.calls[0][0]).toMatchObject({
      amountPaise: 699900,
      currency: 'INR',
      receipt: order!.receiptReference,
      notes: { organizationId: inst.organization._id.toString(), purchaseType: 'organization_credit_pack' },
    });
  });

  it('[TC-OBILL-005] invalid credit checkouts are refused before any order exists: unknown plan, Enterprise, a company org, missing fields, short key', async () => {
    const inst = await institute();
    const url = orgUrl(inst.organization, '/billing/checkout/credits');
    const unknown = await as(inst.ownerToken).post(url, { planCode: 'MEGA', idempotencyKey: idemKey() });
    expect(unknown.status).toBe(400);
    expect(unknown.body.code).toBe('ORGANIZATION_CREDIT_PLAN_INVALID');
    const enterprise = await as(inst.ownerToken).post(url, { planCode: 'ENTERPRISE', idempotencyKey: idemKey() });
    expect(enterprise.status).toBe(400);
    expect(enterprise.body.code).toBe('ORGANIZATION_CREDIT_PLAN_INVALID');
    expect(errorFields(await as(inst.ownerToken).post(url, { idempotencyKey: idemKey() }))).toContain('planCode');
    expect(errorFields(await as(inst.ownerToken).post(url, { planCode: 'STARTER', idempotencyKey: 'short' }))).toContain('idempotencyKey');
    expect(errorFields(await as(inst.ownerToken).post(url, { planCode: 'STARTER' }))).toContain('idempotencyKey');

    const comp = await company();
    const wrongType = await as(comp.ownerToken).post(orgUrl(comp.organization, '/billing/checkout/credits'), { planCode: 'STARTER', idempotencyKey: idemKey() });
    expect(wrongType.status).toBe(400);
    expect(wrongType.body.code).toBe('ORGANIZATION_BILLING_NOT_ALLOWED');

    expect(await PaymentOrder.countDocuments({ organizationId: { $in: [inst.organization._id, comp.organization._id] } })).toBe(0);
    expect(gateway.createOrder).not.toHaveBeenCalled();
  });

  it('[TC-OBILL-006] idempotency: the same key returns the same order without a second provider order; the same key for a different plan is a 409', async () => {
    const inst = await institute();
    const url = orgUrl(inst.organization, '/billing/checkout/credits');
    const key = idemKey('same');
    const first = await as(inst.ownerToken).post(url, { planCode: 'STARTER', idempotencyKey: key });
    const again = await as(inst.ownerToken).post(url, { planCode: 'STARTER', idempotencyKey: key });
    expect([first.status, again.status]).toEqual([200, 200]);
    expect(again.body.data.paymentOrderId).toBe(first.body.data.paymentOrderId);
    expect(again.body.data.providerOrderId).toBe(first.body.data.providerOrderId);
    expect(gateway.createOrder).toHaveBeenCalledTimes(1);

    const conflict = await as(inst.ownerToken).post(url, { planCode: 'PRO', idempotencyKey: key });
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(await PaymentOrder.countDocuments({ organizationId: inst.organization._id })).toBe(1);
  });

  it('[TC-OBILL-007] a double-clicked checkout (three parallel requests, same key) yields exactly one order', async () => {
    const inst = await institute();
    const url = orgUrl(inst.organization, '/billing/checkout/credits');
    const key = idemKey('parallel');
    const results = await Promise.all([1, 2, 3].map(() => as(inst.ownerToken).post(url, { planCode: 'PRO', idempotencyKey: key })));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(new Set(results.map((r) => r.body.data.paymentOrderId)).size).toBe(1);
    const orders = await PaymentOrder.find({ organizationId: inst.organization._id }).lean();
    expect(orders).toHaveLength(1);
    expect(orders[0].status).toBe('provider_created');
  });

  it('[TC-OBILL-008] an admin may check out; recruiter, trainer and member get 403 and no order is created', async () => {
    const inst = await institute();
    const url = orgUrl(inst.organization, '/billing/checkout/credits');
    const admin = await inst.staff(OrganizationMemberRole.ADMIN);
    const ok = await as(admin.token).post(url, { planCode: 'STARTER', idempotencyKey: idemKey() });
    expect(ok.status).toBe(200);
    expect((await PaymentOrder.findById(ok.body.data.paymentOrderId).lean())!.userId.toString()).toBe(admin.user._id.toString());
    for (const role of [OrganizationMemberRole.RECRUITER, OrganizationMemberRole.TRAINER, OrganizationMemberRole.MEMBER]) {
      const s = await inst.staff(role);
      expect((await as(s.token).post(url, { planCode: 'STARTER', idempotencyKey: idemKey() })).status).toBe(403);
    }
    expect(await PaymentOrder.countDocuments({ organizationId: inst.organization._id })).toBe(1);
  });

  it('[TC-OBILL-009] a suspended or archived organization cannot buy (409) and no order is created', async () => {
    for (const status of [OrganizationStatus.SUSPENDED, OrganizationStatus.ARCHIVED]) {
      const inst = await orgWithStaff({ type: OrganizationType.INSTITUTE, status });
      const res = await as(inst.ownerToken).post(orgUrl(inst.organization, '/billing/checkout/credits'), { planCode: 'STARTER', idempotencyKey: idemKey() });
      expect(res.status).toBe(409);
      expect(await PaymentOrder.countDocuments({ organizationId: inst.organization._id })).toBe(0);
      // History reads stay available.
      expect((await as(inst.ownerToken).get(orgUrl(inst.organization, '/billing/orders'))).status).toBe(200);
    }
    expect(gateway.createOrder).not.toHaveBeenCalled();
  });

  it('[TC-OBILL-010] provider not configured: 503 PAYMENT_PROVIDER_UNAVAILABLE; retrying the same key once it is configured completes the same order (no duplicate)', async () => {
    const inst = await institute();
    const url = orgUrl(inst.organization, '/billing/checkout/credits');
    const key = idemKey('noprov');
    gateway.restore();
    const down = await as(inst.ownerToken).post(url, { planCode: 'STARTER', idempotencyKey: key });
    expect(down.status).toBe(503);
    expect(down.body.code).toBe('PAYMENT_PROVIDER_UNAVAILABLE');

    gateway = installFakePaymentGateway();
    const retry = await as(inst.ownerToken).post(url, { planCode: 'STARTER', idempotencyKey: key });
    expect(retry.status).toBe(200);
    const orders = await PaymentOrder.find({ organizationId: inst.organization._id }).lean();
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ status: 'provider_created', providerOrderId: retry.body.data.providerOrderId });
  });

  it('[TC-OBILL-011] a provider error while creating the order leaves no provider reference; retrying the same key recovers into a single usable order', async () => {
    const inst = await institute();
    const url = orgUrl(inst.organization, '/billing/checkout/credits');
    const key = idemKey('flaky');
    gateway.createOrder.mockRejectedValueOnce(new Error('QA simulated gateway outage'));
    // The HTTP status of this failure is tracked as defect QA-BL-083 (phase2-E.defect.test.ts); here only the recovery is asserted.
    await as(inst.ownerToken).post(url, { planCode: 'STARTER', idempotencyKey: key });
    const afterFailure = await PaymentOrder.find({ organizationId: inst.organization._id }).lean();
    expect(afterFailure).toHaveLength(1);
    expect(afterFailure[0].providerOrderId).toBeUndefined();
    expect(afterFailure[0].status).toBe('created');

    const retry = await as(inst.ownerToken).post(url, { planCode: 'STARTER', idempotencyKey: key });
    expect(retry.status).toBe(200);
    expect(retry.body.data.paymentOrderId).toBe(afterFailure[0]._id.toString());
    const after = await PaymentOrder.find({ organizationId: inst.organization._id }).lean();
    expect(after).toHaveLength(1);
    expect(after[0].status).toBe('provider_created');
  });
});

describe('Company subscription checkout', () => {
  it('[TC-OBILL-012] the owner starts a subscription checkout priced from the company catalog; Enterprise, unknown plans and institute orgs are refused', async () => {
    const comp = await company();
    const url = orgUrl(comp.organization, '/billing/checkout/subscription');
    const ok = await as(comp.ownerToken).post(url, { planCode: 'COMPANY_GROWTH', idempotencyKey: idemKey(), amountPaise: 1 });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ amountPaise: 999900, currency: 'INR', purchaseType: 'organization_subscription', planCode: 'COMPANY_GROWTH' });
    const order = await PaymentOrder.findById(ok.body.data.paymentOrderId).lean();
    expect(order).toMatchObject({ buyerType: 'organization', purchaseType: 'organization_subscription', amountPaise: 999900, status: 'provider_created' });

    const enterprise = await as(comp.ownerToken).post(url, { planCode: 'COMPANY_ENTERPRISE', idempotencyKey: idemKey() });
    expect(enterprise.status).toBe(400);
    expect(enterprise.body.code).toBe('ORGANIZATION_PLAN_INVALID');
    expect((await as(comp.ownerToken).post(url, { planCode: 'STARTER', idempotencyKey: idemKey() })).body.code).toBe('ORGANIZATION_PLAN_INVALID');

    const inst = await institute();
    const wrongType = await as(inst.ownerToken).post(orgUrl(inst.organization, '/billing/checkout/subscription'), { planCode: 'COMPANY_STARTER', idempotencyKey: idemKey() });
    expect(wrongType.status).toBe(400);
    expect(wrongType.body.code).toBe('ORGANIZATION_BILLING_NOT_ALLOWED');

    const recruiter = await comp.staff(OrganizationMemberRole.RECRUITER);
    expect((await as(recruiter.token).post(url, { planCode: 'COMPANY_PRO', idempotencyKey: idemKey() })).status).toBe(403);
    expect(await PaymentOrder.countDocuments({ organizationId: { $in: [comp.organization._id, inst.organization._id] } })).toBe(1);
  });
});
