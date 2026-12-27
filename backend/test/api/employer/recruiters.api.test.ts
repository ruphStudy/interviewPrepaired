/**
 * Employer recruiters (M10 people) over real HTTP + DB — QA Phase 2, group F.
 * GET /recruiters and POST /recruiters/invite (the invitation list ACL is covered in
 * backend/test/api/people/staffInvitations.api.test.ts). Emails are captured, never sent.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { api } from '../helpers/app';
import { createUser, addMember, authHeader } from '../helpers/factories';
import { captureEmails, extractLinkToken, EmailSink } from '../helpers/emailSink';
import OrganizationInvitation from '../../../src/models/OrganizationInvitation.model';
import OrganizationMember from '../../../src/models/OrganizationMember.model';
import OrganizationProvisioningAudit from '../../../src/models/OrganizationProvisioningAudit.model';
import EmployerJob from '../../../src/models/EmployerJob.model';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import { User } from '../../../src/models/user.model';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { OrganizationMemberRole, OrganizationMemberStatus } from '../../../src/constants/organizationMember';
import { companyWithStaff, setOrgStatus, as, CompanyContext, testEmail } from './fixtures';
import { OrganizationInvitationStatus } from '../../../src/constants/organizationInvitation';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

let ctx: CompanyContext;
let other: CompanyContext;
beforeAll(async () => {
  ctx = await companyWithStaff();
  other = await companyWithStaff();
});

describe('Recruiter invitations', () => {
  it('[TC-REC-001] owner invites a new recruiter: pending RECRUITER invitation stored, account awaiting activation created, one email sent, audit recorded, no token in the response', async () => {
    const email = testEmail('f-rec-new');
    const res = await api().post(`${ctx.base}/recruiters/invite`).set(as(ctx.staff.owner)).send({ email: email.toUpperCase(), name: 'QA Recruiter' });
    expect(res.status).toBe(201);
    expect(res.body.data.invitation).toMatchObject({ email, role: 'recruiter', status: 'pending' });
    expect(JSON.stringify(res.body)).not.toMatch(/"token"|tokenHash/);
    const inv = await OrganizationInvitation.findOne({ organizationId: ctx.organization._id, email }).lean();
    expect(inv).toMatchObject({ role: 'recruiter', status: 'pending' });
    expect(await User.countDocuments({ email })).toBe(1);
    expect(mail.to(email)).toHaveLength(1);
    expect(await OrganizationProvisioningAudit.countDocuments({ action: 'recruiter_invited', organizationId: ctx.organization._id, 'metadata.email': email })).toBe(1);
  });

  it('[TC-REC-002] re-inviting a pending email rotates the same invitation (no duplicate row) and the old link stops working', async () => {
    const email = testEmail('f-rec-again');
    await api().post(`${ctx.base}/recruiters/invite`).set(as(ctx.staff.owner)).send({ email }).expect(201);
    const firstToken = extractLinkToken(mail.latestTo(email), 'accept-invite');
    await api().post(`${ctx.base}/recruiters/invite`).set(as(ctx.staff.admin)).send({ email }).expect(201);
    const secondToken = extractLinkToken(mail.latestTo(email), 'accept-invite');
    expect(secondToken).not.toBe(firstToken);
    expect(await OrganizationInvitation.countDocuments({ organizationId: ctx.organization._id, email, status: OrganizationInvitationStatus.PENDING })).toBe(1);
    expect((await api().get(`/api/v1/organization-invitations/${firstToken}`)).status).toBe(404);
    expect((await api().get(`/api/v1/organization-invitations/${secondToken}`)).status).toBe(200);
  });

  // [TC-REC-003] concurrent invitations of one email: see QA-BL-092 in backend/test/defects/phase2-F.defect.test.ts

  it('[TC-REC-004] inviting the owner or an active member is a 409 and creates no invitation', async () => {
    const owner = await api().post(`${ctx.base}/recruiters/invite`).set(as(ctx.staff.admin)).send({ email: ctx.staff.owner.user.email });
    expect({ status: owner.status, message: owner.body.message }).toEqual({ status: 409, message: 'This user is already the organization owner' });
    const member = await api().post(`${ctx.base}/recruiters/invite`).set(as(ctx.staff.owner)).send({ email: ctx.staff.member.user.email });
    expect({ status: member.status, message: member.body.message }).toEqual({ status: 409, message: 'This user is already a member of the organization' });
    expect(await OrganizationInvitation.countDocuments({ organizationId: ctx.organization._id, email: { $in: [ctx.staff.owner.user.email, ctx.staff.member.user.email] } })).toBe(0);
    expect(mail.messages).toHaveLength(0);
  });

  it('[TC-REC-005] only owner/admin (members:manage) can invite; recruiter, trainer, member and outsiders get 403 and no email goes out', async () => {
    for (const who of ['recruiter', 'trainer', 'member'] as const) {
      const res = await api().post(`${ctx.base}/recruiters/invite`).set(as(ctx.staff[who])).send({ email: testEmail(`f-by-${who}`) });
      expect({ who, status: res.status }).toEqual({ who, status: 403 });
    }
    expect((await api().post(`${ctx.base}/recruiters/invite`).set(as(other.staff.owner)).send({ email: testEmail('f-by-other') })).status).toBe(403);
    expect(mail.messages).toHaveLength(0);
  });

  it('[TC-REC-006] validation: missing/invalid email and over-long name are 400', async () => {
    for (const body of [{}, { email: 'not-an-email' }, { email: testEmail('f-v'), name: 'x'.repeat(51) }]) {
      expect((await api().post(`${ctx.base}/recruiters/invite`).set(as(ctx.staff.owner)).send(body)).status).toBe(400);
    }
    expect(mail.messages).toHaveLength(0);
  });

  it('[TC-REC-007] suspended company cannot invite (409); institute organization cannot use recruiter routes (400)', async () => {
    const c = await companyWithStaff();
    await setOrgStatus(c, OrganizationStatus.SUSPENDED);
    const res = await api().post(`${c.base}/recruiters/invite`).set(as(c.staff.owner)).send({ email: testEmail('f-susp-rec') });
    expect({ status: res.status, message: res.body.message }).toEqual({ status: 409, message: 'Organization is suspended' });
    expect((await api().get(`${c.base}/recruiters`).set(as(c.staff.owner))).status).toBe(200);
    const inst = await companyWithStaff({ type: OrganizationType.INSTITUTE });
    const ir = await api().post(`${inst.base}/recruiters/invite`).set(as(inst.staff.owner)).send({ email: testEmail('f-inst-rec') });
    expect({ status: ir.status, message: ir.body.message }).toEqual({ status: 400, message: 'This organization is not a company' });
    expect((await api().get(`${inst.base}/recruiters`).set(as(inst.staff.owner))).status).toBe(400);
    expect(mail.messages).toHaveLength(0);
  });
});

describe('Recruiter list', () => {
  let lc: CompanyContext;
  beforeAll(async () => {
    lc = await companyWithStaff(); // has one active recruiter already ("f-recruiter")
    const zed = await createUser({ label: 'f-zed', name: 'Zed Hunter' });
    await addMember(lc.organization, zed, OrganizationMemberRole.RECRUITER);
    const gone = await createUser({ label: 'f-gone', name: 'Gone Recruiter' });
    await addMember(lc.organization, gone, OrganizationMemberRole.RECRUITER, OrganizationMemberStatus.INACTIVE);
  });
  const list = (q: string, who = lc.staff.owner) => api().get(`${lc.base}/recruiters${q}`).set(as(who));

  it('[TC-REC-008] lists only RECRUITER memberships of this organization with user name/email, filterable by status, paginated', async () => {
    const all = await list('');
    expect(all.status).toBe(200);
    expect(all.body.data.pagination.total).toBe(3);
    const roles = await OrganizationMember.find({ _id: { $in: all.body.data.recruiters.map((r: { membershipId: string }) => r.membershipId) } }).lean();
    expect(roles.every((m) => m.role === 'recruiter' && m.organizationId.toString() === lc.orgId)).toBe(true);
    expect(all.body.data.recruiters[0].user).toEqual(expect.objectContaining({ name: expect.any(String), email: expect.stringContaining('@qa.example.com') }));
    const inactive = await list('?status=inactive');
    expect(inactive.body.data.recruiters.map((r: { user: { name: string } }) => r.user.name)).toEqual(['Gone Recruiter']);
    const page = await list('?page=2&limit=2');
    expect(page.body.data.recruiters).toHaveLength(1);
    expect(page.body.data.pagination).toEqual({ page: 2, limit: 2, total: 3, pages: 2 });
  });

  it('[TC-REC-009] search matches recruiter name or email case-insensitively and never returns other roles or other organizations\' recruiters', async () => {
    const zed = await list('?search=zed hunter');
    expect(zed.body.data.recruiters.map((r: { user: { name: string } }) => r.user.name)).toEqual(['Zed Hunter']);
    expect((await list(`?search=${encodeURIComponent(lc.staff.member.user.email)}`)).body.data.recruiters).toEqual([]);
    expect((await list(`?search=${encodeURIComponent(ctx.staff.recruiter.user.email)}`)).body.data.recruiters).toEqual([]);
    expect((await list(`?search=${encodeURIComponent('.*')}`)).body.data.recruiters).toEqual([]);
  });

  it('[TC-REC-010] members:view roles (owner, admin, recruiter, trainer) can list; member and outsiders cannot; bad params are 400', async () => {
    for (const who of ['admin', 'recruiter', 'trainer'] as const) {
      expect({ who, status: (await list('', lc.staff[who])).status }).toEqual({ who, status: 200 });
    }
    expect((await list('', lc.staff.member)).status).toBe(403);
    expect((await api().get(`${lc.base}/recruiters`).set(as(other.staff.owner))).status).toBe(403);
    for (const q of ['?status=deleted', '?limit=101', '?page=0']) {
      expect({ q, status: (await list(q)).status }).toEqual({ q, status: 400 });
    }
  });
});

describe('Recruiter end-to-end', () => {
  it('[TC-REC-011] owner invites -> recruiter activates from the email -> appears in the list -> creates a job and a candidate -> owner sees both; recruiter still cannot manage people', async () => {
    const c = await companyWithStaff();
    const email = testEmail('f-rec-e2e');
    await api().post(`${c.base}/recruiters/invite`).set(as(c.staff.owner)).send({ email, name: 'E2E Recruiter' }).expect(201);
    const token = extractLinkToken(mail.latestTo(email), 'accept-invite');
    const activated = await api().post(`/api/v1/organization-invitations/${token}/activate`).send({ password: 'Qa-Recruiter-Passw0rd-9' });
    expect(activated.status).toBe(200);
    const recruiterAuth = authHeader(activated.body.data.token);

    const list = await api().get(`${c.base}/recruiters?search=${encodeURIComponent(email)}`).set(as(c.staff.owner));
    expect(list.body.data.recruiters).toHaveLength(1);
    expect(list.body.data.recruiters[0]).toMatchObject({ status: 'active', user: { email } });

    const job = await api().post(`${c.base}/jobs`).set(recruiterAuth).send({ title: 'Recruited Role' });
    expect(job.status).toBe(201);
    const cand = await api().post(`${c.base}/candidates`).set(recruiterAuth).send({ firstName: 'Found', lastName: 'ByRecruiter', email: testEmail('f-found') });
    expect(cand.status).toBe(201);
    const recruiterMembershipId = list.body.data.recruiters[0].membershipId;
    expect((await EmployerJob.findById(job.body.data.job.id).lean())?.createdByMembershipId.toString()).toBe(recruiterMembershipId);
    expect((await EmployerCandidate.findById(cand.body.data.candidate.id).lean())?.createdByMembershipId.toString()).toBe(recruiterMembershipId);

    expect((await api().get(`${c.base}/jobs/${job.body.data.job.id}`).set(as(c.staff.owner))).status).toBe(200);
    expect((await api().get(`${c.base}/candidates/${cand.body.data.candidate.id}`).set(as(c.staff.owner))).status).toBe(200);
    expect((await api().post(`${c.base}/recruiters/invite`).set(recruiterAuth).send({ email: testEmail('f-rec-peer') })).status).toBe(403);
    expect((await api().put(`${c.base}/company-profile`).set(recruiterAuth).send({ industry: 'x' })).status).toBe(403);
  });
});
