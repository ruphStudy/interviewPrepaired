/**
 * QA Phase 2, group A: Super Admin B2B organization provisioning and lifecycle over real HTTP.
 * Create (new or existing owner, idempotent), list/search/filter/paginate, detail, owner invitation resend/revoke,
 * suspend/reactivate and the effect on members' access, archived-organization rules, and owner transfer.
 * Emails are captured, never sent.
 */
import { api } from '../helpers/app';
import { createUser, createOrganization, addMember, tokenFor, authHeader, testEmail } from '../helpers/factories';
import { captureEmails, EmailSink, extractLinkToken } from '../helpers/emailSink';
import Organization from '../../../src/models/Organization.model';
import OrganizationMember from '../../../src/models/OrganizationMember.model';
import OrganizationInvitation from '../../../src/models/OrganizationInvitation.model';
import { OrganizationProvisioningAudit } from '../../../src/models/OrganizationProvisioningAudit.model';
import { OrganizationSubscription } from '../../../src/models/OrganizationSubscription.model';
import { User } from '../../../src/models/user.model';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { ADMIN_BASE, createSuperAdmin, oid } from './fixtures';
import { OrganizationInvitationStatus } from '../../../src/constants/organizationInvitation';

const ORGS = `${ADMIN_BASE}/organizations`;
let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

let keyN = 0;
const key = (label: string) => `qa-provision-${label}-${++keyN}`;

describe('Provisioning an organization with its owner', () => {
  it('[TC-ADM-ORG-001] a company with a brand-new owner email creates the owner awaiting activation, the OWNER membership, a pending owner invitation, an email and audit rows', async () => {
    const { user: admin, token } = await createSuperAdmin();
    const ownerEmail = testEmail('new-owner');
    const res = await api()
      .post(ORGS)
      .set(authHeader(token))
      .send({ name: 'QA Provisioned Co', type: 'company', ownerEmail: ownerEmail.toUpperCase(), ownerName: 'New Owner', idempotencyKey: key('new') });
    expect(res.status).toBe(201);
    expect(res.body.data.organization).toMatchObject({ name: 'QA Provisioned Co', type: 'company', status: 'active' });
    expect(res.body.data.owner).toMatchObject({ email: ownerEmail, isNewOwner: true });
    expect(res.body.data.invitation).toMatchObject({ status: 'pending', role: 'owner' });
    expect(JSON.stringify(res.body)).not.toMatch(/tokenHash|"token"/);

    const orgId = res.body.data.organization.id;
    const owner = await User.findOne({ email: ownerEmail });
    expect(owner).toMatchObject({ name: 'New Owner', isVerified: false, pendingPasswordActivation: true, role: 'user' });
    expect(res.body.data.owner.id).toBe(owner!._id.toString());
    expect((await Organization.findById(orgId))!.ownerUserId.toString()).toBe(owner!._id.toString());
    const members = await OrganizationMember.find({ organizationId: orgId });
    expect(members.map((m) => [m.userId.toString(), m.role, m.status])).toEqual([[owner!._id.toString(), 'owner', 'active']]);
    expect(await OrganizationInvitation.countDocuments({ organizationId: orgId, role: OrganizationMemberRole.OWNER, status: OrganizationInvitationStatus.PENDING, email: ownerEmail })).toBe(1);

    const email = mail.latestTo(ownerEmail);
    expect(extractLinkToken(email, 'accept-invite').length).toBeGreaterThan(20);

    const audits = await OrganizationProvisioningAudit.find({ organizationId: orgId }).sort({ createdAt: 1 });
    expect(audits.map((a) => [a.action, a.status])).toEqual(
      expect.arrayContaining([
        ['organization_created', 'success'],
        ['owner_invitation_created', 'success'],
      ])
    );
    expect(audits.every((a) => a.actorUserId!.toString() === admin._id.toString())).toBe(true);
  });

  it('[TC-ADM-ORG-002] an institute for an existing account reuses that user (no duplicate account, password untouched)', async () => {
    const { token } = await createSuperAdmin();
    const existing = await createUser({ label: 'existing-owner' });
    const before = await User.findById(existing._id).select('+password');
    const res = await api()
      .post(ORGS)
      .set(authHeader(token))
      .send({ name: 'QA Provisioned Institute', type: 'institute', ownerEmail: existing.email, idempotencyKey: key('existing') });
    expect(res.status).toBe(201);
    expect(res.body.data.owner).toEqual({ id: existing._id.toString(), email: existing.email, isNewOwner: false });
    expect(await User.countDocuments({ email: existing.email })).toBe(1);
    const after = await User.findById(existing._id).select('+password');
    expect(after!.password).toBe(before!.password);
    expect(after!.isVerified).toBe(true);

    // The existing user can use the organization at once (ownership is synchronous, not gated on the invitation).
    const read = await api().get(`/api/v1/organizations/${res.body.data.organization.id}`).set(authHeader(await tokenFor(existing)));
    expect(read.status).toBe(200);
  });

  it('[TC-ADM-ORG-003] retrying with the same idempotency key returns the original organization and creates nothing new', async () => {
    const { token } = await createSuperAdmin();
    const body = { name: 'QA Idempotent Co', type: 'company', ownerEmail: testEmail('idem-owner'), idempotencyKey: key('retry') };
    const first = await api().post(ORGS).set(authHeader(token)).send(body);
    const second = await api().post(ORGS).set(authHeader(token)).send(body);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.data.organization.id).toBe(first.body.data.organization.id);
    expect(second.body.data.owner).toMatchObject({ id: first.body.data.owner.id, email: body.ownerEmail, isNewOwner: true });
    expect(await Organization.countDocuments({ name: 'QA Idempotent Co' })).toBe(1);
    expect(await User.countDocuments({ email: body.ownerEmail })).toBe(1);
    expect(await OrganizationInvitation.countDocuments({ organizationId: first.body.data.organization.id })).toBe(1);
    expect(mail.to(body.ownerEmail)).toHaveLength(1);
  });

  it('[TC-ADM-ORG-004] two simultaneous requests with the same key create exactly one organization, owner and invitation', async () => {
    const { token } = await createSuperAdmin();
    const body = { name: 'QA Race Co', type: 'company', ownerEmail: testEmail('race-owner'), idempotencyKey: key('race') };
    const results = await Promise.all([api().post(ORGS).set(authHeader(token)).send(body), api().post(ORGS).set(authHeader(token)).send(body)]);
    expect(results.some((r) => r.status === 201)).toBe(true);
    expect(results.some((r) => r.status >= 500)).toBe(false);
    expect(await Organization.countDocuments({ name: 'QA Race Co' })).toBe(1);
    expect(await User.countDocuments({ email: body.ownerEmail })).toBe(1);
    expect(await OrganizationProvisioningAudit.countDocuments({ idempotencyKey: body.idempotencyKey })).toBe(1);
  });

  it('[TC-ADM-ORG-005] a key whose original request is still in flight is answered 409 and nothing is created', async () => {
    const { user: admin, token } = await createSuperAdmin();
    const k = key('inflight');
    await OrganizationProvisioningAudit.create({ action: 'organization_created', status: 'pending', actorUserId: admin._id, idempotencyKey: k });
    const body = { name: 'QA In Flight Co', type: 'company', ownerEmail: testEmail('inflight-owner'), idempotencyKey: k };
    const res = await api().post(ORGS).set(authHeader(token)).send(body);
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('A request with this idempotency key is already being processed');
    expect(await Organization.countDocuments({ name: 'QA In Flight Co' })).toBe(0);
    expect(await User.countDocuments({ email: body.ownerEmail })).toBe(0);
  });

  it.each([
    ['missing name', { type: 'company', ownerEmail: 'x@qa.example.com' }, 'name is required'],
    ['121-character name', { name: 'n'.repeat(121), type: 'company', ownerEmail: 'x@qa.example.com' }, 'name'],
    ['unknown type', { name: 'QA Bad', type: 'school', ownerEmail: 'x@qa.example.com' }, 'Invalid organization type'],
    ['invalid owner email', { name: 'QA Bad', type: 'company', ownerEmail: 'nobody' }, 'ownerEmail must be valid'],
    ['invalid contact email', { name: 'QA Bad', type: 'company', ownerEmail: 'x@qa.example.com', contactEmail: 'nope' }, 'contactEmail must be valid'],
  ])('[TC-ADM-ORG-006] invalid provisioning request (%s) is a 400 and creates nothing', async (_label, partial, message) => {
    const { token } = await createSuperAdmin();
    const before = await Organization.countDocuments();
    const res = await api().post(ORGS).set(authHeader(token)).send({ ...partial, idempotencyKey: key('invalid') });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain(message);
    expect(await Organization.countDocuments()).toBe(before);
  });

  it('[TC-ADM-ORG-007] the idempotency key is mandatory', async () => {
    const { token } = await createSuperAdmin();
    const res = await api().post(ORGS).set(authHeader(token)).send({ name: 'QA No Key', type: 'company', ownerEmail: testEmail('nokey') });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('idempotencyKey is required');
    expect(await Organization.countDocuments({ name: 'QA No Key' })).toBe(0);
  });

  it('[TC-ADM-ORG-008] a catalogue plan code requested at provisioning activates the organization subscription from day one', async () => {
    const { token } = await createSuperAdmin();
    const res = await api()
      .post(ORGS)
      .set(authHeader(token))
      .send({ name: 'QA Planned Co', type: 'company', ownerEmail: testEmail('planned'), planCode: 'COMPANY_STARTER', idempotencyKey: key('plan') });
    expect(res.status).toBe(201);
    const sub = await OrganizationSubscription.findOne({ organizationId: res.body.data.organization.id });
    expect(sub).toMatchObject({ planCode: 'COMPANY_STARTER', status: 'active', source: 'contract' });
    const detail = await api().get(`${ORGS}/${res.body.data.organization.id}`).set(authHeader(token));
    expect(detail.body.data.subscription).toMatchObject({ planCode: 'COMPANY_STARTER', status: 'active' });
  });
});

describe('Super Admin organization list and detail', () => {
  it('[TC-ADM-ORG-009] the list spans every organization and filters by type, status and literal name search, with pagination', async () => {
    const { token } = await createSuperAdmin();
    await createOrganization({ type: OrganizationType.COMPANY, name: 'QA Listing (Alpha) Co' });
    await createOrganization({ type: OrganizationType.INSTITUTE, name: 'QA Listing Beta Institute' });
    await createOrganization({ type: OrganizationType.COMPANY, status: OrganizationStatus.SUSPENDED, name: 'QA Listing Gamma Co' });
    const total = await Organization.countDocuments();

    const all = await api().get(`${ORGS}?limit=100`).set(authHeader(token));
    expect(all.status).toBe(200);
    expect(all.body.data.pagination).toEqual({ page: 1, limit: 100, total, pages: 1 });
    const alpha = all.body.data.organizations.find((o: { name: string }) => o.name === 'QA Listing (Alpha) Co');
    expect(alpha.owner).toEqual(expect.objectContaining({ email: expect.stringContaining('@qa.example.com') }));

    const institutes = await api().get(`${ORGS}?type=institute&limit=100`).set(authHeader(token));
    expect(institutes.body.data.organizations.every((o: { type: string }) => o.type === 'institute')).toBe(true);
    expect(institutes.body.data.pagination.total).toBe(await Organization.countDocuments({ type: OrganizationType.INSTITUTE }));

    const suspended = await api().get(`${ORGS}?status=suspended`).set(authHeader(token));
    expect(suspended.body.data.organizations.map((o: { name: string }) => o.name)).toContain('QA Listing Gamma Co');
    expect(suspended.body.data.organizations.every((o: { status: string }) => o.status === 'suspended')).toBe(true);

    // Regex metacharacters are matched literally.
    const literal = await api().get(`${ORGS}?search=${encodeURIComponent('(Alpha)')}`).set(authHeader(token));
    expect(literal.status).toBe(200);
    expect(literal.body.data.organizations.map((o: { name: string }) => o.name)).toEqual(['QA Listing (Alpha) Co']);

    const page = await api().get(`${ORGS}?page=2&limit=1`).set(authHeader(token));
    expect(page.body.data.organizations).toHaveLength(1);
    expect(page.body.data.pagination).toMatchObject({ page: 2, limit: 1, total, pages: total });

    expect((await api().get(`${ORGS}?type=school`).set(authHeader(token))).status).toBe(400);
    expect((await api().get(`${ORGS}?status=deleted`).set(authHeader(token))).status).toBe(400);
  });

  it('[TC-ADM-ORG-010] the detail carries owner, latest owner invitation (without token) and subscription; unknown is 404, malformed 400', async () => {
    const { token } = await createSuperAdmin();
    const created = await api().post(ORGS).set(authHeader(token)).send({ name: 'QA Detail Co', type: 'company', ownerEmail: testEmail('detail-owner'), idempotencyKey: key('detail') });
    const id = created.body.data.organization.id;
    const res = await api().get(`${ORGS}/${id}`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id, name: 'QA Detail Co', status: 'active', subscription: null });
    expect(res.body.data.owner.email).toBe(created.body.data.owner.email);
    expect(res.body.data.ownerInvitation).toMatchObject({ status: 'pending', role: 'owner' });
    expect(JSON.stringify(res.body)).not.toMatch(/tokenHash|"token"/);
    expect((await api().get(`${ORGS}/${oid()}`).set(authHeader(token))).status).toBe(404);
    expect((await api().get(`${ORGS}/zzz`).set(authHeader(token))).status).toBe(400);
  });
});

describe('Owner invitation resend and revoke', () => {
  it('[TC-ADM-ORG-011] resend rotates the pending invitation token (old link dies), emails again and audits; once accepted it is a 409', async () => {
    const { token } = await createSuperAdmin();
    const ownerEmail = testEmail('resend-owner');
    const created = await api().post(ORGS).set(authHeader(token)).send({ name: 'QA Resend Co', type: 'company', ownerEmail, idempotencyKey: key('resend') });
    const id = created.body.data.organization.id;
    const firstToken = extractLinkToken(mail.latestTo(ownerEmail), 'accept-invite');
    const before = await OrganizationInvitation.findOne({ organizationId: id });

    const res = await api().post(`${ORGS}/${id}/owner-invitation/resend`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data.invitation).toMatchObject({ id: before!._id.toString(), status: 'pending' });
    const after = await OrganizationInvitation.findOne({ organizationId: id });
    expect(after!.tokenHash).not.toBe(before!.tokenHash);
    expect(await OrganizationInvitation.countDocuments({ organizationId: id })).toBe(1);
    const secondToken = extractLinkToken(mail.latestTo(ownerEmail), 'accept-invite');
    expect(secondToken).not.toBe(firstToken);
    const stale = await api().get(`/api/v1/organization-invitations/${firstToken}`);
    expect(stale.status).toBe(404);
    expect(stale.body.message).toBe('Invitation not found');
    expect((await api().get(`/api/v1/organization-invitations/${secondToken}`)).status).toBe(200);
    expect(await OrganizationProvisioningAudit.countDocuments({ organizationId: id, action: 'owner_invitation_resent' })).toBe(1);

    await OrganizationInvitation.updateOne({ _id: after!._id }, { $set: { status: 'accepted', acceptedAt: new Date() } });
    const accepted = await api().post(`${ORGS}/${id}/owner-invitation/resend`).set(authHeader(token));
    expect(accepted.status).toBe(409);
    expect(accepted.body.message).toBe('The organization owner has already accepted their invitation');
  });

  it('[TC-ADM-ORG-012] revoke marks the pending owner invitation revoked, is idempotent, and is 404 when no owner invitation exists', async () => {
    const { token } = await createSuperAdmin();
    const created = await api().post(ORGS).set(authHeader(token)).send({ name: 'QA Revoke Co', type: 'company', ownerEmail: testEmail('revoke-owner'), idempotencyKey: key('revoke') });
    const id = created.body.data.organization.id;
    const res = await api().post(`${ORGS}/${id}/owner-invitation/revoke`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data.invitation.status).toBe('revoked');
    expect((await OrganizationInvitation.findOne({ organizationId: id }))!.status).toBe('revoked');
    const again = await api().post(`${ORGS}/${id}/owner-invitation/revoke`).set(authHeader(token));
    expect(again.status).toBe(200);
    expect(again.body.data.invitation.status).toBe('revoked');

    const { organization: bare } = await createOrganization();
    const none = await api().post(`${ORGS}/${bare._id}/owner-invitation/revoke`).set(authHeader(token));
    expect(none.status).toBe(404);
    expect((await api().post(`${ORGS}/${oid()}/owner-invitation/resend`).set(authHeader(token))).status).toBe(404);
  });
});

describe('Suspend, reactivate and archived organizations', () => {
  it('[TC-ADM-ORG-013] suspending blocks members\' writes with 409 but keeps reads; reactivating restores writes; both are idempotent and audited once', async () => {
    const { token } = await createSuperAdmin();
    const { organization, owner } = await createOrganization();
    const recruiter = await createUser({ label: 'suspend-recruiter' });
    await addMember(organization, recruiter, OrganizationMemberRole.RECRUITER);
    const ownerToken = await tokenFor(owner);
    const orgPath = `/api/v1/organizations/${organization._id}`;

    const s1 = await api().post(`${ORGS}/${organization._id}/suspend`).set(authHeader(token));
    expect(s1.status).toBe(200);
    expect(s1.body.data.organization.status).toBe('suspended');
    expect((await Organization.findById(organization._id))!.status).toBe('suspended');
    expect((await api().post(`${ORGS}/${organization._id}/suspend`).set(authHeader(token))).status).toBe(200);
    expect(await OrganizationProvisioningAudit.countDocuments({ organizationId: organization._id, action: 'organization_suspended' })).toBe(1);

    expect((await api().get(orgPath).set(authHeader(ownerToken))).status).toBe(200);
    expect((await api().get(orgPath).set(authHeader(await tokenFor(recruiter)))).status).toBe(200);
    const write = await api().put(orgPath).set(authHeader(ownerToken)).send({ description: 'Blocked while suspended' });
    expect(write.status).toBe(409);
    expect(write.body.message).toBe('Organization is suspended');
    expect((await Organization.findById(organization._id))!.description).toBeUndefined();

    const r1 = await api().post(`${ORGS}/${organization._id}/reactivate`).set(authHeader(token));
    expect(r1.status).toBe(200);
    expect(r1.body.data.organization.status).toBe('active');
    expect((await api().post(`${ORGS}/${organization._id}/reactivate`).set(authHeader(token))).status).toBe(200);
    expect(await OrganizationProvisioningAudit.countDocuments({ organizationId: organization._id, action: 'organization_reactivated' })).toBe(1);

    const writeAgain = await api().put(orgPath).set(authHeader(ownerToken)).send({ description: 'Allowed again' });
    expect(writeAgain.status).toBe(200);
    expect((await Organization.findById(organization._id))!.description).toBe('Allowed again');
  });

  it('[TC-ADM-ORG-014] an archived organization cannot be suspended, reactivated or given a new owner (409, unchanged)', async () => {
    const { token } = await createSuperAdmin();
    const { organization, owner } = await createOrganization({ status: OrganizationStatus.ARCHIVED });
    const s = await api().post(`${ORGS}/${organization._id}/suspend`).set(authHeader(token));
    expect(s.status).toBe(409);
    expect(s.body.message).toBe('Cannot suspend an archived organization');
    expect((await api().post(`${ORGS}/${organization._id}/reactivate`).set(authHeader(token))).status).toBe(409);
    const c = await api().post(`${ORGS}/${organization._id}/change-owner`).set(authHeader(token)).send({ email: testEmail('archived-new-owner') });
    expect(c.status).toBe(409);
    const stored = await Organization.findById(organization._id);
    expect(stored!.status).toBe('archived');
    expect(stored!.ownerUserId.toString()).toBe(owner._id.toString());
    expect((await api().post(`${ORGS}/${oid()}/suspend`).set(authHeader(token))).status).toBe(404);
  });
});

describe('Owner transfer', () => {
  it('[TC-ADM-ORG-015] transferring to a new email creates that owner, downgrades the previous owner to admin (keeping access), invites and audits', async () => {
    const { user: admin, token } = await createSuperAdmin();
    const { organization, owner: previous } = await createOrganization();
    const newEmail = testEmail('transfer-owner');
    const res = await api().post(`${ORGS}/${organization._id}/change-owner`).set(authHeader(token)).send({ email: newEmail, name: 'Next Owner' });
    expect(res.status).toBe(200);
    expect(res.body.data.owner).toMatchObject({ email: newEmail, isNewOwner: true });
    const newOwner = await User.findOne({ email: newEmail });
    expect(newOwner).toMatchObject({ name: 'Next Owner', pendingPasswordActivation: true });
    expect((await Organization.findById(organization._id))!.ownerUserId.toString()).toBe(newOwner!._id.toString());

    const members = await OrganizationMember.find({ organizationId: organization._id });
    const roleOf = (userId: string) => members.find((m) => m.userId.toString() === userId)?.role;
    expect(roleOf(newOwner!._id.toString())).toBe('owner');
    expect(roleOf(previous._id.toString())).toBe('admin');
    expect(members.filter((m) => m.role === 'owner')).toHaveLength(1);

    expect(mail.to(newEmail)).toHaveLength(1);
    const audit = await OrganizationProvisioningAudit.findOne({ organizationId: organization._id, action: 'owner_changed' });
    expect(audit!.actorUserId!.toString()).toBe(admin._id.toString());
    expect(audit!.previousOwnerUserId!.toString()).toBe(previous._id.toString());
    expect(audit!.targetUserId!.toString()).toBe(newOwner!._id.toString());

    // The previous owner keeps full operational access as an admin.
    const prevToken = await tokenFor(previous);
    expect((await api().put(`/api/v1/organizations/${organization._id}`).set(authHeader(prevToken)).send({ description: 'Still an admin' })).status).toBe(200);
  });

  it('[TC-ADM-ORG-016] transferring to the current owner is a no-op; to an existing user it reuses the account; invalid input is a 400', async () => {
    const { token } = await createSuperAdmin();
    const { organization, owner } = await createOrganization();
    const same = await api().post(`${ORGS}/${organization._id}/change-owner`).set(authHeader(token)).send({ email: owner.email });
    expect(same.status).toBe(200);
    expect(await OrganizationProvisioningAudit.countDocuments({ organizationId: organization._id, action: 'owner_changed' })).toBe(0);
    expect(mail.messages).toHaveLength(0);

    const existing = await createUser({ label: 'transfer-existing' });
    const res = await api().post(`${ORGS}/${organization._id}/change-owner`).set(authHeader(token)).send({ email: existing.email });
    expect(res.status).toBe(200);
    expect(res.body.data.owner).toEqual({ id: existing._id.toString(), email: existing.email, isNewOwner: false });
    expect(await User.countDocuments({ email: existing.email })).toBe(1);
    expect((await api().get(`/api/v1/organizations/${organization._id}`).set(authHeader(await tokenFor(existing)))).status).toBe(200);

    expect((await api().post(`${ORGS}/${organization._id}/change-owner`).set(authHeader(token)).send({ email: 'bad' })).status).toBe(400);
    expect((await api().post(`${ORGS}/${organization._id}/change-owner`).set(authHeader(token)).send({})).status).toBe(400);
    expect((await api().post(`${ORGS}/${oid()}/change-owner`).set(authHeader(token)).send({ email: testEmail('ghost-org') })).status).toBe(404);
  });
});
