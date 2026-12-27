/**
 * Company profile (M09/M10 company management) over real HTTP + DB — QA Phase 2, group F.
 * Routes: GET/PUT /api/v1/organizations/:organizationId/company-profile
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { api } from '../helpers/app';
import Organization from '../../../src/models/Organization.model';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { companyWithStaff, setOrgStatus, as, CompanyContext } from './fixtures';

const FULL_PROFILE = {
  industry: 'Software',
  companySize: '51-200',
  establishedYear: 2010,
  officialName: 'QA Example Private Limited',
  companyCode: 'qa-co-1',
  description: 'We build interview tooling.',
  website: 'https://www.qa.example.com',
  careersUrl: 'https://www.qa.example.com/careers',
  headquarters: 'Pune',
  linkedinUrl: 'https://www.linkedin.com/company/qa-example',
  hiringEmail: 'Hiring@QA.example.com',
  hiringPhone: '+91 20 5555 0100',
};

describe('Company profile', () => {
  let ctx: CompanyContext;
  beforeEach(async () => {
    ctx = await companyWithStaff();
  });

  it('[TC-COMP-001] owner saves a full profile; values are normalised, persisted on the organization and read back identically', async () => {
    const put = await api().put(`${ctx.base}/company-profile`).set(as(ctx.staff.owner)).send(FULL_PROFILE);
    expect(put.status).toBe(200);
    expect(put.body.data.organization).toEqual({ id: ctx.orgId, name: ctx.organization.name, slug: ctx.organization.slug, status: 'active' });
    expect(put.body.data.profile).toMatchObject({ ...FULL_PROFILE, companyCode: 'QA-CO-1', hiringEmail: 'hiring@qa.example.com' });

    const stored = await Organization.findById(ctx.orgId).lean();
    expect(stored?.companyProfile).toMatchObject({ companyCode: 'QA-CO-1', hiringEmail: 'hiring@qa.example.com', establishedYear: 2010 });

    const get = await api().get(`${ctx.base}/company-profile`).set(as(ctx.staff.owner));
    expect(get.status).toBe(200);
    expect(get.body.data.profile).toEqual(put.body.data.profile);
  });

  it('[TC-COMP-002] PUT is a merge: omitted fields keep their value and an empty string clears a field', async () => {
    await api().put(`${ctx.base}/company-profile`).set(as(ctx.staff.owner)).send(FULL_PROFILE).expect(200);
    const res = await api().put(`${ctx.base}/company-profile`).set(as(ctx.staff.admin)).send({ headquarters: 'Mumbai', description: '' });
    expect(res.status).toBe(200);
    expect(res.body.data.profile.headquarters).toBe('Mumbai');
    expect(res.body.data.profile.description).toBeUndefined();
    expect(res.body.data.profile.industry).toBe('Software');
    expect(res.body.data.profile.companyCode).toBe('QA-CO-1');
    const stored = await Organization.findById(ctx.orgId).lean();
    expect(stored?.companyProfile?.description).toBeUndefined();
    expect(stored?.name).toBe(ctx.organization.name);
    expect(stored?.type).toBe(OrganizationType.COMPANY);
  });

  it('[TC-COMP-003] every staff role can read the profile; only owner and admin (organization:update) can change it', async () => {
    for (const who of ['owner', 'admin', 'recruiter', 'trainer', 'member'] as const) {
      const res = await api().get(`${ctx.base}/company-profile`).set(as(ctx.staff[who]));
      expect({ who, status: res.status }).toEqual({ who, status: 200 });
    }
    for (const who of ['recruiter', 'trainer', 'member'] as const) {
      const res = await api().put(`${ctx.base}/company-profile`).set(as(ctx.staff[who])).send({ industry: `Hacked by ${who}` });
      expect({ who, status: res.status, message: res.body.message }).toEqual({ who, status: 403, message: 'You do not have permission to perform this action' });
    }
    const stored = await Organization.findById(ctx.orgId).lean();
    expect(stored?.companyProfile?.industry).toBeUndefined();
  });

  it('[TC-COMP-004] outsiders, users of another company and anonymous callers cannot read or write the profile', async () => {
    const other = await companyWithStaff();
    for (const token of [ctx.outsider.token, other.staff.owner.token]) {
      expect((await api().get(`${ctx.base}/company-profile`).set({ Authorization: `Bearer ${token}` })).status).toBe(403);
      expect((await api().put(`${ctx.base}/company-profile`).set({ Authorization: `Bearer ${token}` }).send({ industry: 'x' })).status).toBe(403);
    }
    expect((await api().get(`${ctx.base}/company-profile`)).status).toBe(401);
    expect((await Organization.findById(ctx.orgId).lean())?.companyProfile?.industry).toBeUndefined();
  });

  it.each([
    ['TC-COMP-005', 'unknown field', { ceoName: 'x' }, 'Unknown company profile field(s): ceoName'],
    ['TC-COMP-006', 'empty body', {}, 'At least one company profile field is required'],
    ['TC-COMP-007', 'invalid companySize', { companySize: 'huge' }, 'Invalid companySize'],
    ['TC-COMP-008', 'establishedYear too early', { establishedYear: 1700 }, 'establishedYear must be between 1800'],
    ['TC-COMP-009', 'establishedYear in the future', { establishedYear: new Date().getFullYear() + 1 }, 'establishedYear must be between 1800'],
    ['TC-COMP-010', 'website not a URL', { website: 'not a url' }, 'website must be a valid URL'],
    ['TC-COMP-011', 'hiringEmail invalid', { hiringEmail: 'nobody' }, 'hiringEmail must be a valid email'],
    ['TC-COMP-012', 'description too long', { description: 'x'.repeat(1501) }, 'description must be at most 1500 characters'],
  ])('[%s] rejects %s with 400 and changes nothing', async (_id, _label, body, message) => {
    const res = await api().put(`${ctx.base}/company-profile`).set(as(ctx.staff.owner)).send(body);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body.errors)).toContain(message);
    expect((await Organization.findById(ctx.orgId).lean())?.companyProfile ?? {}).toEqual({});
  });

  it('[TC-COMP-013] a suspended or archived company keeps its profile readable but refuses edits with 409', async () => {
    await api().put(`${ctx.base}/company-profile`).set(as(ctx.staff.owner)).send({ industry: 'Software' }).expect(200);
    for (const [status, message] of [
      [OrganizationStatus.SUSPENDED, 'Organization is suspended'],
      [OrganizationStatus.ARCHIVED, 'Organization is archived'],
    ] as const) {
      await setOrgStatus(ctx, status);
      const get = await api().get(`${ctx.base}/company-profile`).set(as(ctx.staff.owner));
      expect(get.status).toBe(200);
      expect(get.body.data.organization.status).toBe(status);
      const put = await api().put(`${ctx.base}/company-profile`).set(as(ctx.staff.owner)).send({ industry: 'Changed' });
      expect({ status: put.status, message: put.body.message }).toEqual({ status: 409, message });
    }
    expect((await Organization.findById(ctx.orgId).lean())?.companyProfile?.industry).toBe('Software');
  });

  it('[TC-COMP-014] an institute organization has no company profile (400 on read and write)', async () => {
    const inst = await companyWithStaff({ type: OrganizationType.INSTITUTE });
    const get = await api().get(`${inst.base}/company-profile`).set(as(inst.staff.owner));
    expect(get.status).toBe(400);
    const put = await api().put(`${inst.base}/company-profile`).set(as(inst.staff.owner)).send({ industry: 'Education' });
    expect(put.status).toBe(400);
    expect((await Organization.findById(inst.orgId).lean())?.companyProfile).toBeUndefined();
  });

  it('[TC-COMP-015] a malformed organization id is a 400 and an unknown one a 404', async () => {
    expect((await api().get('/api/v1/organizations/not-an-id/company-profile').set(as(ctx.staff.owner))).status).toBe(400);
    expect((await api().get('/api/v1/organizations/0123456789abcdef01234567/company-profile').set(as(ctx.staff.owner))).status).toBe(404);
  });
});
