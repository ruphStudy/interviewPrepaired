/**
 * QA Phase 2, group E — regression tests for OPEN defects found in organization
 * management, organization billing and transactional email. Each test asserts
 * the CORRECT behaviour, so it fails until the defect is fixed. Placeholder bug
 * ids (QA-BL-P2-E<n>) are renumbered centrally.
 */
import { createUser, testEmail } from '../api/helpers/factories';
import { captureEmails, EmailSink } from '../api/helpers/emailSink';
import { installFakePaymentGateway, FakePaymentGateway, orgWithStaff, orgUrl, as, idemKey } from '../api/organizations/fixtures';
import OrganizationInvitation from '../../src/models/OrganizationInvitation.model';
import { PaymentOrder } from '../../src/models/PaymentOrder.model';
import { OrganizationBillingProfile } from '../../src/models/OrganizationBillingProfile.model';
import { OrganizationType } from '../../src/constants/organization';
import { OrganizationMemberRole } from '../../src/constants/organizationMember';
import { raceBarrier, restoreRaceBarriers, sameId } from './helpers/raceBarrier';
import { OrganizationInvitationStatus } from '../../src/constants/organizationInvitation';

let mail: EmailSink;
let gateway: FakePaymentGateway;
beforeEach(() => {
  mail = captureEmails();
  gateway = installFakePaymentGateway();
});
afterEach(() => {
  gateway.restore();
  mail.restore();
  restoreRaceBarriers();
});

describe('Organization management defects', () => {
  it('[TC-ORG-MGMT-018] QA-BL-091: PUT /organizations/:id with settings.timezone must not reset the other settings saved through /settings', async () => {
    const org = await orgWithStaff();
    const settingsUrl = orgUrl(org.organization, '/settings');
    const saved = await as(org.ownerToken).put(settingsUrl, { locale: 'fr-FR', dateFormat: 'YYYY-MM-DD', timeFormat: '24h', defaultInterviewLanguage: 'hi-IN' });
    expect(saved.status).toBe(200);

    const update = await as(org.ownerToken).put(orgUrl(org.organization), { settings: { timezone: 'Europe/London' } });
    expect(update.status).toBe(200);

    const after = await as(org.ownerToken).get(settingsUrl);
    expect(after.body.data.settings).toEqual({
      timezone: 'Europe/London',
      locale: 'fr-FR',
      dateFormat: 'YYYY-MM-DD',
      timeFormat: '24h',
      defaultInterviewLanguage: 'hi-IN',
    });
  });

  it('[TC-ORG-MEM-021] QA-BL-092: simultaneous invitations of the same person must leave exactly one pending invitation (one live link)', async () => {
    const org = await orgWithStaff();
    const person = await createUser({ label: 'double-invited' });
    const url = orgUrl(org.organization, '/invitations');
    // A double-click (here: five identical submissions at once). Deterministic interleaving: the first two invitation
    // inserts wait for each other, so while the defect is open two requests pass the "already pending?" check before
    // either writes.
    raceBarrier({ model: 'OrganizationInvitation', op: 'save', isNew: true, where: (d) => sameId(d.get('organizationId'), org.organization._id) && d.get('email') === person.email });
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => as(org.ownerToken).post(url, { email: person.email, role: 'member' })));
    expect(results).toHaveLength(5);
    expect(await OrganizationInvitation.countDocuments({ organizationId: org.organization._id, email: person.email, status: OrganizationInvitationStatus.PENDING })).toBe(1);
  });
});

describe('Organization billing defects', () => {
  it('[TC-OBILL-032] QA-BL-083: a payment-gateway error during checkout answers 503 PAYMENT_PROVIDER_UNAVAILABLE without echoing the gateway error text', async () => {
    const inst = await orgWithStaff({ type: OrganizationType.INSTITUTE });
    gateway.createOrder.mockRejectedValueOnce(new Error('QA gateway internal detail 7f3a'));
    const res = await as(inst.ownerToken).post(orgUrl(inst.organization, '/billing/checkout/credits'), { planCode: 'STARTER', idempotencyKey: idemKey() });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('PAYMENT_PROVIDER_UNAVAILABLE');
    expect(JSON.stringify(res.body)).not.toContain('7f3a');
  });

  it('[TC-OBILL-033] QA-BL-109: the billing profile rejects a billingEmail that is not an email address (400) and stores nothing', async () => {
    const inst = await orgWithStaff({ type: OrganizationType.INSTITUTE });
    const res = await as(inst.ownerToken).patch(orgUrl(inst.organization, '/billing/profile'), { billingEmail: 'not-an-email' });
    expect(res.status).toBe(400);
    expect(await OrganizationBillingProfile.countDocuments({ organizationId: inst.organization._id })).toBe(0);
  });

  it('[TC-OBILL-034] QA-BL-093: an organization purchase is not part of the buyer\'s personal billing history and stays unreadable there after they leave the organization', async () => {
    const inst = await orgWithStaff({ type: OrganizationType.INSTITUTE });
    const admin = await inst.staff(OrganizationMemberRole.ADMIN, 'org-buyer');
    const co = await as(admin.token).post(orgUrl(inst.organization, '/billing/checkout/credits'), { planCode: 'STARTER', idempotencyKey: idemKey() });
    expect(co.status).toBe(200);
    const paid = await as(admin.token).post('/api/v1/billing/payments/verify', { paymentOrderId: co.body.data.paymentOrderId, ...gateway.pay(co.body.data.providerOrderId) });
    expect(paid.status).toBe(200);
    expect((await PaymentOrder.findById(co.body.data.paymentOrderId).lean())!.buyerType).toBe('organization');

    // The admin leaves the organization.
    expect((await as(inst.ownerToken).delete(orgUrl(inst.organization, `/members/${admin.member._id}`))).status).toBe(200);

    const personal = await as(admin.token).get('/api/v1/billing/orders');
    expect(personal.status).toBe(200);
    expect(personal.body.data.orders.map((o: { id: string }) => o.id)).not.toContain(co.body.data.paymentOrderId);
    expect((await as(admin.token).get(`/api/v1/billing/orders/${co.body.data.paymentOrderId}`)).status).toBe(404);
    expect((await as(admin.token).get(`/api/v1/billing/orders/${co.body.data.paymentOrderId}/receipt`)).status).toBe(404);
  });
});

describe('Transactional email defects', () => {
  it('[TC-MAIL-014] QA-BL-052: an organization name is HTML-escaped everywhere in the invitation email, including the hidden preheader', async () => {
    const org = await orgWithStaff({ name: 'Evil <a href="https://phish.example">Click</a> Co' });
    const email = testEmail('preheader-invitee');
    const res = await as(org.ownerToken).post(orgUrl(org.organization, '/invitations'), { email, role: 'member' });
    expect(res.status).toBe(201);
    const message = mail.latestTo(email);
    expect(message.html).not.toContain('<a href="https://phish.example">');
    expect(message.html).toContain('Evil &lt;a href=');
  });
});
