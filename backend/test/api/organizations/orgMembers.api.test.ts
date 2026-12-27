/**
 * QA Phase 2, group E — M06 members: listing, adding, role changes, owner
 * protections, removal and reactivation, and the effect of each on the person's
 * real access. Audit records are checked where the product writes them.
 *
 * QA-5C (approved): QA-BL-009 direct attach of an existing account by user ID is refused (409
 * EXISTING_ACCOUNT_CONSENT_REQUIRED; people join through the invitation flow) — TC-ORG-MEM-002/003/005/006 were
 * updated from "201 created" to the refusal. QA-BL-008/014 are covered in qa5cMembershipRoles.api.test.ts.
 */
import { createUser, createUserWithToken } from '../helpers/factories';
import { orgWithStaff, orgUrl, as, errorFields } from './fixtures';
import OrganizationMember from '../../../src/models/OrganizationMember.model';
import { OrganizationProvisioningAudit } from '../../../src/models/OrganizationProvisioningAudit.model';
import { OrganizationMemberRole, OrganizationMemberStatus } from '../../../src/constants/organizationMember';

const membersUrl = (org: { organization: Parameters<typeof orgUrl>[0] }, id = '') => orgUrl(org.organization, `/members${id ? `/${id}` : ''}`);

describe('Member list', () => {
  it('[TC-ORG-MEM-001] owner, admin, recruiter and trainer list members (owner row included, user details populated) with role/status filters and pagination; a plain member is 403', async () => {
    const org = await orgWithStaff();
    const admin = await org.staff(OrganizationMemberRole.ADMIN);
    const recruiter = await org.staff(OrganizationMemberRole.RECRUITER);
    const trainer = await org.staff(OrganizationMemberRole.TRAINER);
    const member = await org.staff(OrganizationMemberRole.MEMBER);
    await OrganizationMember.updateOne({ _id: trainer.member._id }, { $set: { status: OrganizationMemberStatus.INACTIVE } });

    const all = await as(org.ownerToken).get(membersUrl(org));
    expect(all.status).toBe(200);
    expect(all.body.data.pagination).toEqual({ page: 1, limit: 20, total: 5, pages: 1 });
    const owner = all.body.data.members.find((m: { role: string }) => m.role === 'owner');
    expect(owner.user).toMatchObject({ id: org.owner._id.toString(), email: org.owner.email });
    expect(JSON.stringify(all.body)).not.toContain('password');

    for (const token of [admin.token, recruiter.token]) {
      expect((await as(token).get(membersUrl(org))).status).toBe(200);
    }
    expect((await as(member.token).get(membersUrl(org))).status).toBe(403);

    const recruiters = await as(org.ownerToken).get(`${membersUrl(org)}?role=recruiter`);
    expect(recruiters.body.data.members.map((m: { id: string }) => m.id)).toEqual([recruiter.member._id.toString()]);
    const inactive = await as(org.ownerToken).get(`${membersUrl(org)}?status=inactive`);
    expect(inactive.body.data.members.map((m: { id: string }) => m.id)).toEqual([trainer.member._id.toString()]);
    const page = await as(org.ownerToken).get(`${membersUrl(org)}?page=3&limit=2`);
    expect(page.body.data.members).toHaveLength(1);
    expect(page.body.data.pagination).toEqual({ page: 3, limit: 2, total: 5, pages: 3 });

    for (const q of ['role=superuser', 'status=banned', 'limit=0', 'page=-1']) {
      expect((await as(org.ownerToken).get(`${membersUrl(org)}?${q}`)).status).toBe(400);
    }
  });
});

describe('Adding members', () => {
  it('[TC-ORG-MEM-002] the owner cannot attach an existing user directly (QA-BL-009): 409 EXISTING_ACCOUNT_CONSENT_REQUIRED, no membership, no access, email not disclosed', async () => {
    const org = await orgWithStaff();
    const { user, token } = await createUserWithToken({ label: 'new-recruiter' });
    const res = await as(org.ownerToken).post(membersUrl(org), { userId: user._id.toString(), role: 'recruiter' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('EXISTING_ACCOUNT_CONSENT_REQUIRED');
    expect(res.body.message).toMatch(/invit/i);
    expect(JSON.stringify(res.body)).not.toContain(user.email);
    expect(await OrganizationMember.countDocuments({ organizationId: org.organization._id, userId: user._id })).toBe(0);

    expect((await as(token).get(orgUrl(org.organization))).status).toBe(403);
    const list = await as(token).get('/api/v1/organizations');
    expect(list.body.data.organizations.map((o: { id: string }) => o.id)).not.toContain(org.organization._id.toString());
  });

  it('[TC-ORG-MEM-003] an admin cannot attach an existing user directly either (QA-BL-009)', async () => {
    const org = await orgWithStaff();
    const admin = await org.staff(OrganizationMemberRole.ADMIN);
    const target = await createUser({ label: 'added-by-admin' });
    const res = await as(admin.token).post(membersUrl(org), { userId: target._id.toString(), role: 'member' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('EXISTING_ACCOUNT_CONSENT_REQUIRED');
    expect(await OrganizationMember.countDocuments({ organizationId: org.organization._id, userId: target._id })).toBe(0);
  });

  it('[TC-ORG-MEM-004] invalid adds are refused with the right status and write nothing: owner role, bad id, unknown user, inactive user, the owner, an existing member', async () => {
    const org = await orgWithStaff();
    const existing = await org.staff(OrganizationMemberRole.MEMBER, 'existing');
    const inactiveUser = await createUser({ label: 'inactive-acct', isActive: false });
    const candidate = await createUser({ label: 'candidate-user' });
    const cases: Array<[object, number, string?]> = [
      [{ userId: candidate._id.toString(), role: 'owner' }, 400, 'role'],
      [{ userId: candidate._id.toString() }, 400, 'role'],
      [{ userId: 'nope', role: 'member' }, 400, 'userId'],
      [{ role: 'member' }, 400, 'userId'],
      [{ userId: '0123456789abcdef01234567', role: 'member' }, 404],
      [{ userId: inactiveUser._id.toString(), role: 'member' }, 404],
      [{ userId: org.owner._id.toString(), role: 'admin' }, 409],
      [{ userId: existing.user._id.toString(), role: 'admin' }, 409],
    ];
    for (const [body, status, field] of cases) {
      const res = await as(org.ownerToken).post(membersUrl(org), body);
      expect(res.status).toBe(status);
      if (field) expect(errorFields(res)).toContain(field);
    }
    expect(await OrganizationMember.countDocuments({ organizationId: org.organization._id })).toBe(2);
    expect((await OrganizationMember.findById(existing.member._id).lean())!.role).toBe('member');
  });

  it('[TC-ORG-MEM-005] adding the same user twice in parallel creates no membership: both refused with 409 (QA-BL-009)', async () => {
    const org = await orgWithStaff();
    const target = await createUser({ label: 'double-add' });
    const results = await Promise.all([
      as(org.ownerToken).post(membersUrl(org), { userId: target._id.toString(), role: 'member' }),
      as(org.ownerToken).post(membersUrl(org), { userId: target._id.toString(), role: 'member' }),
    ]);
    expect(results.map((r) => r.status)).toEqual([409, 409]);
    expect(await OrganizationMember.countDocuments({ organizationId: org.organization._id, userId: target._id })).toBe(0);
  });

  it('[TC-ORG-MEM-006] re-adding a removed member by user ID is refused (QA-BL-009): the row stays inactive and unchanged; the person returns by accepting an invitation', async () => {
    const org = await orgWithStaff();
    const former = await org.staff(OrganizationMemberRole.MEMBER, 'former');
    expect((await as(org.ownerToken).delete(membersUrl(org, former.member._id.toString()))).status).toBe(200);
    const res = await as(org.ownerToken).post(membersUrl(org), { userId: former.user._id.toString(), role: 'recruiter' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('EXISTING_ACCOUNT_CONSENT_REQUIRED');
    const rows = await OrganizationMember.find({ organizationId: org.organization._id, userId: former.user._id }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ role: 'member', status: 'inactive' });
    expect((await as(former.token).get(orgUrl(org.organization))).status).toBe(403);
  });
});

describe('Role and status changes', () => {
  it('[TC-ORG-MEM-007] promoting and demoting take effect on the very next request with the same token', async () => {
    const org = await orgWithStaff();
    const person = await org.staff(OrganizationMemberRole.MEMBER, 'climber');
    const url = membersUrl(org, person.member._id.toString());
    expect((await as(person.token).get(membersUrl(org))).status).toBe(403);

    const promote = await as(org.ownerToken).put(url, { role: 'recruiter' });
    expect(promote.status).toBe(200);
    expect(promote.body.data.member).toMatchObject({ role: 'recruiter', status: 'active' });
    expect((await as(person.token).get(membersUrl(org))).status).toBe(200);

    expect((await as(org.ownerToken).put(url, { role: 'admin' })).status).toBe(200);
    expect((await as(person.token).put(orgUrl(org.organization), { description: 'edited by new admin' })).status).toBe(200);

    expect((await as(org.ownerToken).put(url, { role: 'member' })).status).toBe(200);
    expect((await as(person.token).put(orgUrl(org.organization), { description: 'edited by demoted' })).status).toBe(403);
    expect((await as(person.token).get(membersUrl(org))).status).toBe(403);
    expect((await OrganizationMember.findById(person.member._id).lean())!.role).toBe('member');
  });

  it('[TC-ORG-MEM-008] the owner membership can never be changed or removed, by the owner or by an admin; owner role cannot be assigned; identity fields are rejected', async () => {
    const org = await orgWithStaff();
    const admin = await org.staff(OrganizationMemberRole.ADMIN);
    const list = await as(org.ownerToken).get(membersUrl(org));
    const ownerMemberId = list.body.data.members.find((m: { role: string }) => m.role === 'owner').id as string;
    const ownerUrl = membersUrl(org, ownerMemberId);

    for (const token of [org.ownerToken, admin.token]) {
      expect((await as(token).put(ownerUrl, { role: 'member' })).status).toBe(400);
      expect((await as(token).put(ownerUrl, { status: 'inactive' })).status).toBe(400);
      expect((await as(token).delete(ownerUrl)).status).toBe(400);
    }
    const adminUrl = membersUrl(org, admin.member._id.toString());
    const toOwner = await as(org.ownerToken).put(adminUrl, { role: 'owner' });
    expect(toOwner.status).toBe(400);
    expect(errorFields(toOwner)).toContain('role');
    for (const [body, field] of [
      [{ userId: org.owner._id.toString(), role: 'member' }, 'userId'],
      [{ organizationId: org.organization._id.toString(), role: 'member' }, 'organizationId'],
      [{ joinedAt: '2020-01-01' }, 'joinedAt'],
      [{}, ''],
    ] as Array<[object, string]>) {
      const res = await as(org.ownerToken).put(adminUrl, body);
      expect(res.status).toBe(400);
      if (field) expect(errorFields(res)).toContain(field);
    }

    const ownerRow = await OrganizationMember.findById(ownerMemberId).lean();
    expect(ownerRow).toMatchObject({ role: 'owner', status: 'active' });
    expect((await OrganizationMember.findById(admin.member._id).lean())!.role).toBe('admin');
    expect((await as(org.ownerToken).get(orgUrl(org.organization))).status).toBe(200);
  });

  it('[TC-ORG-MEM-009] recruiter, trainer and member cannot add, change or remove anyone (403) and nothing changes', async () => {
    const org = await orgWithStaff();
    const victim = await org.staff(OrganizationMemberRole.MEMBER, 'victim');
    const outsiderUser = await createUser({ label: 'would-be-added' });
    for (const role of [OrganizationMemberRole.RECRUITER, OrganizationMemberRole.TRAINER, OrganizationMemberRole.MEMBER]) {
      const s = await org.staff(role, `actor-${role}`);
      expect((await as(s.token).post(membersUrl(org), { userId: outsiderUser._id.toString(), role: 'member' })).status).toBe(403);
      expect((await as(s.token).put(membersUrl(org, victim.member._id.toString()), { role: 'admin' })).status).toBe(403);
      expect((await as(s.token).delete(membersUrl(org, victim.member._id.toString()))).status).toBe(403);
      // Nobody can promote themselves either.
      expect((await as(s.token).put(membersUrl(org, s.member._id.toString()), { role: 'admin' })).status).toBe(403);
      expect((await OrganizationMember.findById(s.member._id).lean())!.role).toBe(role);
    }
    expect(await OrganizationMember.findById(victim.member._id).lean()).toMatchObject({ role: 'member', status: 'active' });
    expect(await OrganizationMember.countDocuments({ userId: outsiderUser._id })).toBe(0);
  });

  it('[TC-ORG-MEM-010] unknown and malformed member ids answer 404 and 400', async () => {
    const org = await orgWithStaff();
    expect((await as(org.ownerToken).put(membersUrl(org, '0123456789abcdef01234567'), { role: 'member' })).status).toBe(404);
    expect((await as(org.ownerToken).delete(membersUrl(org, '0123456789abcdef01234567'))).status).toBe(404);
    expect((await as(org.ownerToken).put(membersUrl(org, 'abc'), { role: 'member' })).status).toBe(400);
    expect((await as(org.ownerToken).delete(membersUrl(org, 'abc'))).status).toBe(400);
  });
});

describe('Removal and reactivation', () => {
  it('[TC-ORG-MEM-011] removal is a soft, idempotent deactivation that ends all access at once, hides the org from the person\'s list and is audited once', async () => {
    const org = await orgWithStaff();
    const leaver = await org.staff(OrganizationMemberRole.ADMIN, 'leaver');
    const url = membersUrl(org, leaver.member._id.toString());
    expect((await as(leaver.token).get(orgUrl(org.organization, '/dashboard'))).status).toBe(200);

    const res = await as(org.ownerToken).delete(url);
    expect(res.status).toBe(200);
    const row = await OrganizationMember.findById(leaver.member._id).lean();
    expect(row).toMatchObject({ status: 'inactive', role: 'admin' });

    for (const path of ['', '/dashboard', '/settings', '/members', '/invitations', '/billing/orders']) {
      const denied = await as(leaver.token).get(orgUrl(org.organization, path));
      expect(denied.status).toBe(403);
    }
    expect((await as(leaver.token).put(orgUrl(org.organization), { name: 'Revenge' })).status).toBe(403);
    const list = await as(leaver.token).get('/api/v1/organizations');
    expect(list.body.data.organizations).toHaveLength(0);

    expect((await as(org.ownerToken).delete(url)).status).toBe(200);
    const audits = await OrganizationProvisioningAudit.find({ organizationId: org.organization._id, action: 'people_relationship_disabled' }).lean();
    expect(audits).toHaveLength(1);
    expect(audits[0].targetUserId!.toString()).toBe(leaver.user._id.toString());
    expect(audits[0].actorUserId!.toString()).toBe(org.owner._id.toString());
  });

  it('[TC-ORG-MEM-012] reactivating through PUT status=active restores access and writes a reactivation audit record', async () => {
    const org = await orgWithStaff();
    const person = await org.staff(OrganizationMemberRole.TRAINER, 'returner');
    const url = membersUrl(org, person.member._id.toString());
    expect((await as(org.ownerToken).put(url, { status: 'inactive' })).status).toBe(200);
    expect((await as(person.token).get(orgUrl(org.organization))).status).toBe(403);

    const back = await as(org.ownerToken).put(url, { status: 'active' });
    expect(back.status).toBe(200);
    expect(back.body.data.member).toMatchObject({ status: 'active', role: 'trainer' });
    expect((await as(person.token).get(orgUrl(org.organization))).status).toBe(200);
    const audits = await OrganizationProvisioningAudit.find({ organizationId: org.organization._id, action: 'people_relationship_reactivated' }).lean();
    expect(audits).toHaveLength(1);
    expect(audits[0].targetUserId!.toString()).toBe(person.user._id.toString());
  });

  it('[TC-ORG-MEM-013] an admin can leave (remove their own membership); the owner and the organization are unaffected', async () => {
    const org = await orgWithStaff();
    const admin = await org.staff(OrganizationMemberRole.ADMIN, 'self-leaver');
    const res = await as(admin.token).delete(membersUrl(org, admin.member._id.toString()));
    expect(res.status).toBe(200);
    expect((await OrganizationMember.findById(admin.member._id).lean())!.status).toBe('inactive');
    expect((await as(admin.token).get(orgUrl(org.organization))).status).toBe(403);
    const ownerList = await as(org.ownerToken).get(membersUrl(org));
    expect(ownerList.status).toBe(200);
    expect(ownerList.body.data.members.find((m: { role: string }) => m.role === 'owner').status).toBe('active');
  });
});
