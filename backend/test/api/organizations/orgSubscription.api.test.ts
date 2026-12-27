/**
 * QA Phase 2, group E — M14 company subscription lifecycle: purchase via the
 * fake gateway, entitlements, upgrade, scheduled downgrade, cancellation and the
 * read-only contract view.
 */
import { createUser, tokenFor } from '../helpers/factories';
import Organization from '../../../src/models/Organization.model';
import { installFakePaymentGateway, FakePaymentGateway, orgWithStaff, OrgWithStaff, orgUrl, as, idemKey } from './fixtures';
import { OrganizationSubscription } from '../../../src/models/OrganizationSubscription.model';
import { OrganizationContract } from '../../../src/models/OrganizationContract.model';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';

let gateway: FakePaymentGateway;
beforeEach(() => {
  gateway = installFakePaymentGateway();
});
afterEach(() => gateway.restore());

const company = (status?: OrganizationStatus) => orgWithStaff({ type: OrganizationType.COMPANY, status });

async function subscribe(org: OrgWithStaff, planCode: string) {
  const co = await as(org.ownerToken).post(orgUrl(org.organization, '/billing/checkout/subscription'), { planCode, idempotencyKey: idemKey('sub') });
  expect(co.status).toBe(200);
  const res = await as(org.ownerToken).post('/api/v1/billing/payments/verify', { paymentOrderId: co.body.data.paymentOrderId, ...gateway.pay(co.body.data.providerOrderId) });
  expect(res.status).toBe(200);
  return res;
}

const status = (org: OrgWithStaff, token = org.ownerToken) => as(token).get(orgUrl(org.organization, '/billing/subscription'));

describe('Company subscription', () => {
  it('[TC-OBILL-024] with no subscription the company is legacy/grandfathered; downgrade is refused and cancel is a harmless no-op', async () => {
    const comp = await company();
    const res = await status(comp);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      subscription: null,
      entitlements: { billingType: 'company_subscription', features: [], limits: {}, legacyGrandfathered: true },
      contract: null,
    });
    const downgrade = await as(comp.ownerToken).post(orgUrl(comp.organization, '/billing/subscription/downgrade'), { planCode: 'COMPANY_STARTER' });
    expect(downgrade.status).toBe(400);
    const cancel = await as(comp.ownerToken).post(orgUrl(comp.organization, '/billing/subscription/cancel'), {});
    expect(cancel.status).toBe(200);
    expect(cancel.body.message).toBe('No subscription to cancel');
    expect((await as(comp.ownerToken).post(orgUrl(comp.organization, '/billing/subscription/downgrade/cancel'), {})).status).toBe(200);
    expect(await OrganizationSubscription.countDocuments({ organizationId: comp.organization._id })).toBe(0);

    const inst = await orgWithStaff({ type: OrganizationType.INSTITUTE });
    const instStatus = await status(inst);
    expect(instStatus.body.data.entitlements).toMatchObject({ billingType: 'institute_prepaid', legacyGrandfathered: true });
  });

  it('[TC-OBILL-025] a paid subscription activates for 30 days with the plan\'s features; buying the same active plan again is refused', async () => {
    const comp = await company();
    const settled = await subscribe(comp, 'COMPANY_GROWTH');
    expect(settled.body.data).toMatchObject({ purchaseType: 'organization_subscription', status: 'paid', planCode: 'COMPANY_GROWTH', subscription: { status: 'active' } });

    const recruiter = await comp.staff(OrganizationMemberRole.RECRUITER);
    const res = await status(comp, recruiter.token);
    const sub = res.body.data.subscription;
    expect(sub).toMatchObject({ planCode: 'COMPANY_GROWTH', status: 'active', cancelAtPeriodEnd: false, autoRenew: false, source: 'payment' });
    const days = (new Date(sub.currentPeriodEnd).getTime() - new Date(sub.currentPeriodStart).getTime()) / 86400000;
    expect(days).toBe(30);
    expect(res.body.data.entitlements).toMatchObject({ planCode: 'COMPANY_GROWTH', subscriptionStatus: 'active', legacyGrandfathered: false });
    expect(res.body.data.entitlements.features).toEqual(expect.arrayContaining(['team_members', 'analytics']));
    expect(res.body.data.entitlements.features).not.toContain('integrations');

    const again = await as(comp.ownerToken).post(orgUrl(comp.organization, '/billing/checkout/subscription'), { planCode: 'COMPANY_GROWTH', idempotencyKey: idemKey() });
    expect(again.status).toBe(400);
    expect(again.body.code).toBe('ORGANIZATION_SUBSCRIPTION_ALREADY_ACTIVE');
    expect(await OrganizationSubscription.countDocuments({ organizationId: comp.organization._id })).toBe(1);
  });

  it('[TC-OBILL-026] upgrading through a new paid checkout updates the single current subscription in place', async () => {
    const comp = await company();
    await subscribe(comp, 'COMPANY_STARTER');
    await subscribe(comp, 'COMPANY_PRO');
    const rows = await OrganizationSubscription.find({ organizationId: comp.organization._id }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ planCode: 'COMPANY_PRO', status: 'active', source: 'payment' });
    expect((await status(comp)).body.data.entitlements.features).toContain('integrations');
  });

  it('[TC-OBILL-027] downgrade is scheduled for the period end (never immediate), is idempotent, refuses non-downgrades, and can be cancelled', async () => {
    const comp = await company();
    await subscribe(comp, 'COMPANY_GROWTH');
    const url = orgUrl(comp.organization, '/billing/subscription/downgrade');
    const up = await as(comp.ownerToken).post(url, { planCode: 'COMPANY_PRO' });
    expect(up.status).toBe(400);
    expect((await as(comp.ownerToken).post(url, { planCode: 'COMPANY_GROWTH' })).status).toBe(400);
    expect((await as(comp.ownerToken).post(url, { planCode: 'NOPE' })).status).toBe(400);
    expect((await as(comp.ownerToken).post(url, {})).status).toBe(400);

    const scheduled = await as(comp.ownerToken).post(url, { planCode: 'COMPANY_STARTER' });
    expect(scheduled.status).toBe(200);
    expect(scheduled.body.data).toEqual({ status: 'active', planCode: 'COMPANY_GROWTH', pendingNextPlanCode: 'COMPANY_STARTER' });
    expect((await as(comp.ownerToken).post(url, { planCode: 'COMPANY_STARTER' })).body.data.pendingNextPlanCode).toBe('COMPANY_STARTER');
    expect((await status(comp)).body.data.entitlements.planCode).toBe('COMPANY_GROWTH');

    const cancelled = await as(comp.ownerToken).post(orgUrl(comp.organization, '/billing/subscription/downgrade/cancel'), {});
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.pendingNextPlanCode).toBeUndefined();
    const row = await OrganizationSubscription.findOne({ organizationId: comp.organization._id }).lean();
    expect(row).toMatchObject({ planCode: 'COMPANY_GROWTH', status: 'active' });
    expect(row!.pendingNextPlanCode).toBeUndefined();
  });

  it('[TC-OBILL-028] cancel at period end keeps the plan active until then; immediate cancel ends it and the org has no current subscription', async () => {
    const comp = await company();
    await subscribe(comp, 'COMPANY_STARTER');
    const url = orgUrl(comp.organization, '/billing/subscription/cancel');
    const atEnd = await as(comp.ownerToken).post(url, { cancelAtPeriodEnd: true });
    expect(atEnd.status).toBe(200);
    expect(atEnd.body.data).toEqual({ status: 'active', cancelAtPeriodEnd: true });
    expect((await status(comp)).body.data.subscription).toMatchObject({ status: 'active', cancelAtPeriodEnd: true });

    expect((await as(comp.ownerToken).post(url, { cancelAtPeriodEnd: 'soon' })).status).toBe(400);
    const now = await as(comp.ownerToken).post(url, { cancelAtPeriodEnd: false });
    expect(now.status).toBe(200);
    expect(now.body.data).toEqual({ status: 'cancelled', cancelAtPeriodEnd: false });
    const row = await OrganizationSubscription.findOne({ organizationId: comp.organization._id }).lean();
    expect(row!.status).toBe('cancelled');
    expect(row!.cancelledAt).toBeInstanceOf(Date);
    const after = await status(comp);
    expect(after.body.data.subscription).toBeNull();
  });

  it('[TC-OBILL-029] only owner/admin manage the subscription: recruiter, trainer and member get 403 on downgrade/cancel; an outsider cannot even read it', async () => {
    const comp = await company();
    await subscribe(comp, 'COMPANY_GROWTH');
    const admin = await comp.staff(OrganizationMemberRole.ADMIN);
    expect((await as(admin.token).post(orgUrl(comp.organization, '/billing/subscription/downgrade'), { planCode: 'COMPANY_STARTER' })).status).toBe(200);
    for (const role of [OrganizationMemberRole.RECRUITER, OrganizationMemberRole.TRAINER, OrganizationMemberRole.MEMBER]) {
      const s = await comp.staff(role);
      expect((await as(s.token).post(orgUrl(comp.organization, '/billing/subscription/cancel'), {})).status).toBe(403);
      expect((await as(s.token).post(orgUrl(comp.organization, '/billing/subscription/downgrade/cancel'), {})).status).toBe(403);
    }
    const outsider = await createUser({ label: 'sub-outsider' });
    expect((await status(comp, await tokenFor(outsider))).status).toBe(403);
    expect(await OrganizationSubscription.findOne({ organizationId: comp.organization._id }).lean()).toMatchObject({ status: 'active', pendingNextPlanCode: 'COMPANY_STARTER' });
  });

  it('[TC-OBILL-030] the active contract is shown read-only to members of its own organization only', async () => {
    const comp = await company();
    const other = await company();
    const admin = await createUser({ label: 'platform-admin', role: 'admin' });
    await OrganizationContract.create({
      organizationId: comp.organization._id,
      contractCode: 'QA-CONTRACT-001',
      status: 'active',
      startDate: new Date('2026-01-01T00:00:00Z'),
      endDate: new Date('2027-01-01T00:00:00Z'),
      billingModel: 'annual',
      planCode: 'COMPANY_ENTERPRISE',
      creditAllowance: 500,
      renewalTerms: 'Annual renewal',
      createdByAdminUserId: admin._id,
    });
    await OrganizationContract.create({
      organizationId: comp.organization._id,
      contractCode: 'QA-CONTRACT-DRAFT',
      status: 'draft',
      startDate: new Date('2027-01-01T00:00:00Z'),
      billingModel: 'annual',
      createdByAdminUserId: admin._id,
    });
    const member = await comp.staff(OrganizationMemberRole.MEMBER);
    const res = await as(member.token).get(orgUrl(comp.organization, '/billing/contract'));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ contractCode: 'QA-CONTRACT-001', status: 'active', billingModel: 'annual', planCode: 'COMPANY_ENTERPRISE', creditAllowance: 500, renewalTerms: 'Annual renewal' });
    expect(JSON.stringify(res.body)).not.toMatch(/contractValueInrPaise|createdByAdminUserId/);
    expect((await status(comp, member.token)).body.data.contract).toMatchObject({ contractCode: 'QA-CONTRACT-001' });

    const otherView = await as(other.ownerToken).get(orgUrl(other.organization, '/billing/contract'));
    expect(otherView.status).toBe(200);
    expect(otherView.body.data).toBeNull();
    expect((await as(other.ownerToken).get(orgUrl(comp.organization, '/billing/contract'))).status).toBe(403);
  });

  it('[TC-OBILL-031] a suspended company keeps read access to its subscription but cannot change it (409)', async () => {
    const comp = await company();
    await subscribe(comp, 'COMPANY_GROWTH');
    await Organization.updateOne({ _id: comp.organization._id }, { $set: { status: OrganizationStatus.SUSPENDED } });
    expect((await status(comp)).status).toBe(200);
    expect((await as(comp.ownerToken).post(orgUrl(comp.organization, '/billing/subscription/cancel'), {})).status).toBe(409);
    expect((await as(comp.ownerToken).post(orgUrl(comp.organization, '/billing/subscription/downgrade'), { planCode: 'COMPANY_STARTER' })).status).toBe(409);
    expect(await OrganizationSubscription.findOne({ organizationId: comp.organization._id }).lean()).toMatchObject({ status: 'active', planCode: 'COMPANY_GROWTH' });
  });
});
