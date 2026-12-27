/**
 * QA Phase 2, group E — M06 invitation administration (list, filters, lazy
 * expiry, revoke state machine, re-inviting former members, conflicts). Token
 * validity, replay and email-binding are already covered by
 * test/api/invitations/*; this file covers what an owner/admin does with the
 * invitation list and how it interacts with memberships.
 */
import { createUserWithToken } from '../helpers/factories';
import { captureEmails, extractLinkToken, EmailSink } from '../helpers/emailSink';
import { orgWithStaff, orgUrl, as, errorFields } from './fixtures';
import OrganizationInvitation from '../../../src/models/OrganizationInvitation.model';
import OrganizationMember from '../../../src/models/OrganizationMember.model';
import { User } from '../../../src/models/user.model';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

const invUrl = (org: { organization: Parameters<typeof orgUrl>[0] }, id = '') => orgUrl(org.organization, `/invitations${id ? `/${id}` : ''}`);

describe('Invitation administration', () => {
  it('[TC-ORG-MEM-014] owner and admin list invitations newest first with status/role filters and pagination; stale pending rows are reported as expired', async () => {
    const org = await orgWithStaff();
    const admin = await org.staff(OrganizationMemberRole.ADMIN);
    const emails = ['inv-a@qa.example.com', 'inv-b@qa.example.com', 'inv-c@qa.example.com'];
    const roles = ['member', 'recruiter', 'member'];
    for (let i = 0; i < emails.length; i += 1) {
      expect((await as(org.ownerToken).post(invUrl(org), { email: emails[i], role: roles[i] })).status).toBe(201);
    }
    await OrganizationInvitation.updateOne({ organizationId: org.organization._id, email: emails[0] }, { $set: { expiresAt: new Date(Date.now() - 1000) } });

    const all = await as(admin.token).get(invUrl(org));
    expect(all.status).toBe(200);
    expect(all.body.data.pagination).toEqual({ page: 1, limit: 20, total: 3, pages: 1 });
    expect(all.body.data.invitations.map((i: { email: string }) => i.email)).toEqual([...emails].reverse());
    expect(JSON.stringify(all.body)).not.toContain('tokenHash');
    expect((await OrganizationInvitation.findOne({ email: emails[0] }).lean())!.status).toBe('expired');

    const pending = await as(org.ownerToken).get(`${invUrl(org)}?status=pending`);
    expect(pending.body.data.invitations.map((i: { email: string }) => i.email).sort()).toEqual([emails[1], emails[2]]);
    const recruiters = await as(org.ownerToken).get(`${invUrl(org)}?role=recruiter`);
    expect(recruiters.body.data.invitations.map((i: { email: string }) => i.email)).toEqual([emails[1]]);
    const page2 = await as(org.ownerToken).get(`${invUrl(org)}?page=2&limit=2`);
    expect(page2.body.data.invitations).toHaveLength(1);
    expect(page2.body.data.pagination).toEqual({ page: 2, limit: 2, total: 3, pages: 2 });

    for (const q of ['status=lost', 'role=owner', 'limit=101']) {
      expect((await as(org.ownerToken).get(`${invUrl(org)}?${q}`)).status).toBe(400);
    }
  });

  it('[TC-ORG-MEM-015] revoke state machine: pending -> revoked (persisted, re-revoke is idempotent), accepted and expired invitations cannot be revoked (409), unknown id 404', async () => {
    const org = await orgWithStaff();
    const pending = await as(org.ownerToken).post(invUrl(org), { email: 'to-revoke@qa.example.com', role: 'member' });
    const pendingId = pending.body.data.invitation.id as string;
    const revoked = await as(org.ownerToken).delete(invUrl(org, pendingId));
    expect(revoked.status).toBe(200);
    expect(revoked.body.data.invitation).toMatchObject({ id: pendingId, status: 'revoked' });
    const stored = await OrganizationInvitation.findById(pendingId).lean();
    expect(stored!.status).toBe('revoked');
    expect(stored!.revokedAt).toBeInstanceOf(Date);
    expect((await as(org.ownerToken).delete(invUrl(org, pendingId))).status).toBe(200);

    const acceptor = await createUserWithToken({ label: 'acceptor' });
    const created = await as(org.ownerToken).post(invUrl(org), { email: acceptor.user.email, role: 'recruiter' });
    const token = extractLinkToken(mail.latestTo(acceptor.user.email), 'accept-invite');
    expect((await as(acceptor.token).post(`/api/v1/organization-invitations/${token}/accept`)).status).toBe(200);
    expect((await as(org.ownerToken).delete(invUrl(org, created.body.data.invitation.id))).status).toBe(409);
    expect((await OrganizationMember.findOne({ organizationId: org.organization._id, userId: acceptor.user._id }).lean())!.status).toBe('active');

    const stale = await as(org.ownerToken).post(invUrl(org), { email: 'stale@qa.example.com', role: 'member' });
    await OrganizationInvitation.updateOne({ _id: stale.body.data.invitation.id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await as(org.ownerToken).delete(invUrl(org, stale.body.data.invitation.id))).status).toBe(409);
    expect((await OrganizationInvitation.findById(stale.body.data.invitation.id).lean())!.status).toBe('expired');

    expect((await as(org.ownerToken).delete(invUrl(org, '0123456789abcdef01234567'))).status).toBe(404);
    expect((await as(org.ownerToken).delete(invUrl(org, 'zzz'))).status).toBe(400);
  });

  it('[TC-ORG-MEM-016] inviting the owner or an active member is a 409 conflict and creates no invitation', async () => {
    const org = await orgWithStaff();
    const active = await org.staff(OrganizationMemberRole.RECRUITER, 'already-in');
    const ownerInvite = await as(org.ownerToken).post(invUrl(org), { email: org.owner.email, role: 'admin' });
    expect(ownerInvite.status).toBe(409);
    const memberInvite = await as(org.ownerToken).post(invUrl(org), { email: active.user.email.toUpperCase(), role: 'admin' });
    expect(memberInvite.status).toBe(409);
    expect(await OrganizationInvitation.countDocuments({ organizationId: org.organization._id })).toBe(0);
    expect(mail.messages).toHaveLength(0);
  });

  it('[TC-ORG-MEM-017] a removed member can be re-invited; accepting reactivates the same membership row with the newly invited role', async () => {
    const org = await orgWithStaff();
    const former = await org.staff(OrganizationMemberRole.MEMBER, 'boomerang');
    expect((await as(org.ownerToken).delete(orgUrl(org.organization, `/members/${former.member._id}`))).status).toBe(200);
    const invite = await as(org.ownerToken).post(invUrl(org), { email: former.user.email, role: 'admin' });
    expect(invite.status).toBe(201);
    const token = extractLinkToken(mail.latestTo(former.user.email), 'accept-invite');
    const accepted = await as(former.token).post(`/api/v1/organization-invitations/${token}/accept`);
    expect(accepted.status).toBe(200);
    expect(accepted.body.data.membership).toMatchObject({ id: former.member._id.toString(), role: 'admin', status: 'active' });
    const rows = await OrganizationMember.find({ organizationId: org.organization._id, userId: former.user._id }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ role: 'admin', status: 'active' });
    expect((await OrganizationInvitation.findById(invite.body.data.invitation.id).lean())!.status).toBe('accepted');
  });

  it('[TC-ORG-MEM-018] inviting a pending email again (sequentially) rotates the same invitation instead of creating a second one, and can change its role', async () => {
    const org = await orgWithStaff();
    const email = 'repeat-invitee@qa.example.com';
    const first = await as(org.ownerToken).post(invUrl(org), { email, role: 'member' });
    const second = await as(org.ownerToken).post(invUrl(org), { email: email.toUpperCase(), role: 'recruiter' });
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.body.data.invitation.id).toBe(first.body.data.invitation.id);
    const rows = await OrganizationInvitation.find({ organizationId: org.organization._id, email }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'pending', role: 'recruiter' });
  });

  it('[TC-ORG-MEM-019] a new email invited by an admin gets an account awaiting activation and a single pending invitation; invalid invitation input is 400', async () => {
    const org = await orgWithStaff();
    const admin = await org.staff(OrganizationMemberRole.ADMIN);
    const email = 'brand-new-person@qa.example.com';
    const res = await as(admin.token).post(invUrl(org), { email, role: 'recruiter', name: 'Brand New' });
    expect(res.status).toBe(201);
    expect(res.body.data.invitation).toMatchObject({ email, role: 'recruiter', status: 'pending', invitedByUserId: admin.user._id.toString() });
    expect(res.body.data.token).toBeUndefined();
    const account = await User.findOne({ email }).lean();
    expect(account).toMatchObject({ isVerified: false, pendingPasswordActivation: true });
    // No membership exists until the invitation is accepted.
    expect(await OrganizationMember.countDocuments({ organizationId: org.organization._id, userId: account!._id })).toBe(0);

    for (const [body, field] of [
      [{ role: 'member' }, 'email'],
      [{ email: 'not-an-email', role: 'member' }, 'email'],
      [{ email: 'x@qa.example.com', role: 'superadmin' }, 'role'],
      [{ email: 'x@qa.example.com' }, 'role'],
    ] as Array<[object, string]>) {
      const bad = await as(admin.token).post(invUrl(org), body);
      expect(bad.status).toBe(400);
      expect(errorFields(bad)).toContain(field);
    }
    expect(await OrganizationInvitation.countDocuments({ organizationId: org.organization._id })).toBe(1);
  });
});
