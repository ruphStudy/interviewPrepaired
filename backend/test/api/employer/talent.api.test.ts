/**
 * Talent intelligence read models (M10) over real HTTP + DB — QA Phase 2, group F.
 * Candidate talent profile, cross-assessment intelligence, skill memory / evolution, organization skill map,
 * skill search and the talent-intelligence dashboard. These are deterministic (no AI). With no completed
 * assessments the evidence-bearing sections are empty; deep evidence aggregation needs finalized hiring
 * assessments (group G/H flows) and is reported as uncovered here.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { api } from '../helpers/app';
import EmployerUnifiedTalentProfile from '../../../src/models/EmployerUnifiedTalentProfile.model';
import EmployerCrossAssessmentTalentIntelligence from '../../../src/models/EmployerCrossAssessmentTalentIntelligence.model';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { companyWithStaff, setOrgStatus, as, createCandidateViaApi, CompanyContext } from './fixtures';

let ctx: CompanyContext;
let other: CompanyContext;
beforeAll(async () => {
  ctx = await companyWithStaff();
  other = await companyWithStaff();
});

describe('Candidate talent profile and cross-assessment intelligence', () => {
  it('[TC-TAL-001] GET never auto-builds; recruiter builds the profile, it is persisted and reflects the candidate; rebuilding refreshes rather than duplicates', async () => {
    const id = await createCandidateViaApi(ctx, { firstName: 'Tara', lastName: 'Lent' });
    const before = await api().get(`${ctx.base}/candidates/${id}/talent-profile`).set(as(ctx.staff.owner));
    expect(before.status).toBe(200);
    expect(before.body.data).toEqual({ built: false });
    expect(await EmployerUnifiedTalentProfile.countDocuments({ candidateId: id })).toBe(0);

    const built = await api().post(`${ctx.base}/candidates/${id}/talent-profile/build`).set(as(ctx.staff.recruiter));
    expect(built.status).toBe(200);
    expect(built.body.data).toMatchObject({
      built: true,
      profileVersion: 'unified-talent-profile-v1',
      identity: { candidateId: id, displayName: 'Tara Lent' },
      applicationSummary: { totalApplications: 0 },
      skills: [],
      competencies: [],
    });
    expect(await EmployerUnifiedTalentProfile.countDocuments({ candidateId: id })).toBe(1);

    await api().put(`${ctx.base}/candidates/${id}`).set(as(ctx.staff.owner)).send({ lastName: 'Renamed' }).expect(200);
    const rebuilt = await api().post(`${ctx.base}/candidates/${id}/talent-profile/build`).set(as(ctx.staff.owner));
    expect(rebuilt.body.data.identity.displayName).toBe('Tara Renamed');
    expect(await EmployerUnifiedTalentProfile.countDocuments({ candidateId: id })).toBe(1);
    const read = await api().get(`${ctx.base}/candidates/${id}/talent-profile`).set(as(ctx.staff.owner));
    expect(read.body.data.identity.displayName).toBe('Tara Renamed');
  });

  it('[TC-TAL-002] cross-assessment intelligence: not built until requested; build persists one row with empty signals for a candidate without assessments', async () => {
    const id = await createCandidateViaApi(ctx);
    expect((await api().get(`${ctx.base}/candidates/${id}/cross-assessment-intelligence`).set(as(ctx.staff.owner))).body.data).toEqual({ built: false });
    const built = await api().post(`${ctx.base}/candidates/${id}/cross-assessment-intelligence/build`).set(as(ctx.staff.recruiter));
    expect(built.status).toBe(200);
    expect(built.body.data).toMatchObject({
      built: true,
      intelligenceVersion: 'cross-assessment-talent-v1',
      sourceCoverage: { totalSourceTypes: 0 },
      crossAssessmentSignals: { repeatedStrengths: [], repeatedEvidenceGaps: [], mixedEvidence: [] },
    });
    await api().post(`${ctx.base}/candidates/${id}/cross-assessment-intelligence/build`).set(as(ctx.staff.recruiter)).expect(200);
    expect(await EmployerCrossAssessmentTalentIntelligence.countDocuments({ candidateId: id })).toBe(1);
    expect((await api().get(`${ctx.base}/candidates/${id}/cross-assessment-intelligence`).set(as(ctx.staff.recruiter))).body.data.built).toBe(true);
  });

  it('[TC-TAL-003] skill memory refresh with no evidence stays empty; skill evolution refuses to build before memory exists (409)', async () => {
    const id = await createCandidateViaApi(ctx);
    const mem = await api().post(`${ctx.base}/candidates/${id}/skill-memory/refresh`).set(as(ctx.staff.recruiter));
    expect(mem.status).toBe(200);
    expect(mem.body.data).toMatchObject({ built: false, summary: { skillCount: 0, totalObservations: 0 }, skills: [] });
    const evo = await api().post(`${ctx.base}/candidates/${id}/skill-evolution/refresh`).set(as(ctx.staff.recruiter));
    expect({ status: evo.status, message: evo.body.message }).toEqual({ status: 409, message: 'Skill memory has not been built for this candidate yet. Build skill memory first.' });
    expect((await api().get(`${ctx.base}/candidates/${id}/skill-memory`).set(as(ctx.staff.owner))).body.data.built).toBe(false);
    expect((await api().get(`${ctx.base}/candidates/${id}/skill-evolution`).set(as(ctx.staff.owner))).body.data.built).toBe(false);
  });

  it('[TC-TAL-004] member cannot build anything (403) or read cross-assessment intelligence (analytics:view)', async () => {
    const id = await createCandidateViaApi(ctx);
    for (const path of ['talent-profile/build', 'cross-assessment-intelligence/build', 'skill-memory/refresh', 'skill-evolution/refresh']) {
      const res = await api().post(`${ctx.base}/candidates/${id}/${path}`).set(as(ctx.staff.member));
      expect({ path, status: res.status }).toEqual({ path, status: 403 });
    }
    expect((await api().get(`${ctx.base}/candidates/${id}/cross-assessment-intelligence`).set(as(ctx.staff.member))).status).toBe(403);
    expect(await EmployerUnifiedTalentProfile.countDocuments({ candidateId: id })).toBe(0);
  });

  it('[TC-TAL-005] another company cannot build or read this candidate\'s talent artefacts (404) and nothing is written', async () => {
    const id = await createCandidateViaApi(ctx);
    await api().post(`${ctx.base}/candidates/${id}/talent-profile/build`).set(as(ctx.staff.owner)).expect(200);
    for (const [method, path] of [
      ['post', 'talent-profile/build'],
      ['get', 'talent-profile'],
      ['post', 'cross-assessment-intelligence/build'],
      ['get', 'cross-assessment-intelligence'],
      ['post', 'skill-memory/refresh'],
      ['get', 'skill-memory'],
      ['post', 'skill-evolution/refresh'],
      ['get', 'skill-evolution'],
    ] as const) {
      const res = await api()[method](`${other.base}/candidates/${id}/${path}`).set(as(other.staff.owner));
      expect({ path, method, status: res.status }).toEqual({ path, method, status: 404 });
      expect(JSON.stringify(res.body)).not.toContain('displayName');
    }
    expect(await EmployerUnifiedTalentProfile.countDocuments({ candidateId: id })).toBe(1);
    expect(await EmployerUnifiedTalentProfile.countDocuments({ organizationId: other.organization._id })).toBe(0);
  });

  it('[TC-TAL-006] suspended company: builds are 409, previously built profile still readable', async () => {
    const c = await companyWithStaff();
    const id = await createCandidateViaApi(c);
    await api().post(`${c.base}/candidates/${id}/talent-profile/build`).set(as(c.staff.owner)).expect(200);
    await setOrgStatus(c, OrganizationStatus.SUSPENDED);
    expect((await api().post(`${c.base}/candidates/${id}/talent-profile/build`).set(as(c.staff.owner))).status).toBe(409);
    expect((await api().post(`${c.base}/candidates/${id}/cross-assessment-intelligence/build`).set(as(c.staff.owner))).status).toBe(409);
    expect((await api().get(`${c.base}/candidates/${id}/talent-profile`).set(as(c.staff.owner))).body.data.built).toBe(true);
  });
});

describe('Organization talent views', () => {
  it('[TC-TAL-007] skill map is aggregate-only and empty without skill memory; requires analytics:view (member 403)', async () => {
    const res = await api().get(`${ctx.base}/talent/skill-map`).set(as(ctx.staff.recruiter));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ summary: { candidateCountWithSkillMemory: 0, uniqueSkillCount: 0, totalSkillObservations: 0 }, skills: [] });
    expect((await api().get(`${ctx.base}/talent/skill-map`).set(as(ctx.staff.member))).status).toBe(403);
    expect((await api().get(`${ctx.base}/talent/skill-map`).set(as(other.staff.owner))).status).toBe(403);
  });

  it('[TC-TAL-008] skill search validates its filters (400) and returns an empty, paginated result without evidence', async () => {
    const ok = await api().get(`${ctx.base}/talent/skill-search?search=node&page=1&limit=5`).set(as(ctx.staff.recruiter));
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ candidates: [], pagination: { page: 1, limit: 5, total: 0 } });
    for (const q of ['skillNodeIds=abc', 'skillNodeIds=,', 'classification=excellent', 'recencyBucket=ancient', 'minEvidenceStrength=101', 'limit=0', `search=${'x'.repeat(201)}`]) {
      const res = await api().get(`${ctx.base}/talent/skill-search?${q}`).set(as(ctx.staff.owner));
      expect({ q: q.slice(0, 30), status: res.status }).toEqual({ q: q.slice(0, 30), status: 400 });
    }
  });

  it('[TC-TAL-009] dashboard counts only this organization\'s candidates and built profiles, and needs analytics:view', async () => {
    const c = await companyWithStaff();
    const a = await createCandidateViaApi(c);
    await createCandidateViaApi(c);
    await createCandidateViaApi(other);
    await api().post(`${c.base}/candidates/${a}/talent-profile/build`).set(as(c.staff.owner)).expect(200);
    const res = await api().get(`${c.base}/talent-intelligence/dashboard`).set(as(c.staff.recruiter));
    expect(res.status).toBe(200);
    expect(res.body.data.overview).toMatchObject({ totalCandidates: 2, activeApplications: 0, completedAssessments: 0, talentProfilesBuilt: 1 });
    expect(res.body.data.dataQuality.talentProfileCoveragePercent).toBe(50);
    expect((await api().get(`${c.base}/talent-intelligence/dashboard`).set(as(c.staff.member))).status).toBe(403);
  });

  it('[TC-TAL-010] an institute organization cannot use the talent views (400 "not a company")', async () => {
    const inst = await companyWithStaff({ type: OrganizationType.INSTITUTE });
    for (const path of ['talent/skill-map', 'talent/skill-search', 'talent-intelligence/dashboard']) {
      const res = await api().get(`${inst.base}/${path}`).set(as(inst.staff.owner));
      expect({ path, status: res.status }).toEqual({ path, status: 400 });
    }
  });
});
