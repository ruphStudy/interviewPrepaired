/**
 * Employer candidates (M10) over real HTTP + DB — QA Phase 2, group F.
 * Candidate CRUD, dedupe (also concurrent), status lifecycle, search/filter/pagination, source attributions,
 * privacy anonymisation, permissions and cross-tenant isolation.
 * Note: whether a plain MEMBER should read candidate PII is an open product decision (QA-BL-006), so member
 * READ access is deliberately not pinned here; member WRITE denial is.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import EmployerCandidateSourceAttribution from '../../../src/models/EmployerCandidateSourceAttribution.model';
import OrganizationProvisioningAudit from '../../../src/models/OrganizationProvisioningAudit.model';
import { PrivacyActionAudit } from '../../../src/models/PrivacyActionAudit.model';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { companyWithStaff, setOrgStatus, as, createCandidateViaApi, CompanyContext, testEmail } from './fixtures';

let ctx: CompanyContext;
let other: CompanyContext;
beforeAll(async () => {
  ctx = await companyWithStaff();
  other = await companyWithStaff();
});

describe('Candidate create / read / update', () => {
  it('[TC-CAND-001] recruiter creates a candidate: email lower-cased, tags cleaned, status active, source manual, audit recorded, readable by id', async () => {
    const email = testEmail('f-mixed');
    const res = await api()
      .post(`${ctx.base}/candidates`)
      .set(as(ctx.staff.recruiter))
      .send({
        firstName: '  Asha ',
        lastName: ' Rao ',
        email: email.toUpperCase(),
        phone: '+91 98000 00000',
        currentTitle: 'SDE II',
        totalExperienceYears: 4.5,
        tags: ['Backend', 'backend', '  ', 'Node'],
        salaryCurrency: 'inr',
        linkedinUrl: 'https://www.linkedin.com/in/qa-asha',
      });
    expect(res.status).toBe(201);
    const c = res.body.data.candidate;
    expect(c).toMatchObject({
      organizationId: ctx.orgId,
      firstName: 'Asha',
      lastName: 'Rao',
      email: email.toLowerCase(),
      tags: ['Backend', 'Node'],
      salaryCurrency: 'INR',
      status: 'active',
      source: 'manual',
      createdByMembershipId: ctx.staff.recruiter.member._id.toString(),
    });
    expect(await EmployerCandidate.findById(c.id).lean()).toMatchObject({ email: email.toLowerCase(), status: 'active' });
    const audit = await OrganizationProvisioningAudit.findOne({ action: 'candidate_added', organizationId: ctx.organization._id, 'metadata.candidateId': c.id }).lean();
    expect(audit?.actorUserId?.toString()).toBe(ctx.staff.recruiter.user._id.toString());

    const read = await api().get(`${ctx.base}/candidates/${c.id}`).set(as(ctx.staff.owner));
    expect(read.status).toBe(200);
    expect(read.body.data.candidate).toEqual(c);
  });

  it('[TC-CAND-002] the same email twice in one organization is a 409 regardless of case; another organization may hold it', async () => {
    const email = testEmail('f-dupe');
    await createCandidateViaApi(ctx, { email });
    const dup = await api().post(`${ctx.base}/candidates`).set(as(ctx.staff.owner)).send({ firstName: 'Dup', lastName: 'Person', email: email.toUpperCase() });
    expect({ status: dup.status, message: dup.body.message }).toEqual({ status: 409, message: 'A candidate with this email already exists in this organization' });
    expect(await EmployerCandidate.countDocuments({ organizationId: ctx.organization._id, email })).toBe(1);
    const elsewhere = await api().post(`${other.base}/candidates`).set(as(other.staff.owner)).send({ firstName: 'Same', lastName: 'Person', email });
    expect(elsewhere.status).toBe(201);
  });

  it('[TC-CAND-003] concurrent creates of the same email: one 201, the rest 409, a single stored candidate', async () => {
    const email = testEmail('f-race');
    const results = await Promise.all(
      [1, 2, 3].map(() => api().post(`${ctx.base}/candidates`).set(as(ctx.staff.owner)).send({ firstName: 'Race', lastName: 'Cond', email }))
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await EmployerCandidate.countDocuments({ organizationId: ctx.organization._id, email })).toBe(1);
  });

  it.each([
    ['TC-CAND-004', 'missing email', { firstName: 'A', lastName: 'B' }, 'email is required'],
    ['TC-CAND-005', 'invalid email', { firstName: 'A', lastName: 'B', email: 'nope' }, 'A valid email is required'],
    ['TC-CAND-006', 'missing lastName', { firstName: 'A', email: 'a-x@qa.example.com' }, 'lastName is required'],
    ['TC-CAND-007', 'status in body', { firstName: 'A', lastName: 'B', email: 'a-y@qa.example.com', status: 'archived' }, 'status cannot be changed directly'],
    ['TC-CAND-008', 'invalid source', { firstName: 'A', lastName: 'B', email: 'a-z@qa.example.com', source: 'scraped' }, 'Invalid source'],
    ['TC-CAND-009', 'negative salary', { firstName: 'A', lastName: 'B', email: 'a-w@qa.example.com', expectedSalary: -5 }, 'expectedSalary must be a non-negative number'],
    ['TC-CAND-010', 'more than 20 tags', { firstName: 'A', lastName: 'B', email: 'a-v@qa.example.com', tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }, 'tags must be an array of at most 20 items'],
    ['TC-CAND-011', 'bad linkedinUrl', { firstName: 'A', lastName: 'B', email: 'a-u@qa.example.com', linkedinUrl: 'linkedin' }, 'linkedinUrl must be a valid URL'],
  ])('[%s] create rejects %s with 400 and stores nothing', async (_id, _label, body, message) => {
    const before = await EmployerCandidate.countDocuments({ organizationId: ctx.organization._id });
    const res = await api().post(`${ctx.base}/candidates`).set(as(ctx.staff.owner)).send(body);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain(message);
    expect(await EmployerCandidate.countDocuments({ organizationId: ctx.organization._id })).toBe(before);
  });

  it('[TC-CAND-012] update merges supplied fields and is read back; changing email to another candidate\'s email is a 409 and leaves both unchanged', async () => {
    const a = await createCandidateViaApi(ctx, { currentCompany: 'Acme' });
    const bEmail = testEmail('f-b');
    const b = await createCandidateViaApi(ctx, { email: bEmail });
    const upd = await api().put(`${ctx.base}/candidates/${a}`).set(as(ctx.staff.admin)).send({ currentTitle: 'Lead', notes: 'Strong systems design' });
    expect(upd.status).toBe(200);
    expect(upd.body.data.candidate).toMatchObject({ currentTitle: 'Lead', currentCompany: 'Acme', notes: 'Strong systems design' });
    const clash = await api().put(`${ctx.base}/candidates/${a}`).set(as(ctx.staff.owner)).send({ email: bEmail.toUpperCase() });
    expect(clash.status).toBe(409);
    expect((await EmployerCandidate.findById(a).lean())?.email).not.toBe(bEmail);
    expect((await EmployerCandidate.findById(b).lean())?.email).toBe(bEmail);
  });

  it('[TC-CAND-013] update rejects an empty body, unknown keys, status and blank names', async () => {
    const id = await createCandidateViaApi(ctx);
    for (const [body, message] of [
      [{}, 'At least one field is required'],
      [{ ssn: '1' }, 'Unknown field(s): ssn'],
      [{ status: 'inactive' }, 'status cannot be changed directly'],
      [{ firstName: '' }, 'firstName must be between 1 and 100 characters'],
    ] as Array<[Record<string, unknown>, string]>) {
      const res = await api().put(`${ctx.base}/candidates/${id}`).set(as(ctx.staff.owner)).send(body);
      expect({ body, status: res.status }).toEqual({ body, status: 400 });
      expect(JSON.stringify(res.body)).toContain(message);
    }
    expect((await EmployerCandidate.findById(id).lean())?.status).toBe('active');
  });

  it('[TC-CAND-014] member cannot create, update or change status of candidates (403) and nothing changes', async () => {
    const id = await createCandidateViaApi(ctx, { firstName: 'Fixed' });
    expect((await api().post(`${ctx.base}/candidates`).set(as(ctx.staff.member)).send({ firstName: 'M', lastName: 'M', email: testEmail('f-m') })).status).toBe(403);
    expect((await api().put(`${ctx.base}/candidates/${id}`).set(as(ctx.staff.member)).send({ firstName: 'Changed' })).status).toBe(403);
    expect((await api().post(`${ctx.base}/candidates/${id}/status`).set(as(ctx.staff.member)).send({ status: 'inactive' })).status).toBe(403);
    expect((await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.member))).status).toBe(403);
    expect(await EmployerCandidate.findById(id).lean()).toMatchObject({ firstName: 'Fixed', status: 'active' });
  });

  it('[TC-CAND-015] malformed candidate id is a 400; unknown id is a 404', async () => {
    expect((await api().get(`${ctx.base}/candidates/xyz`).set(as(ctx.staff.owner))).status).toBe(400);
    const res = await api().get(`${ctx.base}/candidates/${new Types.ObjectId()}`).set(as(ctx.staff.owner));
    expect({ status: res.status, message: res.body.message }).toEqual({ status: 404, message: 'Candidate not found' });
  });
});

describe('Candidate status lifecycle', () => {
  it('[TC-CAND-016] active -> inactive -> active -> archived -> active, with disable/reactivate audit events; archived is read-only for edits', async () => {
    const id = await createCandidateViaApi(ctx);
    const url = `${ctx.base}/candidates/${id}/status`;
    expect((await api().post(url).set(as(ctx.staff.recruiter)).send({ status: 'inactive' })).body.data.candidate.status).toBe('inactive');
    expect((await api().post(url).set(as(ctx.staff.recruiter)).send({ status: 'active' })).body.data.candidate.status).toBe('active');
    expect((await api().post(url).set(as(ctx.staff.recruiter)).send({ status: 'archived' })).body.data.candidate.status).toBe('archived');

    const edit = await api().put(`${ctx.base}/candidates/${id}`).set(as(ctx.staff.owner)).send({ notes: 'x' });
    expect({ status: edit.status, message: edit.body.message }).toEqual({ status: 409, message: 'Archived candidates are read-only — restore to active before editing' });

    expect((await api().post(url).set(as(ctx.staff.owner)).send({ status: 'active' })).status).toBe(200);
    expect((await api().put(`${ctx.base}/candidates/${id}`).set(as(ctx.staff.owner)).send({ notes: 'restored' })).status).toBe(200);
    const actions = (await OrganizationProvisioningAudit.find({ organizationId: ctx.organization._id, 'metadata.candidateId': id }).sort({ createdAt: 1 }).lean()).map((a) => a.action);
    expect(actions).toEqual(['candidate_added', 'people_relationship_disabled', 'people_relationship_reactivated']);
  });

  it('[TC-CAND-017] illegal or no-op transitions are 409 (archived -> inactive, active -> active) and invalid statuses are 400', async () => {
    const id = await createCandidateViaApi(ctx);
    const url = `${ctx.base}/candidates/${id}/status`;
    const same = await api().post(url).set(as(ctx.staff.owner)).send({ status: 'active' });
    expect({ status: same.status, message: same.body.message }).toEqual({ status: 409, message: 'Candidate is already "active"' });
    await api().post(url).set(as(ctx.staff.owner)).send({ status: 'archived' }).expect(200);
    const illegal = await api().post(url).set(as(ctx.staff.owner)).send({ status: 'inactive' });
    expect({ status: illegal.status, message: illegal.body.message }).toEqual({ status: 409, message: 'Cannot transition candidate from "archived" to "inactive"' });
    expect((await api().post(url).set(as(ctx.staff.owner)).send({ status: 'deleted' })).status).toBe(400);
    expect((await EmployerCandidate.findById(id).lean())?.status).toBe('archived');
  });
});

describe('Candidate list', () => {
  let lc: CompanyContext;
  beforeAll(async () => {
    lc = await companyWithStaff();
    const specs = [
      { firstName: 'Ana', lastName: 'Lopez', currentCompany: 'Globex', source: 'referral', email: 'ana-list@qa.example.com' },
      { firstName: 'Ben', lastName: 'Okafor', currentCompany: 'Initech', source: 'agency', email: 'ben-list@qa.example.com' },
      { firstName: 'Chloe', lastName: 'Ng', location: 'Pune', source: 'referral', email: 'chloe-list@qa.example.com' },
      { firstName: 'Dev', lastName: 'Patel', phone: '+1 555 0199', email: 'dev-list@qa.example.com' },
    ];
    for (const s of specs) {
      // eslint-disable-next-line no-await-in-loop
      await createCandidateViaApi(lc, s);
    }
    const ben = await EmployerCandidate.findOne({ organizationId: lc.organization._id, firstName: 'Ben' });
    await api().post(`${lc.base}/candidates/${ben!._id}/status`).set(as(lc.staff.owner)).send({ status: 'inactive' }).expect(200);
  });
  const list = (q: string) => api().get(`${lc.base}/candidates${q}`).set(as(lc.staff.recruiter));
  const names = (r: { body: { data: { candidates: Array<{ firstName: string }> } } }) => r.body.data.candidates.map((c) => c.firstName);

  it('[TC-CAND-018] newest first, scoped to the organization, paginated with totals', async () => {
    const all = await list('');
    expect(all.status).toBe(200);
    expect(names(all)).toEqual(['Dev', 'Chloe', 'Ben', 'Ana']);
    const p2 = await list('?page=2&limit=3');
    expect(names(p2)).toEqual(['Ana']);
    expect(p2.body.data.pagination).toEqual({ page: 2, limit: 3, total: 4, pages: 2 });
  });

  it('[TC-CAND-019] filters by status and source; search covers name, email, phone, company and location; regex is literal', async () => {
    expect(names(await list('?status=inactive'))).toEqual(['Ben']);
    expect(names(await list('?source=referral'))).toEqual(['Chloe', 'Ana']);
    expect(names(await list('?source=referral&status=inactive'))).toEqual([]);
    expect(names(await list('?search=OKAFOR'))).toEqual(['Ben']);
    expect(names(await list('?search=globex'))).toEqual(['Ana']);
    expect(names(await list('?search=pune'))).toEqual(['Chloe']);
    expect(names(await list(`?search=${encodeURIComponent('555 0199')}`))).toEqual(['Dev']);
    expect(names(await list('?search=dev-list@qa'))).toEqual(['Dev']);
    expect(names(await list(`?search=${encodeURIComponent('.+')}`))).toEqual([]);
  });

  it('[TC-CAND-020] invalid list parameters are 400; another organization sees none of these candidates', async () => {
    for (const q of ['?page=0', '?limit=500', '?status=gone', '?source=x']) {
      expect({ q, status: (await list(q)).status }).toEqual({ q, status: 400 });
    }
    const foreign = await api().get(`${other.base}/candidates?search=list@qa`).set(as(other.staff.owner));
    expect(foreign.body.data.candidates).toEqual([]);
  });
});

describe('Candidate isolation and organization state', () => {
  it('[TC-CAND-021] another company cannot read, update, change status, anonymise or attribute this company\'s candidate (403 via our org, 404 via theirs)', async () => {
    const id = await createCandidateViaApi(ctx, { firstName: 'Private' });
    expect((await api().get(`${ctx.base}/candidates/${id}`).set(as(other.staff.owner))).status).toBe(403);
    const reqs = [
      api().get(`${other.base}/candidates/${id}`).set(as(other.staff.owner)),
      api().put(`${other.base}/candidates/${id}`).set(as(other.staff.owner)).send({ firstName: 'Stolen' }),
      api().post(`${other.base}/candidates/${id}/status`).set(as(other.staff.owner)).send({ status: 'archived' }),
      api().delete(`${other.base}/candidates/${id}/privacy`).set(as(other.staff.owner)),
      api().post(`${other.base}/candidates/${id}/source-attributions`).set(as(other.staff.owner)).send({ source: 'referral' }),
      api().get(`${other.base}/candidates/${id}/source-attributions`).set(as(other.staff.owner)),
    ];
    for (const res of await Promise.all(reqs)) {
      expect({ status: res.status, message: res.body.message }).toEqual({ status: 404, message: 'Candidate not found' });
    }
    expect(await EmployerCandidate.findById(id).lean()).toMatchObject({ firstName: 'Private', status: 'active' });
    expect(await EmployerCandidateSourceAttribution.countDocuments({ candidateId: id })).toBe(0);
  });

  it('[TC-CAND-022] suspended and archived companies: candidates readable, every mutation 409', async () => {
    const c = await companyWithStaff();
    const id = await createCandidateViaApi(c, { firstName: 'Kept' });
    for (const [status, message] of [
      [OrganizationStatus.SUSPENDED, 'Organization is suspended'],
      [OrganizationStatus.ARCHIVED, 'Organization is archived'],
    ] as const) {
      await setOrgStatus(c, status);
      expect((await api().get(`${c.base}/candidates/${id}`).set(as(c.staff.owner))).status).toBe(200);
      for (const res of await Promise.all([
        api().post(`${c.base}/candidates`).set(as(c.staff.owner)).send({ firstName: 'N', lastName: 'N', email: testEmail('f-susp') }),
        api().put(`${c.base}/candidates/${id}`).set(as(c.staff.owner)).send({ firstName: 'Changed' }),
        api().post(`${c.base}/candidates/${id}/status`).set(as(c.staff.owner)).send({ status: 'inactive' }),
        api().delete(`${c.base}/candidates/${id}/privacy`).set(as(c.staff.owner)),
      ])) {
        expect({ status: res.status, message: res.body.message }).toEqual({ status: 409, message });
      }
    }
    expect(await EmployerCandidate.find({ organizationId: c.organization._id }).lean()).toMatchObject([{ firstName: 'Kept', status: 'active' }]);
  });

  it('[TC-CAND-023] an institute organization cannot use candidate routes (400 "not a company")', async () => {
    const inst = await companyWithStaff({ type: OrganizationType.INSTITUTE });
    const res = await api().post(`${inst.base}/candidates`).set(as(inst.staff.owner)).send({ firstName: 'A', lastName: 'B', email: testEmail('f-inst') });
    expect({ status: res.status, message: res.body.message }).toEqual({ status: 400, message: 'This organization is not a company' });
    expect((await api().get(`${inst.base}/candidates`).set(as(inst.staff.owner))).status).toBe(400);
  });
});

describe('Source attributions', () => {
  it('[TC-CAND-024] creating a candidate with sourceDetails appends one attribution for its primary source', async () => {
    const id = await createCandidateViaApi(ctx, { source: 'referral', sourceDetails: { referrerName: 'QA Referrer', referrerEmail: 'referrer@qa.example.com' } });
    const list = await api().get(`${ctx.base}/candidates/${id}/source-attributions`).set(as(ctx.staff.owner));
    expect(list.status).toBe(200);
    expect(list.body.data.attributions).toEqual([expect.objectContaining({ source: 'referral', referrerName: 'QA Referrer', referrerEmail: 'referrer@qa.example.com' })]);
  });

  it('[TC-CAND-025] attributions are append-only evidence: recruiter adds two, both listed newest first, readable by id; the candidate\'s primary source is unchanged', async () => {
    const id = await createCandidateViaApi(ctx);
    const url = `${ctx.base}/candidates/${id}/source-attributions`;
    const a1 = await api().post(url).set(as(ctx.staff.recruiter)).send({ source: 'agency', agencyName: 'QA Talent Agency' });
    expect(a1.status).toBe(201);
    expect(a1.body.data.attribution).toMatchObject({ source: 'agency', agencyName: 'QA Talent Agency', recordedByMembershipId: ctx.staff.recruiter.member._id.toString() });
    const a2 = await api().post(url).set(as(ctx.staff.owner)).send({ source: 'job_portal', jobPortalName: 'QA Portal', sourceUrl: 'https://jobs.qa.example.com/123' });
    expect(a2.status).toBe(201);
    const list = await api().get(url).set(as(ctx.staff.owner));
    expect(list.body.data.attributions.map((a: { source: string }) => a.source)).toEqual(['job_portal', 'agency']);
    const one = await api().get(`${url}/${a1.body.data.attribution.id}`).set(as(ctx.staff.owner));
    expect(one.status).toBe(200);
    expect(one.body.data.attribution.agencyName).toBe('QA Talent Agency');
    expect((await EmployerCandidate.findById(id).lean())?.source).toBe('manual');
  });

  it('[TC-CAND-026] attribution validation and scope: bad source/email/url 400, server-owned fields 400, archived candidate 409, attribution of another candidate 404, member 403', async () => {
    const id = await createCandidateViaApi(ctx);
    const url = `${ctx.base}/candidates/${id}/source-attributions`;
    for (const body of [{ source: 'tiktok' }, { source: 'referral', referrerEmail: 'x' }, { source: 'other', sourceUrl: 'nope' }, { source: 'other', candidateId: id }]) {
      expect({ body, status: (await api().post(url).set(as(ctx.staff.owner)).send(body)).status }).toEqual({ body, status: 400 });
    }
    expect((await api().post(url).set(as(ctx.staff.member)).send({ source: 'other' })).status).toBe(403);
    const created = await api().post(url).set(as(ctx.staff.owner)).send({ source: 'other', notes: 'first contact at meetup' });
    const otherCandidate = await createCandidateViaApi(ctx);
    expect((await api().get(`${ctx.base}/candidates/${otherCandidate}/source-attributions/${created.body.data.attribution.id}`).set(as(ctx.staff.owner))).status).toBe(404);
    await api().post(`${ctx.base}/candidates/${id}/status`).set(as(ctx.staff.owner)).send({ status: 'archived' }).expect(200);
    const archived = await api().post(url).set(as(ctx.staff.owner)).send({ source: 'other' });
    expect({ status: archived.status, message: archived.body.message }).toEqual({ status: 409, message: 'This candidate is archived — recording a source attribution is disabled' });
    expect((await api().get(url).set(as(ctx.staff.owner))).body.data.attributions).toHaveLength(1);
  });
});

describe('Candidate privacy anonymisation', () => {
  it('[TC-CAND-027] owner anonymises a candidate: identifying fields replaced/cleared in place, audit completed, the row is kept and can no longer be found by the old email', async () => {
    const email = testEmail('f-forget');
    const id = await createCandidateViaApi(ctx, { email, phone: '+91 90000 00001', notes: 'private', tags: ['x'], githubUrl: 'https://github.com/qa-forget' });
    const res = await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.owner));
    expect(res.status).toBe(200);
    expect(res.body.data.candidate).toMatchObject({ id, firstName: 'Deleted', lastName: 'Candidate', email: `deleted.${id}@deleted.invalid` });
    const stored = await EmployerCandidate.findById(id).lean();
    expect(stored).toMatchObject({ firstName: 'Deleted', lastName: 'Candidate' });
    expect(stored?.phone).toBeUndefined();
    expect(stored?.notes).toBeUndefined();
    expect(stored?.githubUrl).toBeUndefined();
    expect(stored?.tags ?? []).toEqual([]);
    const audit = await PrivacyActionAudit.findOne({ candidateId: id, action: 'candidate_anonymized' }).lean();
    expect(audit).toMatchObject({ status: 'completed' });
    expect(audit?.actorUserId?.toString()).toBe(ctx.staff.owner.user._id.toString());
    const search = await api().get(`${ctx.base}/candidates?search=${encodeURIComponent(email)}`).set(as(ctx.staff.owner));
    expect(search.body.data.candidates).toEqual([]);
    // The freed email can be used for a new candidate record.
    expect((await api().post(`${ctx.base}/candidates`).set(as(ctx.staff.owner)).send({ firstName: 'New', lastName: 'Person', email })).status).toBe(201);
  });

  it('[TC-CAND-028] anonymising an unknown candidate is a 404 and writes no audit row', async () => {
    const missing = new Types.ObjectId();
    expect((await api().delete(`${ctx.base}/candidates/${missing}/privacy`).set(as(ctx.staff.owner))).status).toBe(404);
    expect(await PrivacyActionAudit.countDocuments({ candidateId: missing })).toBe(0);
  });
});
