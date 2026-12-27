/**
 * QA-5C (workstream X1) over real HTTP — approved membership decisions:
 *  - QA-BL-008: only the organization owner grants the admin role or demotes, deactivates or removes an admin
 *    (403 OWNER_REQUIRED_FOR_ADMIN_CHANGE); admins keep managing non-admin rows and may step down or leave.
 *  - QA-BL-009: an existing account joins only by accepting an invitation; an institute links only accounts it created.
 *  - QA-BL-014: roles by organization type (company: owner/admin/recruiter/member; institute: owner/admin/trainer/
 *    member) on invite, acceptance and role change; existing mismatched rows are left alone and reported read-only.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { api } from '../helpers/app';
import { createUser, createUserWithToken, authHeader, testEmail, tokenFor } from '../helpers/factories';
import { captureEmails, extractLinkToken, EmailSink } from '../helpers/emailSink';
import { orgWithStaff, orgUrl, as } from './fixtures';
import { createInstituteWorld, createStudent, as as instAs } from '../institute/fixtures';
import OrganizationMember from '../../../src/models/OrganizationMember.model';
import OrganizationInvitation from '../../../src/models/OrganizationInvitation.model';
import InstituteStudent from '../../../src/models/InstituteStudent.model';
import { OrganizationProvisioningAudit } from '../../../src/models/OrganizationProvisioningAudit.model';
import { User } from '../../../src/models/user.model';
import { OrganizationMemberRole, OrganizationMemberStatus } from '../../../src/constants/organizationMember';
import { OrganizationType } from '../../../src/constants/organization';
import { OrganizationInvitationStatus } from '../../../src/constants/organizationInvitation';
import { buildOrganizationRoleTypeMismatchReport } from '../../../src/migrations/organizationRoleTypeMismatchReport';
import crypto from 'crypto';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

type Org = Awaited<ReturnType<typeof orgWithStaff>>;
const membersUrl = (org: Org, id = '') => orgUrl(org.organization, `/members${id ? `/${id}` : ''}`);
const invitationsUrl = (org: Org) => orgUrl(org.organization, '/invitations');
const OWNER_REQUIRED = 'OWNER_REQUIRED_FOR_ADMIN_CHANGE';
const ROLE_NOT_ALLOWED = 'ROLE_NOT_ALLOWED_FOR_ORGANIZATION_TYPE';
const CONSENT_REQUIRED = 'EXISTING_ACCOUNT_CONSENT_REQUIRED';
const rowOf = async (id: unknown) => OrganizationMember.findById(id).lean();

describe('QA-BL-008: only the owner changes admin rows', () => {
  it('[TC-QA5C-MEM-001] an admin cannot promote a member to admin (403 OWNER_REQUIRED_FOR_ADMIN_CHANGE, row unchanged); the owner can, and the change is audited', async () => {
    const org = await orgWithStaff();
    const admin = await org.staff(OrganizationMemberRole.ADMIN);
    const person = await org.staff(OrganizationMemberRole.MEMBER, 'promotee');
    const refused = await as(admin.token).put(membersUrl(org, person.member._id.toString()), { role: 'admin' });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe(OWNER_REQUIRED);
    expect(refused.body.message).toMatch(/only the organization owner/i);
    expect((await rowOf(person.member._id))!.role).toBe('member');

    const ok = await as(org.ownerToken).put(membersUrl(org, person.member._id.toString()), { role: 'admin' });
    expect(ok.status).toBe(200);
    expect((await rowOf(person.member._id))!.role).toBe('admin');
    const audit = await OrganizationProvisioningAudit.findOne({ organizationId: org.organization._id, action: 'member_role_changed' }).lean();
    expect(audit).toMatchObject({ metadata: { membershipId: person.member._id.toString(), previousRole: 'member', role: 'admin' } });
    expect(audit!.actorUserId!.toString()).toBe(org.owner._id.toString());
    expect(audit!.targetUserId!.toString()).toBe(person.user._id.toString());
  });

  it('[TC-QA5C-MEM-002] an admin cannot demote, deactivate or remove another admin (403 each, row unchanged); the owner can do all three', async () => {
    const org = await orgWithStaff();
    const actor = await org.staff(OrganizationMemberRole.ADMIN, 'actor-admin');
    const victim = await org.staff(OrganizationMemberRole.ADMIN, 'victim-admin');
    const url = membersUrl(org, victim.member._id.toString());
    for (const res of [
      await as(actor.token).put(url, { role: 'member' }),
      await as(actor.token).put(url, { status: 'inactive' }),
      await as(actor.token).delete(url),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.code).toBe(OWNER_REQUIRED);
    }
    expect(await rowOf(victim.member._id)).toMatchObject({ role: 'admin', status: 'active' });
    expect((await as(victim.token).get(orgUrl(org.organization, '/dashboard'))).status).toBe(200);

    expect((await as(org.ownerToken).put(url, { role: 'member' })).status).toBe(200);
    expect((await as(org.ownerToken).put(url, { role: 'admin' })).status).toBe(200);
    expect((await as(org.ownerToken).put(url, { status: 'inactive' })).status).toBe(200);
    expect((await as(org.ownerToken).put(url, { status: 'active' })).status).toBe(200);
    expect((await as(org.ownerToken).delete(url)).status).toBe(200);
    expect(await rowOf(victim.member._id)).toMatchObject({ role: 'admin', status: 'inactive' });
  });

  it('[TC-QA5C-MEM-003] an admin still manages non-admin rows: role change, deactivate, reactivate and remove a recruiter/member', async () => {
    const org = await orgWithStaff();
    const admin = await org.staff(OrganizationMemberRole.ADMIN);
    const recruiter = await org.staff(OrganizationMemberRole.RECRUITER);
    const url = membersUrl(org, recruiter.member._id.toString());
    expect((await as(admin.token).put(url, { role: 'member' })).status).toBe(200);
    expect((await as(admin.token).put(url, { role: 'recruiter' })).status).toBe(200);
    expect((await as(admin.token).put(url, { status: 'inactive' })).status).toBe(200);
    expect((await as(admin.token).put(url, { status: 'active' })).status).toBe(200);
    expect((await as(admin.token).delete(url)).status).toBe(200);
    expect(await rowOf(recruiter.member._id)).toMatchObject({ role: 'recruiter', status: 'inactive' });
  });

  it('[TC-QA5C-MEM-004] an admin may change their own row: step down to member, or leave; a stepped-down admin cannot promote themselves back', async () => {
    const org = await orgWithStaff();
    const stepper = await org.staff(OrganizationMemberRole.ADMIN, 'stepper');
    const stepUrl = membersUrl(org, stepper.member._id.toString());
    expect((await as(stepper.token).put(stepUrl, { role: 'member' })).status).toBe(200);
    expect((await rowOf(stepper.member._id))!.role).toBe('member');
    expect((await as(stepper.token).put(stepUrl, { role: 'admin' })).status).toBe(403);

    const leaver = await org.staff(OrganizationMemberRole.ADMIN, 'leaver');
    expect((await as(leaver.token).put(membersUrl(org, leaver.member._id.toString()), { status: 'inactive' })).status).toBe(200);
    expect((await as(leaver.token).get(orgUrl(org.organization))).status).toBe(403);
    const audits = await OrganizationProvisioningAudit.find({ organizationId: org.organization._id, action: 'people_relationship_disabled' }).lean();
    expect(audits.map((a) => a.targetUserId!.toString())).toEqual([leaver.user._id.toString()]);
  });

  it('[TC-QA5C-MEM-005] an admin cannot reactivate an inactive admin row or re-grant admin; the owner can', async () => {
    const org = await orgWithStaff();
    const admin = await org.staff(OrganizationMemberRole.ADMIN);
    const former = await org.staff(OrganizationMemberRole.ADMIN, 'former-admin');
    await OrganizationMember.updateOne({ _id: former.member._id }, { $set: { status: OrganizationMemberStatus.INACTIVE } });
    const url = membersUrl(org, former.member._id.toString());
    const res = await as(admin.token).put(url, { status: 'active' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe(OWNER_REQUIRED);
    expect((await rowOf(former.member._id))!.status).toBe('inactive');
    expect((await as(org.ownerToken).put(url, { status: 'active' })).status).toBe(200);
  });

  it('[TC-QA5C-MEM-006] an admin cannot invite someone as admin (403, no invitation, no email); the owner can; an admin can still invite a member', async () => {
    const org = await orgWithStaff();
    const admin = await org.staff(OrganizationMemberRole.ADMIN);
    const email = testEmail('would-be-admin');
    const refused = await as(admin.token).post(invitationsUrl(org), { email, role: 'admin' });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe(OWNER_REQUIRED);
    expect(await OrganizationInvitation.countDocuments({ organizationId: org.organization._id })).toBe(0);
    expect(mail.to(email)).toHaveLength(0);
    expect(await User.countDocuments({ email })).toBe(0);

    expect((await as(admin.token).post(invitationsUrl(org), { email, role: 'member' })).status).toBe(201);
    expect((await as(org.ownerToken).post(invitationsUrl(org), { email, role: 'admin' })).status).toBe(201);
    expect((await OrganizationInvitation.findOne({ organizationId: org.organization._id, email }).lean())!.role).toBe('admin');
  });

  it('[TC-QA5C-MEM-007] the owner membership stays protected from an admin (400 before the admin rule), and the admin rule is not applied to a direct add by an owner', async () => {
    const org = await orgWithStaff();
    const admin = await org.staff(OrganizationMemberRole.ADMIN);
    expect((await as(admin.token).put(membersUrl(org, org.ownerMember._id.toString()), { role: 'member' })).status).toBe(400);
    const target = await createUser({ label: 'admin-add' });
    const byAdmin = await as(admin.token).post(membersUrl(org), { userId: target._id.toString(), role: 'admin' });
    expect(byAdmin.status).toBe(403);
    expect(byAdmin.body.code).toBe(OWNER_REQUIRED);
    const byOwner = await as(org.ownerToken).post(membersUrl(org), { userId: target._id.toString(), role: 'admin' });
    expect(byOwner.status).toBe(409);
    expect(byOwner.body.code).toBe(CONSENT_REQUIRED);
  });
});

describe('QA-BL-014: roles by organization type', () => {
  it('[TC-QA5C-MEM-010] a role change to a role the type does not hold is refused with 400 ROLE_NOT_ALLOWED_FOR_ORGANIZATION_TYPE (company: trainer; institute: recruiter); valid changes work', async () => {
    const company = await orgWithStaff();
    const person = await company.staff(OrganizationMemberRole.MEMBER);
    const res = await as(company.ownerToken).put(membersUrl(company, person.member._id.toString()), { role: 'trainer' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ROLE_NOT_ALLOWED);
    expect(res.body.message).toContain('admin, recruiter, member');
    expect((await rowOf(person.member._id))!.role).toBe('member');
    expect((await as(company.ownerToken).put(membersUrl(company, person.member._id.toString()), { role: 'recruiter' })).status).toBe(200);

    const institute = await orgWithStaff({ type: OrganizationType.INSTITUTE });
    const instPerson = await institute.staff(OrganizationMemberRole.MEMBER);
    const refused = await as(institute.ownerToken).put(membersUrl(institute, instPerson.member._id.toString()), { role: 'recruiter' });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe(ROLE_NOT_ALLOWED);
    expect((await as(institute.ownerToken).put(membersUrl(institute, instPerson.member._id.toString()), { role: 'trainer' })).status).toBe(200);
  });

  it('[TC-QA5C-MEM-011] an invitation for a role the type does not hold is refused (400) and creates no invitation, account or email', async () => {
    for (const [type, role] of [
      [OrganizationType.COMPANY, 'trainer'],
      [OrganizationType.INSTITUTE, 'recruiter'],
    ] as const) {
      const org = await orgWithStaff({ type });
      const email = testEmail(`wrong-role-${type}`);
      const res = await as(org.ownerToken).post(invitationsUrl(org), { email, role });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ROLE_NOT_ALLOWED);
      expect(await OrganizationInvitation.countDocuments({ organizationId: org.organization._id })).toBe(0);
      expect(await User.countDocuments({ email })).toBe(0);
      expect(mail.to(email)).toHaveLength(0);
    }
  });

  it('[TC-QA5C-MEM-012] an older pending invitation for a mismatched role is refused at accept and at activate (409): no membership, password not set, invitation stays pending', async () => {
    const org = await orgWithStaff();
    const existing = await createUserWithToken({ label: 'legacy-invitee' });
    const newcomerEmail = testEmail('legacy-newcomer');
    await User.create({ name: 'Newcomer', email: newcomerEmail, password: crypto.randomBytes(16).toString('hex'), isVerified: false, pendingPasswordActivation: true });
    const tokens: Record<string, string> = {};
    for (const email of [existing.user.email, newcomerEmail]) {
      const raw = crypto.randomBytes(32).toString('hex');
      tokens[email] = raw;
      await OrganizationInvitation.create({
        organizationId: org.organization._id,
        email,
        role: OrganizationMemberRole.TRAINER,
        status: OrganizationInvitationStatus.PENDING,
        invitedByUserId: org.owner._id,
        tokenHash: crypto.createHash('sha256').update(raw).digest('hex'),
        expiresAt: new Date(Date.now() + 86400000),
      });
    }
    const accepted = await api().post(`/api/v1/organization-invitations/${tokens[existing.user.email]}/accept`).set(authHeader(existing.token));
    expect(accepted.status).toBe(409);
    expect(accepted.body.code).toBe(ROLE_NOT_ALLOWED);
    const activated = await api().post(`/api/v1/organization-invitations/${tokens[newcomerEmail]}/activate`).send({ password: 'Qa-Legacy-Passw0rd-1' });
    expect(activated.status).toBe(409);
    expect(activated.body.code).toBe(ROLE_NOT_ALLOWED);
    expect(await User.findOne({ email: newcomerEmail }).lean()).toMatchObject({ pendingPasswordActivation: true, isVerified: false });
    expect(await OrganizationMember.countDocuments({ organizationId: org.organization._id })).toBe(1);
    expect(await OrganizationInvitation.countDocuments({ organizationId: org.organization._id, status: OrganizationInvitationStatus.PENDING })).toBe(2);
  });

  it('[TC-QA5C-MEM-013] an existing mismatched row is never changed silently: it keeps working, can be deactivated, reactivated and removed, moved to a valid role, but not to another invalid one', async () => {
    const institute = await orgWithStaff({ type: OrganizationType.INSTITUTE });
    const legacy = await institute.staff(OrganizationMemberRole.RECRUITER, 'legacy-recruiter');
    const url = membersUrl(institute, legacy.member._id.toString());
    const list = await as(institute.ownerToken).get(membersUrl(institute));
    expect(list.body.data.members.find((m: { id: string }) => m.id === legacy.member._id.toString()).role).toBe('recruiter');
    expect((await as(legacy.token).get(orgUrl(institute.organization))).status).toBe(200);
    expect((await as(institute.ownerToken).put(url, { status: 'inactive' })).status).toBe(200);
    expect((await as(institute.ownerToken).put(url, { status: 'active' })).status).toBe(200);
    expect((await rowOf(legacy.member._id))!.role).toBe('recruiter');
    expect((await as(institute.ownerToken).put(url, { role: 'recruiter' })).status).toBe(200);
    expect((await as(institute.ownerToken).put(url, { role: 'trainer' })).status).toBe(200);
    expect((await as(institute.ownerToken).put(url, { role: 'recruiter' })).status).toBe(400);
    expect((await rowOf(legacy.member._id))!.role).toBe('trainer');
    expect((await as(institute.ownerToken).delete(url)).status).toBe(200);
  });

  it('[TC-QA5C-MEM-014] the read-only report lists mismatched memberships and pending invitations (ids and roles only) and writes nothing', async () => {
    const company = await orgWithStaff({ name: 'Report Company' });
    const trainerInCompany = await company.staff(OrganizationMemberRole.TRAINER, 'rpt-trainer');
    await company.staff(OrganizationMemberRole.RECRUITER, 'rpt-ok');
    const institute = await orgWithStaff({ type: OrganizationType.INSTITUTE });
    const recruiterInInstitute = await institute.staff(OrganizationMemberRole.RECRUITER, 'rpt-rec');
    await OrganizationMember.updateOne({ _id: recruiterInInstitute.member._id }, { $set: { status: OrganizationMemberStatus.INACTIVE } });
    const invitation = await OrganizationInvitation.create({
      organizationId: company.organization._id,
      email: testEmail('rpt-invite'),
      role: OrganizationMemberRole.TRAINER,
      status: OrganizationInvitationStatus.PENDING,
      invitedByUserId: company.owner._id,
      tokenHash: crypto.randomBytes(32).toString('hex'),
      expiresAt: new Date(Date.now() + 86400000),
    });
    const counts = async () => [await OrganizationMember.countDocuments(), await OrganizationInvitation.countDocuments(), await OrganizationProvisioningAudit.countDocuments()];
    const before = await counts();
    const rowsBefore = await OrganizationMember.find({}).lean();

    const report = await buildOrganizationRoleTypeMismatchReport();
    const membershipIds = report.items.mismatchedMemberships.map((m) => m.membershipId);
    expect(membershipIds).toEqual(expect.arrayContaining([trainerInCompany.member._id.toString(), recruiterInInstitute.member._id.toString()]));
    expect(report.items.mismatchedMemberships.find((m) => m.membershipId === recruiterInInstitute.member._id.toString())).toMatchObject({
      organizationType: 'institute',
      role: 'recruiter',
      status: 'inactive',
    });
    expect(report.items.mismatchedPendingInvitations.map((i) => i.invitationId)).toContain(invitation._id.toString());
    expect(report.attentionRequired).toBe(true);
    expect(report.allowedRolesByOrganizationType.company).toEqual(['owner', 'admin', 'recruiter', 'member']);
    expect(JSON.stringify(report)).not.toMatch(/@|Report Company/);

    expect(await counts()).toEqual(before);
    expect(await OrganizationMember.find({}).lean()).toEqual(rowsBefore);
  });
});

describe('QA-BL-009: existing accounts join only with consent', () => {
  it('[TC-QA5C-MEM-020] the invitation path for an existing account still works: pending invitation, email sent, membership active only after the person accepts', async () => {
    const org = await orgWithStaff();
    const person = await createUserWithToken({ label: 'consenting' });
    const res = await as(org.ownerToken).post(invitationsUrl(org), { email: person.user.email, role: 'recruiter' });
    expect(res.status).toBe(201);
    expect(await OrganizationMember.countDocuments({ organizationId: org.organization._id, userId: person.user._id })).toBe(0);
    expect((await as(person.token).get(orgUrl(org.organization))).status).toBe(403);
    const token = extractLinkToken(mail.latestTo(person.user.email), 'accept-invite');
    const accepted = await api().post(`/api/v1/organization-invitations/${token}/accept`).set(authHeader(person.token));
    expect(accepted.status).toBe(200);
    expect(await OrganizationMember.findOne({ organizationId: org.organization._id, userId: person.user._id }).lean()).toMatchObject({ role: 'recruiter', status: 'active' });
    expect((await as(person.token).get(orgUrl(org.organization))).status).toBe(200);
  });

  it('[TC-QA5C-MEM-021] an institute cannot link a person\'s own existing account to a student, by email or by user ID (409 EXISTING_ACCOUNT_CONSENT_REQUIRED); the student stays unlinked', async () => {
    const world = await createInstituteWorld();
    const owner = instAs(world.owner.token);
    const person = await createUser({ label: 'own-account' });
    const created = await owner.post(`${world.base}/students`, { firstName: 'Own', email: person.email });
    expect(created.status).toBe(201);
    expect(created.body.data.accountLinkStatus).toBe('consent_required');
    expect(created.body.data.student.accountLinked).toBe(false);
    const studentId = created.body.data.student.id as string;

    for (const body of [{}, { userId: person._id.toString() }]) {
      const res = await owner.post(`${world.base}/students/${studentId}/link-user`, body);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe(CONSENT_REQUIRED);
    }
    expect((await InstituteStudent.findById(studentId).lean())!.userId).toBeUndefined();
    expect(mail.to(person.email)).toHaveLength(0);
    const unchanged = await User.findById(person._id).lean();
    expect(unchanged).toMatchObject({ isVerified: person.isVerified, pendingPasswordActivation: false });
  });

  it('[TC-QA5C-MEM-022] an account the institute created for a student is linked directly, and can be unlinked and re-linked after the person activates it', async () => {
    const world = await createInstituteWorld();
    const owner = instAs(world.owner.token);
    const email = testEmail('inst-made');
    const student = await createStudent(world, { firstName: 'Made', email });
    expect(student.accountLinked).toBe(true);
    const user = await User.findOne({ email }).lean();
    expect(await OrganizationProvisioningAudit.countDocuments({ organizationId: world.organization._id, targetUserId: user!._id, action: 'student_account_provisioned' })).toBe(1);

    await User.updateOne({ _id: user!._id }, { $set: { pendingPasswordActivation: false, isVerified: true } });
    expect((await owner.del(`${world.base}/students/${student.id}/link-user`)).status).toBe(200);
    const relinked = await owner.post(`${world.base}/students/${student.id}/link-user`);
    expect(relinked.status).toBe(200);
    expect(relinked.body.data.student.userId).toBe(user!._id.toString());

    // Another institute did not create this account: it may not link it.
    const other = await createInstituteWorld();
    const there = await createStudent(other, { firstName: 'Elsewhere', email });
    expect(there.accountLinked).toBe(false);
  });

  it('[TC-QA5C-MEM-023] an institute-created student account can be used: the token of the linked account reaches the student portal', async () => {
    const world = await createInstituteWorld();
    const email = testEmail('inst-portal');
    await createStudent(world, { firstName: 'Portal', email });
    const user = await User.findOne({ email });
    const token = await tokenFor(user!);
    const res = await api().get('/api/v1/student-portal/dashboard').set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data.dashboards).toHaveLength(1);
  });
});
