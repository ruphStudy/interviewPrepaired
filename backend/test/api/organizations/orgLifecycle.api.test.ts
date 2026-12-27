/**
 * QA Phase 2, group E — M06 Organizations: creation, discovery, detail, update,
 * settings, dashboard and archival over real HTTP, with the database state
 * checked after every write. The real global rate limiter stays active, so this
 * file keeps its request count under the per-file budget.
 */
import { api } from '../helpers/app';
import { createUser, createUserWithToken, createOrganization, addMember, tokenFor, authHeader } from '../helpers/factories';
import { orgWithStaff, orgUrl, as, errorFields } from './fixtures';
import Organization from '../../../src/models/Organization.model';
import OrganizationMember from '../../../src/models/OrganizationMember.model';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { OrganizationMemberRole, OrganizationMemberStatus } from '../../../src/constants/organizationMember';

const create = (token: string, body: object) => api().post('/api/v1/organizations').set(authHeader(token)).send(body);

describe('Organization creation', () => {
  it('[TC-ORG-MGMT-001] a verified user creates a company organization: 201, persisted with the caller as owner, and the owner can use it at once', async () => {
    const { user, token } = await createUserWithToken({ label: 'creator' });
    const res = await create(token, {
      name: '  Acme Hiring Labs  ',
      type: 'company',
      description: 'We hire people',
      contactEmail: 'Hiring@QA.example.com',
      companyProfile: { industry: 'Software', companySize: '11-50' },
    });
    expect(res.status).toBe(201);
    const org = res.body.data.organization;
    expect(org).toMatchObject({ name: 'Acme Hiring Labs', slug: 'acme-hiring-labs', type: 'company', status: 'active', contactEmail: 'hiring@qa.example.com' });
    expect(org.companyProfile).toMatchObject({ industry: 'Software', companySize: '11-50' });
    expect(org.instituteProfile).toBeUndefined();

    const stored = await Organization.findById(org.id).lean();
    expect(stored!.ownerUserId.toString()).toBe(user._id.toString());
    expect(stored!.status).toBe(OrganizationStatus.ACTIVE);

    // The owner reaches the new organization immediately, and the OWNER membership mirror is created on first access.
    const detail = await as(token).get(`/api/v1/organizations/${org.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.organization.id).toBe(org.id);
    const ownerRow = await OrganizationMember.findOne({ organizationId: org.id, userId: user._id }).lean();
    expect(ownerRow).toMatchObject({ role: OrganizationMemberRole.OWNER, status: OrganizationMemberStatus.ACTIVE });
  });

  it('[TC-ORG-MGMT-002] an institute is created with its institute profile; a profile of the other type is refused on create', async () => {
    const { token } = await createUserWithToken({ label: 'inst-creator' });
    const ok = await create(token, { name: 'North Campus Institute', type: 'institute', instituteProfile: { instituteKind: 'college', studentCount: 1200 } });
    expect(ok.status).toBe(201);
    expect(ok.body.data.organization).toMatchObject({ type: 'institute', instituteProfile: { instituteKind: 'college', studentCount: 1200 } });
    expect(ok.body.data.organization.companyProfile).toBeUndefined();

    const wrongForInstitute = await create(token, { name: 'Mixed One', type: 'institute', companyProfile: { industry: 'x' } });
    expect(wrongForInstitute.status).toBe(400);
    expect(errorFields(wrongForInstitute)).toContain('companyProfile');
    const wrongForCompany = await create(token, { name: 'Mixed Two', type: 'company', instituteProfile: { affiliation: 'x' } });
    expect(wrongForCompany.status).toBe(400);
    expect(errorFields(wrongForCompany)).toContain('instituteProfile');
    expect(await Organization.countDocuments({ name: { $in: ['Mixed One', 'Mixed Two'] } })).toBe(0);
  });

  it('[TC-ORG-MGMT-003] invalid create payloads answer 400 naming the field, and nothing is written', async () => {
    const { user, token } = await createUserWithToken({ label: 'bad-creator' });
    const cases: Array<[object, string]> = [
      [{ type: 'company' }, 'name'],
      [{ name: 'No Type' }, 'type'],
      [{ name: 'Bad Type', type: 'charity' }, 'type'],
      [{ name: 'x'.repeat(121), type: 'company' }, 'name'],
      [{ name: 'Bad Mail', type: 'company', contactEmail: 'not-an-email' }, 'contactEmail'],
      [{ name: 'Bad Settings', type: 'company', settings: 'utc' }, 'settings'],
      [{ name: 'Bad Site', type: 'company', website: `https://${'w'.repeat(300)}.example` }, 'website'],
      [{ name: 'Bad Year', type: 'company', companyProfile: { establishedYear: 1700 } }, 'companyProfile.establishedYear'],
    ];
    for (const [body, field] of cases) {
      const res = await create(token, body);
      expect(res.status).toBe(400);
      expect(errorFields(res)).toContain(field);
    }
    expect(await Organization.countDocuments({ ownerUserId: user._id })).toBe(0);
  });

  it('[TC-ORG-MGMT-004] an unverified account cannot create an organization (403 EMAIL_NOT_VERIFIED) and an anonymous caller gets 401', async () => {
    const { user, token } = await createUserWithToken({ label: 'unverified-creator', isVerified: false });
    const res = await create(token, { name: 'Too Early Ltd', type: 'company' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('EMAIL_NOT_VERIFIED');
    const anon = await api().post('/api/v1/organizations').send({ name: 'Anon Ltd', type: 'company' });
    expect(anon.status).toBe(401);
    expect(await Organization.countDocuments({ ownerUserId: user._id })).toBe(0);
    expect(await Organization.countDocuments({ name: 'Anon Ltd' })).toBe(0);
  });

  it('[TC-ORG-MGMT-005] slugs are derived from the name, de-duplicated with a numeric suffix, transliterate diacritics and fall back for non-Latin names', async () => {
    const { token } = await createUserWithToken({ label: 'slugger' });
    const first = await create(token, { name: 'Orbit Talent', type: 'company' });
    const second = await create(token, { name: 'orbit   TALENT!', type: 'company' });
    const accented = await create(token, { name: 'Café Ünïcode Académie', type: 'institute' });
    const nonLatin = await create(token, { name: '日本語の学校', type: 'institute' });
    expect([first.status, second.status, accented.status, nonLatin.status]).toEqual([201, 201, 201, 201]);
    expect(first.body.data.organization.slug).toBe('orbit-talent');
    expect(second.body.data.organization.slug).toBe('orbit-talent-2');
    expect(accented.body.data.organization.slug).toBe('cafe-unicode-academie');
    expect(nonLatin.body.data.organization.slug).toBe('organization');
  });

  it('[TC-ORG-MGMT-006] five organizations created in parallel with the same name all succeed with five distinct slugs', async () => {
    const { user, token } = await createUserWithToken({ label: 'racer' });
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => create(token, { name: 'Parallel Partners', type: 'company' })));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    const slugs = results.map((r) => r.body.data.organization.slug as string);
    expect(new Set(slugs).size).toBe(5);
    expect(slugs).toContain('parallel-partners');
    const stored = await Organization.find({ ownerUserId: user._id }).lean();
    expect(stored).toHaveLength(5);
    expect(new Set(stored.map((o) => o.slug)).size).toBe(5);
  });
});

describe('Organization discovery list', () => {
  it('[TC-ORG-MGMT-007] the list shows owned organizations and active memberships only, with type/status filters and pagination totals', async () => {
    const { user, token } = await createUserWithToken({ label: 'lister' });
    const ownedCompany = await createOrganization({ owner: user, type: OrganizationType.COMPANY });
    const ownedInstitute = await createOrganization({ owner: user, type: OrganizationType.INSTITUTE });
    const memberOf = await createOrganization();
    await addMember(memberOf.organization, user, OrganizationMemberRole.RECRUITER);
    const leftOrg = await createOrganization();
    await addMember(leftOrg.organization, user, OrganizationMemberRole.ADMIN, OrganizationMemberStatus.INACTIVE);
    const stranger = await createOrganization();
    const archived = await createOrganization({ owner: user, status: OrganizationStatus.ARCHIVED });

    const all = await as(token).get('/api/v1/organizations');
    expect(all.status).toBe(200);
    const ids = all.body.data.organizations.map((o: { id: string }) => o.id).sort();
    expect(ids).toEqual(
      [ownedCompany, ownedInstitute, memberOf, archived].map((o) => o.organization._id.toString()).sort()
    );
    expect(ids).not.toContain(leftOrg.organization._id.toString());
    expect(ids).not.toContain(stranger.organization._id.toString());
    expect(all.body.data.pagination).toEqual({ page: 1, limit: 20, total: 4, pages: 1 });

    const institutes = await as(token).get('/api/v1/organizations?type=institute');
    expect(institutes.body.data.organizations.map((o: { id: string }) => o.id)).toEqual([ownedInstitute.organization._id.toString()]);
    const archivedOnly = await as(token).get('/api/v1/organizations?status=archived');
    expect(archivedOnly.body.data.organizations.map((o: { id: string }) => o.id)).toEqual([archived.organization._id.toString()]);

    const page2 = await as(token).get('/api/v1/organizations?page=2&limit=3');
    expect(page2.body.data.organizations).toHaveLength(1);
    expect(page2.body.data.pagination).toEqual({ page: 2, limit: 3, total: 4, pages: 2 });
  });

  it('[TC-ORG-MGMT-008] out-of-range or unknown list parameters are rejected with 400', async () => {
    const { token } = await createUserWithToken({ label: 'bad-lister' });
    for (const [query, field] of [
      ['limit=101', 'limit'],
      ['page=0', 'page'],
      ['type=charity', 'type'],
      ['status=deleted', 'status'],
    ]) {
      const res = await as(token).get(`/api/v1/organizations?${query}`);
      expect(res.status).toBe(400);
      expect(errorFields(res)).toContain(field);
    }
  });
});

describe('Organization detail and update', () => {
  it('[TC-ORG-MGMT-009] every active member role can read the detail; an outsider is 403, a deactivated member 403, an unknown id 404 and a malformed id 400', async () => {
    const org = await orgWithStaff();
    const url = orgUrl(org.organization);
    for (const role of [OrganizationMemberRole.ADMIN, OrganizationMemberRole.RECRUITER, OrganizationMemberRole.TRAINER, OrganizationMemberRole.MEMBER]) {
      const s = await org.staff(role);
      const res = await as(s.token).get(url);
      expect(res.status).toBe(200);
      expect(res.body.data.organization).toMatchObject({ id: org.organization._id.toString(), type: 'company' });
    }
    const outsider = await createUserWithToken({ label: 'outsider' });
    expect((await as(outsider.token).get(url)).status).toBe(403);
    const gone = await org.staff(OrganizationMemberRole.ADMIN, 'gone');
    await OrganizationMember.updateOne({ _id: gone.member._id }, { $set: { status: OrganizationMemberStatus.INACTIVE } });
    expect((await as(gone.token).get(url)).status).toBe(403);
    expect((await as(org.ownerToken).get('/api/v1/organizations/0123456789abcdef01234567')).status).toBe(404);
    expect((await as(org.ownerToken).get('/api/v1/organizations/not-an-id')).status).toBe(400);
  });

  it('[TC-ORG-MGMT-010] owner and admin update the profile (trimmed, email lowercased, slug unchanged); recruiter, trainer and member get 403 and change nothing', async () => {
    const org = await orgWithStaff({ name: 'Original Name' });
    const url = orgUrl(org.organization);
    const updated = await as(org.ownerToken).put(url, { name: '  Renamed Co  ', description: 'New description', contactEmail: 'Contact@QA.example.com' });
    expect(updated.status).toBe(200);
    expect(updated.body.data.organization).toMatchObject({ name: 'Renamed Co', description: 'New description', contactEmail: 'contact@qa.example.com', slug: org.organization.slug });

    const admin = await org.staff(OrganizationMemberRole.ADMIN);
    expect((await as(admin.token).put(url, { contactPhone: '+91 99999 00000' })).status).toBe(200);
    for (const role of [OrganizationMemberRole.RECRUITER, OrganizationMemberRole.TRAINER, OrganizationMemberRole.MEMBER]) {
      const s = await org.staff(role);
      const res = await as(s.token).put(url, { name: `Hijacked by ${role}` });
      expect(res.status).toBe(403);
    }
    const stored = await Organization.findById(org.organization._id).lean();
    expect(stored).toMatchObject({ name: 'Renamed Co', contactPhone: '+91 99999 00000', slug: org.organization.slug, contactEmail: 'contact@qa.example.com' });
  });

  it('[TC-ORG-MGMT-011] slug, type, status and ownerUserId cannot be changed through PUT (400) and stay unchanged', async () => {
    const org = await orgWithStaff();
    const other = await createUser({ label: 'would-be-owner' });
    const url = orgUrl(org.organization);
    for (const [body, field] of [
      [{ slug: 'stolen-slug' }, 'slug'],
      [{ type: 'institute' }, 'type'],
      [{ status: 'suspended' }, 'status'],
      [{ ownerUserId: other._id.toString() }, 'ownerUserId'],
    ] as Array<[object, string]>) {
      const res = await as(org.ownerToken).put(url, body);
      expect(res.status).toBe(400);
      expect(errorFields(res)).toContain(field);
    }
    const stored = await Organization.findById(org.organization._id).lean();
    expect(stored).toMatchObject({ slug: org.organization.slug, type: 'company', status: 'active' });
    expect(stored!.ownerUserId.toString()).toBe(org.owner._id.toString());
  });

  it('[TC-ORG-MGMT-012] a profile of the wrong type is refused on update (400) for both organization types', async () => {
    const company = await orgWithStaff();
    const res = await as(company.ownerToken).put(orgUrl(company.organization), { instituteProfile: { affiliation: 'Univ' } });
    expect(res.status).toBe(400);
    const institute = await orgWithStaff({ type: OrganizationType.INSTITUTE });
    const res2 = await as(institute.ownerToken).put(orgUrl(institute.organization), { companyProfile: { industry: 'Retail' } });
    expect(res2.status).toBe(400);
    expect((await Organization.findById(company.organization._id).lean())!.instituteProfile).toBeUndefined();
    expect((await Organization.findById(institute.organization._id).lean())!.companyProfile).toBeUndefined();
  });
});

describe('Organization settings', () => {
  it('[TC-ORG-MGMT-013] settings read back with defaults; a partial PUT merges, persists, and is visible to every member', async () => {
    const org = await orgWithStaff();
    const member = await org.staff(OrganizationMemberRole.MEMBER);
    const url = orgUrl(org.organization, '/settings');
    const defaults = await as(member.token).get(url);
    expect(defaults.status).toBe(200);
    expect(defaults.body.data.settings).toEqual({ timezone: 'Asia/Kolkata', locale: 'en-IN', dateFormat: 'DD/MM/YYYY', timeFormat: '12h', defaultInterviewLanguage: 'en-IN' });

    const put = await as(org.ownerToken).put(url, { timezone: 'Europe/London', timeFormat: '24h' });
    expect(put.status).toBe(200);
    expect(put.body.data.settings).toEqual({ timezone: 'Europe/London', locale: 'en-IN', dateFormat: 'DD/MM/YYYY', timeFormat: '24h', defaultInterviewLanguage: 'en-IN' });
    const second = await as(org.ownerToken).put(url, { defaultInterviewLanguage: 'hi-IN' });
    expect(second.body.data.settings).toMatchObject({ timezone: 'Europe/London', timeFormat: '24h', defaultInterviewLanguage: 'hi-IN' });

    const stored = await Organization.findById(org.organization._id).lean();
    expect(stored!.settings).toMatchObject({ timezone: 'Europe/London', timeFormat: '24h', defaultInterviewLanguage: 'hi-IN', locale: 'en-IN' });
    expect((await as(member.token).get(url)).body.data.settings.defaultInterviewLanguage).toBe('hi-IN');
  });

  it('[TC-ORG-MGMT-014] invalid settings are rejected with 400 and nothing changes; recruiter and member cannot update settings', async () => {
    const org = await orgWithStaff();
    const url = orgUrl(org.organization, '/settings');
    for (const body of [
      { timezone: 'Mars/Olympus_Mons' },
      { dateFormat: 'YYYY/DD/MM' },
      { timeFormat: '36h' },
      { defaultInterviewLanguage: 'xx-XX' },
      { locale: '' },
      { theme: 'dark' },
      {},
    ]) {
      const res = await as(org.ownerToken).put(url, body);
      expect(res.status).toBe(400);
    }
    for (const role of [OrganizationMemberRole.RECRUITER, OrganizationMemberRole.MEMBER]) {
      const s = await org.staff(role);
      expect((await as(s.token).put(url, { timezone: 'UTC' })).status).toBe(403);
    }
    const stored = await Organization.findById(org.organization._id).lean();
    expect(stored!.settings?.timezone ?? 'Asia/Kolkata').toBe('Asia/Kolkata');
    expect(stored!.settings?.dateFormat ?? 'DD/MM/YYYY').toBe('DD/MM/YYYY');
  });
});

describe('Organization dashboard', () => {
  it('[TC-ORG-MGMT-015] the dashboard reports the caller\'s own role and permissions and accurate member/invitation counts; an outsider is 403', async () => {
    const org = await orgWithStaff();
    const recruiter = await org.staff(OrganizationMemberRole.RECRUITER);
    await org.staff(OrganizationMemberRole.TRAINER);
    const left = await org.staff(OrganizationMemberRole.MEMBER, 'left');
    await OrganizationMember.updateOne({ _id: left.member._id }, { $set: { status: OrganizationMemberStatus.INACTIVE } });
    const invited = await as(org.ownerToken).post(orgUrl(org.organization, '/invitations'), { email: 'dash-invitee@qa.example.com', role: 'member' });
    expect(invited.status).toBe(201);

    const res = await as(recruiter.token).get(orgUrl(org.organization, '/dashboard'));
    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.organization).toMatchObject({ id: org.organization._id.toString(), status: 'active' });
    expect(data.access).toMatchObject({ membershipId: recruiter.member._id.toString(), role: 'recruiter' });
    expect(data.access.permissions).not.toContain('members:manage');
    // byRole counts every membership row (active and inactive) so it always sums to `total`.
    // Invitation counts are administrative: a recruiter (no members:manage) gets null, not a number.
    expect(data.memberSummary).toEqual({
      total: 4,
      active: 3,
      inactive: 1,
      byRole: { owner: 1, admin: 0, trainer: 1, recruiter: 1, member: 1 },
      pendingInvitations: null,
    });
    expect(data.interviews).toEqual({ total: 0, inProgress: 0, completed: 0 });

    const ownerView = await as(org.ownerToken).get(orgUrl(org.organization, '/dashboard'));
    expect(ownerView.body.data.access.role).toBe('owner');
    expect(ownerView.body.data.memberSummary.pendingInvitations).toBe(1);
    // A plain member has no members:view, so no member summary at all.
    const plain = await org.staff(OrganizationMemberRole.MEMBER, 'plain');
    const plainView = await as(plain.token).get(orgUrl(org.organization, '/dashboard'));
    expect(plainView.status).toBe(200);
    expect(plainView.body.data.memberSummary).toBeNull();

    const outsider = await createUserWithToken({ label: 'dash-outsider' });
    expect((await as(outsider.token).get(orgUrl(org.organization, '/dashboard'))).status).toBe(403);
  });
});

describe('Organization archival (DELETE)', () => {
  it('[TC-ORG-MGMT-016] the owner archives the organization (soft, idempotent); it stays readable but every write answers 409', async () => {
    const org = await orgWithStaff();
    const member = await org.staff(OrganizationMemberRole.MEMBER);
    const url = orgUrl(org.organization);
    const first = await as(org.ownerToken).delete(url);
    expect(first.status).toBe(200);
    expect((await Organization.findById(org.organization._id).lean())!.status).toBe(OrganizationStatus.ARCHIVED);
    expect((await as(org.ownerToken).delete(url)).status).toBe(200);
    expect(await Organization.countDocuments({ _id: org.organization._id })).toBe(1);

    // History stays readable for members.
    expect((await as(member.token).get(url)).status).toBe(200);
    expect((await as(member.token).get(orgUrl(org.organization, '/settings'))).status).toBe(200);
    expect((await as(org.ownerToken).get(orgUrl(org.organization, '/members'))).status).toBe(200);
    // Writes are refused.
    expect((await as(org.ownerToken).put(url, { name: 'After Archive' })).status).toBe(409);
    expect((await as(org.ownerToken).put(orgUrl(org.organization, '/settings'), { timezone: 'UTC' })).status).toBe(409);
    const extra = await createUser({ label: 'late-joiner' });
    expect((await as(org.ownerToken).post(orgUrl(org.organization, '/members'), { userId: extra._id.toString(), role: 'member' })).status).toBe(409);
    const stored = await Organization.findById(org.organization._id).lean();
    expect(stored!.name).toBe(org.organization.name);
    expect(await OrganizationMember.countDocuments({ organizationId: org.organization._id, userId: extra._id })).toBe(0);
  });

  it('[TC-ORG-MGMT-017] DELETE with an unknown id is 404 and a malformed id is 400; nothing else is archived', async () => {
    const org = await orgWithStaff();
    const other = await createOrganization();
    expect((await as(org.ownerToken).delete('/api/v1/organizations/0123456789abcdef01234567')).status).toBe(404);
    expect((await as(org.ownerToken).delete('/api/v1/organizations/xyz')).status).toBe(400);
    // The owner of org A cannot archive org B by id.
    expect((await as(org.ownerToken).delete(orgUrl(other.organization))).status).toBe(404);
    expect((await Organization.findById(other.organization._id).lean())!.status).toBe(OrganizationStatus.ACTIVE);
    expect((await Organization.findById(org.organization._id).lean())!.status).toBe(OrganizationStatus.ACTIVE);
    // Token for the owner of B is unaffected.
    expect((await as(await tokenFor(other.owner)).get(orgUrl(other.organization))).status).toBe(200);
  });
});
