/**
 * QA-5 workstream A-1 — employer and organization improvements, over real HTTP against the in-memory database.
 *
 *  - QA-BL-239: GET .../jobs/:jobId/status-history returns the actor's display name (`changedByName`), resolved only
 *    within the same organization; a deleted account is "Deleted User"; a membership that no longer exists or belongs
 *    to another organization is "Former member". No email or other contact data is returned.
 *  - Optional number / selection clear: on the job, candidate and company-profile edit endpoints `null` is the one
 *    explicit "clear" value for OPTIONAL numeric and enum fields (text fields keep '' from QA-BL-159). Invalid values
 *    are still refused, mandatory fields stay mandatory, untouched fields keep their value, and create still refuses null.
 *  - QA-BL-283: source attributions, shortlist decisions and finalized JD intelligence name the acting member
 *    (recordedByName / decidedByName / finalizedByName) under the same rules as QA-BL-239.
 *  - QA-BL-280: the company-profile URL fields and hiringEmail accept '' as "clear" (they refused it, so clearing one on
 *    the Employer Profile page failed with 400).
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { createOrganization, createUser, addMember } from '../helpers/factories';
import Organization from '../../../src/models/Organization.model';
import OrganizationMember from '../../../src/models/OrganizationMember.model';
import EmployerJob from '../../../src/models/EmployerJob.model';
import EmployerJobStatusHistory from '../../../src/models/EmployerJobStatusHistory.model';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import { User } from '../../../src/models/user.model';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { EmployerJobStatus } from '../../../src/constants/employerJob';
import { as, companyWithStaff, createCandidateViaApi, createJobViaApi, setJobStatus, testEmail, JD_TEXT } from './fixtures';
import EmployerCandidateShortlistDecision from '../../../src/models/EmployerCandidateShortlistDecision.model';
import EmployerCandidateSourceAttribution from '../../../src/models/EmployerCandidateSourceAttribution.model';
import EmployerJobIntelligenceSnapshot from '../../../src/models/EmployerJobIntelligenceSnapshot.model';
import { EmployerCandidateSource } from '../../../src/constants/employerCandidate';

const errorFields = (res: { body: { errors?: Array<{ field?: string; path?: string }> } }) =>
  (res.body.errors ?? []).map((e) => e.field ?? e.path);

describe('QA-BL-239 job status history shows the actor name, never a raw membership id', () => {
  it('[TC-QA5A-EMP-001] each row carries the display name of the member who changed the status (owner and admin)', async () => {
    const c = await companyWithStaff();
    const jobId = await createJobViaApi(c);
    await setJobStatus(c, jobId, 'open');
    const res = await api().post(`${c.base}/jobs/${jobId}/status`).set(as(c.staff.admin)).send({ status: 'paused' });
    expect(res.status).toBe(200);

    const history = await api().get(`${c.base}/jobs/${jobId}/status-history`).set(as(c.staff.recruiter));
    expect(history.status).toBe(200);
    const rows = history.body.data.history as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(2);
    // newest first
    expect(rows[0]).toMatchObject({ fromStatus: 'open', toStatus: 'paused', changedByName: c.staff.admin.user.name });
    expect(rows[1]).toMatchObject({ fromStatus: 'draft', toStatus: 'open', changedByName: c.staff.owner.user.name });
    // Only the name: never the email or any other personal data of the actor.
    const text = JSON.stringify(history.body);
    expect(text).not.toContain(c.staff.admin.user.email);
    expect(text).not.toContain(c.staff.owner.user.email);
    for (const row of rows) expect(Object.keys(row).sort()).toEqual(['changedAt', 'changedByMembershipId', 'changedByName', 'fromStatus', 'id', 'toStatus']);
  });

  it('[TC-QA5A-EMP-002] a membership id from ANOTHER organization is never resolved across tenants: the row reads "Former member"', async () => {
    const c = await companyWithStaff();
    const other = await createOrganization({ name: 'QA Other Tenant' });
    const foreignUser = await createUser({ label: 'foreign-actor', name: 'Foreign Tenant Person' });
    const foreignMember = await addMember(other.organization, foreignUser, OrganizationMemberRole.ADMIN);
    const jobId = await createJobViaApi(c);
    await EmployerJobStatusHistory.create({
      organizationId: c.organization._id,
      jobId: new Types.ObjectId(jobId),
      fromStatus: EmployerJobStatus.DRAFT,
      toStatus: EmployerJobStatus.OPEN,
      changedByMembershipId: foreignMember._id,
      changedAt: new Date(),
    });

    const res = await api().get(`${c.base}/jobs/${jobId}/status-history`).set(as(c.staff.owner));
    expect(res.status).toBe(200);
    expect(res.body.data.history[0].changedByName).toBe('Former member');
    const text = JSON.stringify(res.body);
    expect(text).not.toContain('Foreign Tenant Person');
    expect(text).not.toContain(foreignUser.email);

    // And the other tenant still cannot read this job's history at all.
    const outsider = await api().get(`${c.base}/jobs/${jobId}/status-history`).set(as(c.outsider));
    expect(outsider.status).toBe(403);
  });

  it('[TC-QA5A-EMP-003] a deleted account reads "Deleted User" (explicit isDeleted, even if the stored name was not rewritten)', async () => {
    const c = await companyWithStaff();
    const jobId = await createJobViaApi(c);
    const res = await api().post(`${c.base}/jobs/${jobId}/status`).set(as(c.staff.admin)).send({ status: 'open' });
    expect(res.status).toBe(200);
    await User.updateOne({ _id: c.staff.admin.user._id }, { $set: { isDeleted: true, isActive: false } });

    const history = await api().get(`${c.base}/jobs/${jobId}/status-history`).set(as(c.staff.owner));
    expect(history.status).toBe(200);
    expect(history.body.data.history[0].changedByName).toBe('Deleted User');
    expect(JSON.stringify(history.body)).not.toContain(c.staff.admin.user.name);
  });

  it('[TC-QA5A-EMP-004] a removed membership (row gone) or a missing user account reads "Former member"', async () => {
    const c = await companyWithStaff();
    const jobId = await createJobViaApi(c);
    expect((await api().post(`${c.base}/jobs/${jobId}/status`).set(as(c.staff.admin)).send({ status: 'open' })).status).toBe(200);
    expect((await api().post(`${c.base}/jobs/${jobId}/status`).set(as(c.staff.owner)).send({ status: 'paused' })).status).toBe(200);
    await OrganizationMember.deleteOne({ _id: c.staff.admin.member._id });
    await User.deleteOne({ _id: c.staff.owner.user._id });

    // The recruiter can still read (ORGANIZATION_VIEW).
    const history = await api().get(`${c.base}/jobs/${jobId}/status-history`).set(as(c.staff.recruiter));
    expect(history.status).toBe(200);
    const names = (history.body.data.history as Array<{ changedByName: string }>).map((r) => r.changedByName);
    expect(names).toEqual(['Former member', 'Former member']);
    const text = JSON.stringify(history.body);
    expect(text).not.toContain(c.staff.admin.user.name);
    expect(text).not.toContain(c.staff.owner.user.name);
  });
});

describe('QA-5 optional number / selection fields can be cleared on the job edit', () => {
  const SEEDED = {
    workplaceType: 'remote',
    employmentType: 'full_time',
    experienceMinYears: 2,
    experienceMaxYears: 6,
    openings: 3,
    salaryMin: 1200000,
    salaryMax: 2400000,
    department: 'Engineering',
  };

  it('[TC-QA5A-EMP-010] null clears workplaceType, employmentType, experience, openings and salary; title and other fields are untouched', async () => {
    const c = await companyWithStaff();
    const jobId = await createJobViaApi(c, SEEDED);
    expect(await EmployerJob.findById(jobId).lean()).toMatchObject(SEEDED);

    const res = await api()
      .put(`${c.base}/jobs/${jobId}`)
      .set(as(c.staff.owner))
      .send({
        title: 'QA Backend Engineer',
        workplaceType: null,
        employmentType: null,
        experienceMinYears: null,
        experienceMaxYears: null,
        openings: null,
        salaryMin: null,
        salaryMax: null,
      });
    expect(res.status).toBe(200);
    for (const field of ['workplaceType', 'employmentType', 'experienceMinYears', 'experienceMaxYears', 'openings', 'salaryMin', 'salaryMax']) {
      expect(res.body.data.job[field]).toBeUndefined();
    }
    const stored = await EmployerJob.findById(jobId).lean();
    for (const field of ['workplaceType', 'employmentType', 'experienceMinYears', 'experienceMaxYears', 'openings', 'salaryMin', 'salaryMax'] as const) {
      expect(stored?.[field]).toBeUndefined();
    }
    expect(stored).toMatchObject({ title: 'QA Backend Engineer', department: 'Engineering', status: 'draft' });

    const read = await api().get(`${c.base}/jobs/${jobId}`).set(as(c.staff.owner));
    expect(read.status).toBe(200);
    expect(read.body.data.job).not.toHaveProperty('openings');
    expect(read.body.data.job).not.toHaveProperty('workplaceType');
  });

  it('[TC-QA5A-EMP-011] clearing one side of a range keeps the other side; invalid values are still refused', async () => {
    const c = await companyWithStaff();
    const jobId = await createJobViaApi(c, SEEDED);
    expect((await api().put(`${c.base}/jobs/${jobId}`).set(as(c.staff.owner)).send({ experienceMaxYears: null })).status).toBe(200);
    expect(await EmployerJob.findById(jobId).lean()).toMatchObject({ experienceMinYears: 2, openings: 3, workplaceType: 'remote' });

    const invalid: Array<[string, unknown]> = [
      ['workplaceType', ''],
      ['workplaceType', 'moon'],
      ['employmentType', 'forever'],
      ['openings', 0],
      ['openings', ''],
      ['openings', 'three'],
      ['experienceMinYears', -1],
      ['salaryMin', -5],
      ['salaryMax', 'lots'],
    ];
    for (const [field, value] of invalid) {
      const res = await api().put(`${c.base}/jobs/${jobId}`).set(as(c.staff.owner)).send({ [field]: value });
      expect({ field, value, status: res.status }).toEqual({ field, value, status: 400 });
      expect(errorFields(res)).toContain(field);
    }
    // Range integrity still applies to the remaining values.
    const range = await api().put(`${c.base}/jobs/${jobId}`).set(as(c.staff.owner)).send({ salaryMin: 3000000 });
    expect(range.status).toBe(400);
    expect(await EmployerJob.findById(jobId).lean()).toMatchObject({ experienceMinYears: 2, salaryMin: 1200000, salaryMax: 2400000 });
  });

  it('[TC-QA5A-EMP-012] the mandatory title cannot be cleared (null or blank) and create still refuses null for optional fields', async () => {
    const c = await companyWithStaff();
    const jobId = await createJobViaApi(c, SEEDED);
    const nullTitle = await api().put(`${c.base}/jobs/${jobId}`).set(as(c.staff.owner)).send({ title: null });
    expect(nullTitle.status).toBe(400);
    expect(errorFields(nullTitle)).toContain('title');
    const blankTitle = await api().put(`${c.base}/jobs/${jobId}`).set(as(c.staff.owner)).send({ title: '' });
    expect(blankTitle.status).toBe(400);
    expect((await EmployerJob.findById(jobId).lean())?.title).toBe('QA Backend Engineer');

    const create = await api().post(`${c.base}/jobs`).set(as(c.staff.owner)).send({ title: 'QA Null Create', openings: null, workplaceType: null });
    expect(create.status).toBe(400);
    expect(errorFields(create)).toEqual(expect.arrayContaining(['openings', 'workplaceType']));
  });

  it('[TC-QA5A-EMP-013] a recruiter (no interviews:manage) still cannot clear fields, and an archived organization stays read-only', async () => {
    const c = await companyWithStaff();
    const jobId = await createJobViaApi(c, SEEDED);
    const recruiter = await api().put(`${c.base}/jobs/${jobId}`).set(as(c.staff.member)).send({ openings: null });
    expect(recruiter.status).toBe(403);
    await Organization.updateOne({ _id: c.organization._id }, { $set: { status: 'archived' } });
    const archived = await api().put(`${c.base}/jobs/${jobId}`).set(as(c.staff.owner)).send({ openings: null });
    expect([400, 403, 409]).toContain(archived.status);
    expect((await EmployerJob.findById(jobId).lean())?.openings).toBe(3);
  });
});

describe('QA-5 optional number fields can be cleared on the candidate edit', () => {
  const SEEDED = { totalExperienceYears: 4.5, noticePeriodDays: 30, currentSalary: 1500000, expectedSalary: 2000000, source: 'referral', headline: 'Backend engineer' };

  it('[TC-QA5A-EMP-020] null clears totalExperienceYears, noticePeriodDays and both salaries; name, email, source and headline are untouched', async () => {
    const c = await companyWithStaff();
    const email = testEmail('qa5-clr-cand');
    const candidateId = await createCandidateViaApi(c, { email, ...SEEDED });
    expect(await EmployerCandidate.findById(candidateId).lean()).toMatchObject(SEEDED);

    const res = await api()
      .put(`${c.base}/candidates/${candidateId}`)
      .set(as(c.staff.owner))
      .send({ firstName: 'Quinn', lastName: 'Applicant', email, totalExperienceYears: null, noticePeriodDays: null, currentSalary: null, expectedSalary: null });
    expect(res.status).toBe(200);
    const stored = await EmployerCandidate.findById(candidateId).lean();
    for (const field of ['totalExperienceYears', 'noticePeriodDays', 'currentSalary', 'expectedSalary'] as const) {
      expect(stored?.[field]).toBeUndefined();
      expect(res.body.data.candidate[field]).toBeUndefined();
    }
    expect(stored).toMatchObject({ firstName: 'Quinn', lastName: 'Applicant', email, source: 'referral', headline: 'Backend engineer' });
  });

  it('[TC-QA5A-EMP-021] invalid numbers are still refused, and the mandatory source, firstName, lastName and email cannot be cleared', async () => {
    const c = await companyWithStaff();
    const email = testEmail('qa5-clr-cand-req');
    const candidateId = await createCandidateViaApi(c, { email, ...SEEDED });
    const invalid: Array<[string, unknown]> = [
      ['noticePeriodDays', -1],
      ['noticePeriodDays', 1.5],
      ['noticePeriodDays', ''],
      ['totalExperienceYears', 'many'],
      ['currentSalary', -10],
      ['expectedSalary', ''],
      ['source', null],
      ['source', ''],
      ['source', 'carrier_pigeon'],
      ['firstName', null],
      ['firstName', ''],
      ['lastName', null],
      ['email', null],
      ['email', ''],
    ];
    for (const [field, value] of invalid) {
      const res = await api().put(`${c.base}/candidates/${candidateId}`).set(as(c.staff.owner)).send({ [field]: value });
      expect({ field, value, status: res.status }).toEqual({ field, value, status: 400 });
      expect(errorFields(res)).toContain(field);
    }
    expect(await EmployerCandidate.findById(candidateId).lean()).toMatchObject({ ...SEEDED, firstName: 'Quinn', lastName: 'Applicant', email });

    const create = await api().post(`${c.base}/candidates`).set(as(c.staff.owner)).send({ firstName: 'N', lastName: 'Ull', email: testEmail('qa5-null-create'), noticePeriodDays: null });
    expect(create.status).toBe(400);
    expect(errorFields(create)).toContain('noticePeriodDays');
  });
});

describe('QA-5 company profile: optional selection / number fields and QA-BL-280 URL / email fields can be cleared', () => {
  const FULL = {
    industry: 'Software',
    companySize: '51-200',
    establishedYear: 2010,
    website: 'https://qa-co.example.com',
    careersUrl: 'https://qa-co.example.com/careers',
    linkedinUrl: 'https://linkedin.com/company/qa-co',
    hiringEmail: 'hiring@qa-co.example.com',
    headquarters: 'Pune',
  };

  it('[TC-QA5A-EMP-030] null clears companySize and establishedYear; the rest of the profile is untouched and the read shows them cleared', async () => {
    const c = await companyWithStaff();
    expect((await api().put(`${c.base}/company-profile`).set(as(c.staff.owner)).send(FULL)).status).toBe(200);
    const res = await api().put(`${c.base}/company-profile`).set(as(c.staff.admin)).send({ ...FULL, companySize: null, establishedYear: null });
    expect(res.status).toBe(200);
    expect(res.body.data.profile.companySize).toBeUndefined();
    expect(res.body.data.profile.establishedYear).toBeUndefined();
    const stored = (await Organization.findById(c.orgId).lean())?.companyProfile;
    expect(stored?.companySize).toBeUndefined();
    expect(stored?.establishedYear).toBeUndefined();
    expect(stored).toMatchObject({ industry: 'Software', headquarters: 'Pune', website: FULL.website });
    const read = await api().get(`${c.base}/company-profile`).set(as(c.staff.recruiter));
    expect(read.body.data.profile).not.toHaveProperty('companySize');
    expect(read.body.data.profile).not.toHaveProperty('establishedYear');
  });

  it('[TC-QA5A-EMP-031] QA-BL-280: website, careersUrl, linkedinUrl and hiringEmail sent as \'\' are cleared; invalid values, null and non-strings are still refused', async () => {
    const c = await companyWithStaff();
    expect((await api().put(`${c.base}/company-profile`).set(as(c.staff.owner)).send(FULL)).status).toBe(200);
    const res = await api().put(`${c.base}/company-profile`).set(as(c.staff.owner)).send({ ...FULL, website: '', careersUrl: '', linkedinUrl: '', hiringEmail: '' });
    expect(res.status).toBe(200);
    const stored = (await Organization.findById(c.orgId).lean())?.companyProfile;
    for (const field of ['website', 'careersUrl', 'linkedinUrl', 'hiringEmail'] as const) expect(stored?.[field]).toBeUndefined();
    expect(stored).toMatchObject({ industry: 'Software', companySize: '51-200', establishedYear: 2010 });

    const invalid: Array<[string, unknown]> = [
      ['website', 'not a url'],
      ['website', null],
      ['careersUrl', 42],
      ['linkedinUrl', 'linkedin'],
      ['hiringEmail', 'not-an-email'],
      ['hiringEmail', null],
      ['companySize', ''],
      ['companySize', 'huge'],
      ['establishedYear', ''],
      ['establishedYear', 1700],
      ['establishedYear', new Date().getFullYear() + 1],
    ];
    for (const [field, value] of invalid) {
      const put = await api().put(`${c.base}/company-profile`).set(as(c.staff.owner)).send({ [field]: value });
      expect({ field, value, status: put.status }).toEqual({ field, value, status: 400 });
      expect(errorFields(put)).toContain(field);
    }
  });

  it('[TC-QA5A-EMP-032] clearing still requires organization:update (recruiter 403) and an archived company stays read-only', async () => {
    const c = await companyWithStaff();
    expect((await api().put(`${c.base}/company-profile`).set(as(c.staff.owner)).send(FULL)).status).toBe(200);
    expect((await api().put(`${c.base}/company-profile`).set(as(c.staff.recruiter)).send({ companySize: null })).status).toBe(403);
    await Organization.updateOne({ _id: c.organization._id }, { $set: { status: 'archived' } });
    const archived = await api().put(`${c.base}/company-profile`).set(as(c.staff.owner)).send({ companySize: null });
    expect([403, 409]).toContain(archived.status);
    expect((await Organization.findById(c.orgId).lean())?.companyProfile?.companySize).toBe('51-200');
  });
});

describe('QA-BL-283 other employer records name the acting member, never a raw membership id', () => {
  /** A member of ANOTHER organization, used to prove names are never resolved across tenants. */
  async function foreignMembership() {
    const other = await createOrganization({ name: 'QA5 Foreign Tenant' });
    const user = await createUser({ label: 'qa5-foreign', name: 'Foreign Tenant Actor' });
    const member = await addMember(other.organization, user, OrganizationMemberRole.ADMIN);
    return { user, member };
  }

  it('[TC-QA5A-EMP-060] source attributions carry recordedByName (create, list, by id); deleted -> "Deleted User"; foreign membership -> "Former member"; no actor email', async () => {
    const c = await companyWithStaff();
    const candidateId = await createCandidateViaApi(c);
    const url = `${c.base}/candidates/${candidateId}/source-attributions`;
    const created = await api().post(url).set(as(c.staff.recruiter)).send({ source: 'agency', agencyName: 'QA5 Agency' });
    expect(created.status).toBe(201);
    expect(created.body.data.attribution.recordedByName).toBe(c.staff.recruiter.user.name);

    const foreign = await foreignMembership();
    await EmployerCandidateSourceAttribution.create({
      organizationId: c.organization._id,
      candidateId: new Types.ObjectId(candidateId),
      source: EmployerCandidateSource.REFERRAL,
      recordedByMembershipId: foreign.member._id,
    });

    const list = await api().get(url).set(as(c.staff.owner));
    expect(list.status).toBe(200);
    const names = (list.body.data.attributions as Array<{ source: string; recordedByName: string }>).map((a) => [a.source, a.recordedByName]);
    expect(names).toEqual(expect.arrayContaining([['agency', c.staff.recruiter.user.name], ['referral', 'Former member']]));
    const text = JSON.stringify(list.body);
    expect(text).not.toContain('Foreign Tenant Actor');
    expect(text).not.toContain(foreign.user.email);
    expect(text).not.toContain(c.staff.recruiter.user.email);

    await User.updateOne({ _id: c.staff.recruiter.user._id }, { $set: { isDeleted: true } });
    const byId = await api().get(`${url}/${created.body.data.attribution.id}`).set(as(c.staff.owner));
    expect(byId.status).toBe(200);
    expect(byId.body.data.attribution.recordedByName).toBe('Deleted User');
  });

  it('[TC-QA5A-EMP-061] the shortlist decision carries decidedByName from this organization only; a removed membership reads "Former member"', async () => {
    const c = await companyWithStaff();
    const jobId = await createJobViaApi(c);
    await setJobStatus(c, jobId, 'open');
    const candidateId = await createCandidateViaApi(c);
    const app = await api().post(`${c.base}/applications`).set(as(c.staff.recruiter)).send({ jobId, candidateId });
    expect(app.status).toBe(201);
    const applicationId = app.body.data.application.id as string;
    const decision = (decidedBy: Types.ObjectId) => ({
      organizationId: c.organization._id,
      jobId: new Types.ObjectId(jobId),
      applicationId: new Types.ObjectId(applicationId),
      candidateId: new Types.ObjectId(candidateId),
      screeningId: new Types.ObjectId(),
      screeningScoreId: new Types.ObjectId(),
      explainableScore: 81,
      decision: 'shortlisted',
      decidedByMembershipId: decidedBy,
      decidedAt: new Date(),
      createdAt: new Date(),
    });
    // Inserted directly: the decision row is what the read resolves; the screening chain is covered elsewhere.
    await EmployerCandidateShortlistDecision.collection.insertOne(decision(c.staff.admin.member._id as Types.ObjectId));
    const res = await api().get(`${c.base}/applications/${applicationId}/shortlist`).set(as(c.staff.recruiter));
    expect(res.status).toBe(200);
    const body = res.body.data.decision ?? res.body.data.shortlist ?? res.body.data;
    expect(body.decidedByName).toBe(c.staff.admin.user.name);
    expect(JSON.stringify(res.body)).not.toContain(c.staff.admin.user.email);

    await OrganizationMember.deleteOne({ _id: c.staff.admin.member._id });
    const after = await api().get(`${c.base}/applications/${applicationId}/shortlist`).set(as(c.staff.recruiter));
    const afterBody = after.body.data.decision ?? after.body.data.shortlist ?? after.body.data;
    expect(afterBody.decidedByName).toBe('Former member');
    expect(JSON.stringify(after.body)).not.toContain(c.staff.admin.user.name);
  });

  it('[TC-QA5A-EMP-062] the finalized JD intelligence snapshot carries finalizedByName; a foreign membership never resolves across tenants', async () => {
    const c = await companyWithStaff();
    const jobId = await createJobViaApi(c);
    const jd = await api().post(`${c.base}/jobs/${jobId}/jd`).set(as(c.staff.owner)).send({ rawText: JD_TEXT, sourceType: 'pasted' });
    expect(jd.status).toBe(201);
    const jdSourceId = jd.body.data.source.id as string;
    const snapshot = (finalizedBy: Types.ObjectId) => ({
      organizationId: c.organization._id,
      jobId: new Types.ObjectId(jobId),
      jdSourceId: new Types.ObjectId(jdSourceId),
      jdVersion: 1,
      analysisId: new Types.ObjectId(),
      skillsId: new Types.ObjectId(),
      competenciesId: new Types.ObjectId(),
      snapshot: { role: { title: 'QA' }, skills: [], competencies: [], metadata: { sourceVersion: 1, skillCount: 0, competencyCount: 0, totalCompetencyWeight: 0 } },
      finalizedByMembershipId: finalizedBy,
      finalizedAt: new Date(),
      createdAt: new Date(),
    });
    // Inserted directly: the snapshot row is what the read resolves; the AI-backed finalize chain is covered in jobDescriptions.api.
    await EmployerJobIntelligenceSnapshot.collection.insertOne(snapshot(c.staff.recruiter.member._id as Types.ObjectId));
    const res = await api().get(`${c.base}/jobs/${jobId}/jd/intelligence`).set(as(c.staff.member));
    expect(res.status).toBe(200);
    expect(res.body.data.snapshot.finalizedByName).toBe(c.staff.recruiter.user.name);

    const foreign = await foreignMembership();
    await EmployerJobIntelligenceSnapshot.updateOne({ jdSourceId: new Types.ObjectId(jdSourceId) }, { $set: { finalizedByMembershipId: foreign.member._id } });
    const perVersion = await api().get(`${c.base}/jobs/${jobId}/jd/${jdSourceId}/intelligence`).set(as(c.staff.member));
    expect(perVersion.status).toBe(200);
    const detail = perVersion.body.data.snapshot ?? perVersion.body.data.intelligence ?? perVersion.body.data;
    expect(detail.finalizedByName).toBe('Former member');
    expect(JSON.stringify(perVersion.body)).not.toContain('Foreign Tenant Actor');
  });
});
