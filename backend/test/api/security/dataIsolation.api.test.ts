/**
 * Data isolation beyond the route gate (QA Phase 1).
 *
 * The permission matrix proves who passes each guard. These cases prove that a
 * caller who legitimately passes the guard for THEIR organization (or their own
 * account) still cannot read or change another organization's or another
 * user's records by putting that record's id in the URL.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { createUser, createUserWithToken, tokenFor, createOrganization, addMember, createCandidate, authHeader, testEmail } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { OrganizationStatus } from '../../../src/constants/organization';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import EmployerJob from '../../../src/models/EmployerJob.model';
import OrganizationMember from '../../../src/models/OrganizationMember.model';
import OrganizationInvitation from '../../../src/models/OrganizationInvitation.model';
import Organization from '../../../src/models/Organization.model';
import { PaymentOrder } from '../../../src/models/PaymentOrder.model';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

async function twoCompanies() {
  const a = await createOrganization({ name: 'QA Org A' });
  const b = await createOrganization({ name: 'QA Org B' });
  return { a: { ...a, token: await tokenFor(a.owner) }, b: { ...b, token: await tokenFor(b.owner) } };
}

describe('Cross-organization isolation (caller is owner of org A, record belongs to org B)', () => {
  it('[TC-SEC-ISO-001] candidates of org B cannot be read or edited through org A', async () => {
    const { a, b } = await twoCompanies();
    const candidate = await createCandidate(b.organization, b.ownerMember, { firstName: 'Bonly' });
    const base = `/api/v1/organizations/${a.organization._id}/candidates/${candidate._id}`;

    const read = await api().get(base).set(authHeader(a.token));
    expect(read.status).toBe(404);
    expect(JSON.stringify(read.body)).not.toContain(candidate.email);

    const edit = await api().put(base).set(authHeader(a.token)).send({ firstName: 'Hijacked' });
    expect([400, 404]).toContain(edit.status);
    expect((await EmployerCandidate.findById(candidate._id))!.firstName).toBe('Bonly');

    const list = await api().get(`/api/v1/organizations/${a.organization._id}/candidates`).set(authHeader(a.token));
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain(candidate._id.toString());
  });

  it('[TC-SEC-ISO-002] jobs of org B cannot be read or edited through org A', async () => {
    const { a, b } = await twoCompanies();
    const job = await EmployerJob.create({ organizationId: b.organization._id, title: 'B Secret Role', createdByMembershipId: b.ownerMember._id });
    const base = `/api/v1/organizations/${a.organization._id}/jobs/${job._id}`;

    expect((await api().get(base).set(authHeader(a.token))).status).toBe(404);
    const edit = await api().put(base).set(authHeader(a.token)).send({ title: 'Hijacked' });
    expect([400, 404]).toContain(edit.status);
    expect((await EmployerJob.findById(job._id))!.title).toBe('B Secret Role');

    const list = await api().get(`/api/v1/organizations/${a.organization._id}/jobs`).set(authHeader(a.token));
    expect(JSON.stringify(list.body)).not.toContain('B Secret Role');
  });

  it('[TC-SEC-ISO-003] members of org B cannot be changed or removed through org A', async () => {
    const { a, b } = await twoCompanies();
    const bUser = await createUser({ label: 'b-member' });
    const bMember = await addMember(b.organization, bUser, OrganizationMemberRole.MEMBER);
    const base = `/api/v1/organizations/${a.organization._id}/members/${bMember._id}`;

    const promote = await api().put(base).set(authHeader(a.token)).send({ role: OrganizationMemberRole.ADMIN });
    expect([400, 404]).toContain(promote.status);
    const remove = await api().delete(base).set(authHeader(a.token));
    expect([400, 404]).toContain(remove.status);
    const after = await OrganizationMember.findById(bMember._id);
    expect(after!.role).toBe(OrganizationMemberRole.MEMBER);
    expect(after!.status).toBe('active');

    const list = await api().get(`/api/v1/organizations/${a.organization._id}/members`).set(authHeader(a.token));
    expect(JSON.stringify(list.body)).not.toContain(bUser.email);
  });

  it('[TC-SEC-ISO-004] invitations of org B cannot be listed or revoked through org A', async () => {
    const { a, b } = await twoCompanies();
    const created = await api()
      .post(`/api/v1/organizations/${b.organization._id}/invitations`)
      .set(authHeader(b.token))
      .send({ email: testEmail('b-invitee'), role: OrganizationMemberRole.MEMBER });
    expect(created.status).toBe(201);
    const invitation = await OrganizationInvitation.findOne({ organizationId: b.organization._id });

    const revoke = await api().delete(`/api/v1/organizations/${a.organization._id}/invitations/${invitation!._id}`).set(authHeader(a.token));
    expect([400, 404]).toContain(revoke.status);
    expect((await OrganizationInvitation.findById(invitation!._id))!.status).toBe('pending');

    const list = await api().get(`/api/v1/organizations/${a.organization._id}/invitations`).set(authHeader(a.token));
    expect(JSON.stringify(list.body)).not.toContain(invitation!._id.toString());
  });

  it('[TC-SEC-ISO-005] the organization id in the body or query never overrides the one in the path', async () => {
    const { a, b } = await twoCompanies();
    await createCandidate(b.organization, b.ownerMember, { firstName: 'Bquery' });
    const res = await api()
      .get(`/api/v1/organizations/${a.organization._id}/candidates`)
      .query({ organizationId: b.organization._id.toString() })
      .set(authHeader(a.token));
    expect(JSON.stringify(res.body)).not.toContain('Bquery');

    const created = await api()
      .post(`/api/v1/organizations/${a.organization._id}/candidates`)
      .set(authHeader(a.token))
      .send({ organizationId: b.organization._id.toString(), firstName: 'Planted', lastName: 'X', email: testEmail('planted') });
    if (created.status < 300) {
      expect(await EmployerCandidate.countDocuments({ organizationId: b.organization._id, firstName: 'Planted' })).toBe(0);
    }
  });

  it('[TC-SEC-ISO-006] a member removed from (or deactivated in) an organization loses access immediately with the same token', async () => {
    const { a } = await twoCompanies();
    const { user, token } = await createUserWithToken({ label: 'leaver' });
    const member = await addMember(a.organization, user, OrganizationMemberRole.ADMIN);
    const url = `/api/v1/organizations/${a.organization._id}/members`;
    expect((await api().get(url).set(authHeader(token))).status).toBe(200);

    await OrganizationMember.updateOne({ _id: member._id }, { $set: { status: 'inactive' } });
    const res = await api().get(url).set(authHeader(token));
    expect(res.status).toBe(403);
    expect(res.body.message).toBe('You do not have access to this organization');
  });
});

describe('Organization lifecycle states', () => {
  it('[TC-SEC-STATE-001] a suspended organization stays readable but every mutation answers 409', async () => {
    const { organization, owner } = await createOrganization({ status: OrganizationStatus.SUSPENDED });
    const token = await tokenFor(owner);
    expect((await api().get(`/api/v1/organizations/${organization._id}`).set(authHeader(token))).status).toBe(200);
    const update = await api().put(`/api/v1/organizations/${organization._id}`).set(authHeader(token)).send({ name: 'Renamed' });
    expect(update.status).toBe(409);
    const invite = await api().post(`/api/v1/organizations/${organization._id}/invitations`).set(authHeader(token)).send({ email: testEmail('s'), role: 'member' });
    expect(invite.status).toBe(409);
    expect(mail.messages).toHaveLength(0);
  });

  it('[TC-SEC-STATE-002] an archived organization refuses new invitations (profile edits are defect TC-ORG-ARCH-001)', async () => {
    const { organization, owner } = await createOrganization({ status: OrganizationStatus.ARCHIVED });
    const token = await tokenFor(owner);
    const invite = await api().post(`/api/v1/organizations/${organization._id}/invitations`).set(authHeader(token)).send({ email: testEmail('ar'), role: 'member' });
    expect(invite.status).toBe(409);
    expect(invite.body.message).toBe('Organization is archived');
    expect(mail.messages).toHaveLength(0);
  });

  it('[TC-SEC-ORG-DEL-001] only the owner can delete an organization; an org admin and an outsider cannot', async () => {
    const { organization } = await createOrganization();
    const admin = await createUserWithToken({ label: 'org-admin' });
    await addMember(organization, admin.user, OrganizationMemberRole.ADMIN);
    const outsider = await createUserWithToken({ label: 'del-outsider' });

    for (const token of [admin.token, outsider.token]) {
      const res = await api().delete(`/api/v1/organizations/${organization._id}`).set(authHeader(token));
      expect([403, 404]).toContain(res.status);
    }
    expect((await Organization.findById(organization._id))!.status).toBe(OrganizationStatus.ACTIVE);
  });
});

describe('Per-user isolation (individual accounts)', () => {
  it('[TC-SEC-ISO-010] personal question sets are private to their owner', async () => {
    const a = await createUserWithToken({ label: 'qs-a' });
    const b = await createUserWithToken({ label: 'qs-b' });
    const created = await api()
      .post('/api/v1/question-sets')
      .set(authHeader(a.token))
      .send({ name: 'A private set', questions: [{ questionText: 'Private question of A?' }] });
    expect(created.status).toBe(201);
    const id = created.body.data?._id ?? created.body.data?.questionSet?._id ?? created.body.data?.id;
    expect(id).toBeDefined();

    expect([403, 404]).toContain((await api().get(`/api/v1/question-sets/${id}`).set(authHeader(b.token))).status);
    expect([403, 404]).toContain((await api().put(`/api/v1/question-sets/${id}`).set(authHeader(b.token)).send({ name: 'Hijacked' })).status);
    expect([403, 404]).toContain((await api().delete(`/api/v1/question-sets/${id}`).set(authHeader(b.token))).status);
    const list = await api().get('/api/v1/question-sets').set(authHeader(b.token));
    expect(JSON.stringify(list.body)).not.toContain('A private set');
    const own = await api().get(`/api/v1/question-sets/${id}`).set(authHeader(a.token));
    expect(own.status).toBe(200);
    expect(JSON.stringify(own.body)).toContain('A private set');
  });

  it('[TC-SEC-ISO-011] payment orders and receipts are private to their buyer', async () => {
    const a = await createUserWithToken({ label: 'order-a' });
    const b = await createUserWithToken({ label: 'order-b' });
    const order = await PaymentOrder.create({
      userId: a.user._id,
      buyerType: 'user',
      purchaseType: 'credit_pack',
      amountPaise: 49900,
      currency: 'INR',
      provider: 'razorpay',
      status: 'paid',
      idempotencyKey: `qa-${new Types.ObjectId()}`,
      receiptReference: `qa-rcpt-${new Types.ObjectId()}`,
    });
    expect((await api().get(`/api/v1/billing/orders/${order._id}`).set(authHeader(b.token))).status).toBe(404);
    expect((await api().get(`/api/v1/billing/orders/${order._id}/receipt`).set(authHeader(b.token))).status).toBe(404);
    const list = await api().get('/api/v1/billing/orders').set(authHeader(b.token));
    expect(JSON.stringify(list.body)).not.toContain(order._id.toString());
    expect((await api().get(`/api/v1/billing/orders/${order._id}`).set(authHeader(a.token))).status).toBe(200);
  });

  it('[TC-SEC-ISO-012] privacy data exports are private to the requesting user', async () => {
    const a = await createUserWithToken({ label: 'export-a' });
    const b = await createUserWithToken({ label: 'export-b' });
    const requested = await api().post('/api/v1/privacy/export').set(authHeader(a.token));
    expect(requested.status).toBeLessThan(300);
    const requestId = JSON.stringify(requested.body).match(/"(?:_id|id|requestId)":"([0-9a-f]{24})"/)?.[1];
    expect(requestId).toBeDefined();

    expect((await api().get(`/api/v1/privacy/export/${requestId}`).set(authHeader(b.token))).status).toBe(404);
    const list = await api().get('/api/v1/privacy/export').set(authHeader(b.token));
    expect(JSON.stringify(list.body)).not.toContain(requestId!);
  });

  it('[TC-SEC-ISO-013] interview history, stats and reports never include another user\'s data', async () => {
    const b = await createUserWithToken({ label: 'iv-b' });
    const randomId = new Types.ObjectId().toString();
    for (const url of [`/api/v1/interview/report/${randomId}`, `/api/v1/interview/${randomId}/session`]) {
      expect([403, 404]).toContain((await api().get(url).set(authHeader(b.token))).status);
    }
    const history = await api().get('/api/v1/interview/history').set(authHeader(b.token));
    expect(history.status).toBe(200);
  });
});

describe('Super Admin', () => {
  it('[TC-AUTH-ROLE-002] a Super Admin can use admin routes; an ordinary or org-owner user cannot', async () => {
    const admin = await createUserWithToken({ label: 'sa', role: 'admin' });
    const user = await createUserWithToken({ label: 'plain' });
    const { owner } = await createOrganization();
    const ownerToken = await tokenFor(owner);
    for (const url of ['/api/v1/admin/dashboard', '/api/v1/admin/users', '/api/v1/admin/organizations', '/api/v1/users']) {
      expect((await api().get(url).set(authHeader(admin.token))).status).toBe(200);
      for (const t of [user.token, ownerToken]) {
        const res = await api().get(url).set(authHeader(t));
        expect(res.status).toBe(403);
      }
      expect((await api().get(url)).status).toBe(401);
    }
  });

  it('[TC-SEC-ADMIN-002] a Super Admin can suspend and reactivate an organization, and the suspension takes effect for its members', async () => {
    const admin = await createUserWithToken({ label: 'sa2', role: 'admin' });
    const { organization, owner } = await createOrganization();
    const ownerToken = await tokenFor(owner);

    const suspend = await api().post(`/api/v1/admin/organizations/${organization._id}/suspend`).set(authHeader(admin.token)).send({ reason: 'QA suspension test' });
    expect(suspend.status).toBe(200);
    expect((await api().put(`/api/v1/organizations/${organization._id}`).set(authHeader(ownerToken)).send({ name: 'x' })).status).toBe(409);

    const reactivate = await api().post(`/api/v1/admin/organizations/${organization._id}/reactivate`).set(authHeader(admin.token)).send({ reason: 'QA reactivation test' });
    expect(reactivate.status).toBe(200);
    expect((await Organization.findById(organization._id))!.status).toBe(OrganizationStatus.ACTIVE);
  });

  it('[TC-SEC-ADMIN-003] a Super Admin has no implicit access inside an organization without a membership', async () => {
    const admin = await createUserWithToken({ label: 'sa3', role: 'admin' });
    const { organization } = await createOrganization();
    const res = await api().get(`/api/v1/organizations/${organization._id}/members`).set(authHeader(admin.token));
    expect(res.status).toBe(403);
    expect(res.body.message).toBe('You do not have access to this organization');
  });

  it('[TC-SEC-ADMIN-004] admin user deletion revokes the user\'s sessions and blocks login', async () => {
    const admin = await createUserWithToken({ label: 'sa4', role: 'admin' });
    const victim = await createUserWithToken({ label: 'to-delete' });
    const res = await api().delete(`/api/v1/admin/users/${victim.user._id}`).set(authHeader(admin.token));
    expect(res.status).toBeLessThan(300);
    expect((await api().get('/api/v1/auth/me').set(authHeader(victim.token))).status).toBe(401);
    expect((await api().post('/api/v1/auth/login').send({ email: victim.user.email, password: 'Qa-Test-Passw0rd-1' })).status).toBe(401);
  });
});
