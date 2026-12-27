/**
 * QA Phase 2 (group H, M13) — outcome / quality analytics (32D):
 * deterministic, organization-level, post-hoc aggregation over job
 * applications and recorded hiring/employment outcomes. No AI involved.
 *
 * Hiring outcomes are persisted directly through the real model (the
 * hiring-outcome endpoints belong to another group); every count asserted
 * below is derived from those seeded rows.
 */
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { addMember, authHeader, createOrganization, createUserWithToken, tokenFor } from '../helpers/factories';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { EmployerJobApplicationStatus } from '../../../src/constants/employerJobApplication';
import { IOrganization } from '../../../src/models/Organization.model';
import { IOrganizationMember } from '../../../src/models/OrganizationMember.model';
import EmployerJobApplication from '../../../src/models/EmployerJobApplication.model';
import EmployerHiringOutcome, { IEmployerHiringOutcome } from '../../../src/models/EmployerHiringOutcome.model';
import EmployerOutcomeQualityAnalytics from '../../../src/models/EmployerOutcomeQualityAnalytics.model';
import { createHiringInterview, HiringInterviewFixture } from './fixtures';

const oq = (orgId: string) => `/api/v1/organizations/${orgId}/outcome-quality-analytics`;

let org: IOrganization;
let ownerMember: IOrganizationMember;
let ownerToken: string;
let recruiterToken: string;
let memberToken: string;
let otherOrg: IOrganization;
let otherOwnerMember: IOrganizationMember;
let otherOwnerToken: string;
let hired: HiringInterviewFixture;
let rejected: HiringInterviewFixture;
let pending: HiringInterviewFixture;

interface OutcomeSeed {
  hiringOutcome: 'hired' | 'rejected' | 'withdrawn' | 'no_decision';
  employmentOutcome?: { status: string; reviewWindow: string; performanceBand?: string; retentionStatus?: string };
}

async function recordOutcome(orgId: Types.ObjectId, fx: HiringInterviewFixture, seed: OutcomeSeed): Promise<void> {
  await EmployerHiringOutcome.create({
    organizationId: orgId,
    candidateId: new Types.ObjectId(fx.candidateId),
    applicationId: new Types.ObjectId(fx.applicationId),
    jobId: new Types.ObjectId(fx.jobId),
    outcomeVersion: 'qa-fixture',
    hiringOutcome: seed.hiringOutcome,
    source: 'manual',
    ...(seed.employmentOutcome ? { employmentOutcome: seed.employmentOutcome } : {}),
  } as unknown as Partial<IEmployerHiringOutcome>);
}

beforeAll(async () => {
  const a = await createOrganization({ type: OrganizationType.COMPANY });
  org = a.organization;
  ownerMember = a.ownerMember;
  ownerToken = await tokenFor(a.owner);
  const recruiter = await createUserWithToken({ label: 'oq-recruiter' });
  await addMember(org, recruiter.user, OrganizationMemberRole.RECRUITER);
  recruiterToken = recruiter.token;
  const member = await createUserWithToken({ label: 'oq-member' });
  await addMember(org, member.user, OrganizationMemberRole.MEMBER);
  memberToken = member.token;
  const b = await createOrganization({ type: OrganizationType.COMPANY });
  otherOrg = b.organization;
  otherOwnerMember = b.ownerMember;
  otherOwnerToken = await tokenFor(b.owner);
});

describe('Outcome quality analytics (32D)', () => {
  it('[TC-ANLT-001] before any build GET is { built: false } and building an empty organization yields all-zero counts', async () => {
    const before = await api().get(oq(org._id.toString())).set(authHeader(ownerToken)).expect(200);
    expect(before.body.data).toEqual({ built: false });
    const res = await api().post(`${oq(org._id.toString())}/build`).set(authHeader(ownerToken)).expect(200);
    expect(res.body.data).toMatchObject({
      built: true,
      hiringOutcomes: { totalRecorded: 0, hired: 0, rejected: 0, withdrawn: 0, noDecision: 0 },
      evidenceQuality: { totalCandidates: 0 },
      dataQuality: { outcomeCoveragePercent: 0, employmentOutcomeCoveragePercent: 0, assessmentEvidenceCoveragePercent: 0 },
    });
    expect(res.body.data.outcomeEvidenceMatrix).toEqual([]);
  });

  it('[TC-ANLT-002] member has neither interviews:manage nor analytics:view (403 build and GET); nothing written for org B', async () => {
    await api().post(`${oq(org._id.toString())}/build`).set(authHeader(memberToken)).expect(403);
    await api().get(oq(org._id.toString())).set(authHeader(memberToken)).expect(403);
    await api().get(oq(org._id.toString())).set(authHeader(otherOwnerToken)).expect(403);
    await api().post(`${oq(org._id.toString())}/build`).set(authHeader(otherOwnerToken)).expect(403);
    expect(await EmployerOutcomeQualityAnalytics.countDocuments({ organizationId: otherOrg._id })).toBe(0);
  });

  it('[TC-ANLT-003] recruiter rebuild counts the seeded outcomes exactly, ignores org B data and keeps one row per organization', async () => {
    hired = await createHiringInterview(org, ownerMember, { jobTitle: 'QA Backend Engineer' });
    rejected = await createHiringInterview(org, ownerMember, { jobTitle: 'QA Backend Engineer II' });
    pending = await createHiringInterview(org, ownerMember, { jobTitle: 'QA Data Engineer' });
    await EmployerJobApplication.updateOne({ _id: hired.applicationId }, { $set: { status: EmployerJobApplicationStatus.HIRED } });
    await recordOutcome(org._id, hired, {
      hiringOutcome: 'hired',
      employmentOutcome: { status: 'joined', reviewWindow: 'ninety_day', performanceBand: 'meets_expectations', retentionStatus: 'retained' },
    });
    await recordOutcome(org._id, rejected, { hiringOutcome: 'rejected' });
    // Org B noise that must never appear in org A's analytics.
    const foreign = await createHiringInterview(otherOrg, otherOwnerMember);
    await recordOutcome(otherOrg._id, foreign, { hiringOutcome: 'withdrawn' });

    const res = await api().post(`${oq(org._id.toString())}/build`).set(authHeader(recruiterToken)).expect(200);
    const data = res.body.data;
    expect(data.hiringOutcomes).toEqual({ totalRecorded: 2, hired: 1, rejected: 1, withdrawn: 0, noDecision: 0 });
    expect(data.employmentOutcomes).toEqual({ joined: 1, didNotJoin: 0, employed: 0, left: 0, unknown: 1 });
    expect(data.retention).toEqual({ retained: 1, exited: 0, unknown: 1 });
    expect(data.performance).toEqual({ belowExpectations: 0, meetsExpectations: 1, exceedsExpectations: 0, notRecorded: 1 });
    expect(data.reviewWindows).toEqual({ thirtyDay: 0, ninetyDay: 1, sixMonth: 0, twelveMonth: 0, notAvailable: 1 });
    expect(data.evidenceQuality.totalCandidates).toBe(3);
    // 2 of 3 applications have an outcome; the single hired application has an employment outcome.
    expect(data.dataQuality).toEqual({ outcomeCoveragePercent: 66.67, employmentOutcomeCoveragePercent: 100, assessmentEvidenceCoveragePercent: 0 });
    const matrix = [...data.outcomeEvidenceMatrix].sort((x: { hiringOutcome: string }, y: { hiringOutcome: string }) =>
      x.hiringOutcome.localeCompare(y.hiringOutcome)
    );
    expect(matrix).toEqual([
      { hiringOutcome: 'hired', applicationCount: 1, withStandardInterview: 0, withScenario: 0, withCoding: 0, withKnowledgeGrounding: 0 },
      { hiringOutcome: 'rejected', applicationCount: 1, withStandardInterview: 0, withScenario: 0, withCoding: 0, withKnowledgeGrounding: 0 },
    ]);
    expect(await EmployerOutcomeQualityAnalytics.countDocuments({ organizationId: org._id })).toBe(1);

    // The persisted snapshot is what GET returns (recruiter has analytics:view).
    const get = await api().get(oq(org._id.toString())).set(authHeader(recruiterToken)).expect(200);
    expect(get.body.data.hiringOutcomes).toEqual(data.hiringOutcomes);
    expect(get.body.data.dataQuality).toEqual(data.dataQuality);
  });

  it('[TC-ANLT-004] the snapshot is not live: a new outcome only appears after the next build', async () => {
    await recordOutcome(org._id, pending, { hiringOutcome: 'no_decision' });
    const stale = await api().get(oq(org._id.toString())).set(authHeader(ownerToken)).expect(200);
    expect(stale.body.data.hiringOutcomes.totalRecorded).toBe(2);
    await api().post(`${oq(org._id.toString())}/build`).set(authHeader(ownerToken)).expect(200);
    const fresh = await api().get(oq(org._id.toString())).set(authHeader(ownerToken)).expect(200);
    expect(fresh.body.data.hiringOutcomes).toEqual({ totalRecorded: 3, hired: 1, rejected: 1, withdrawn: 0, noDecision: 1 });
    expect(fresh.body.data.dataQuality.outcomeCoveragePercent).toBe(100);
    expect(await EmployerOutcomeQualityAnalytics.countDocuments({ organizationId: org._id })).toBe(1);
  });

  it('[TC-ANLT-005] jobId filter computes a job-scoped live view without persisting; unknown or foreign job is empty; malformed jobId is 400', async () => {
    const scoped = await api().get(oq(org._id.toString())).query({ jobId: hired.jobId }).set(authHeader(recruiterToken)).expect(200);
    expect(scoped.body.data).toMatchObject({
      built: true,
      jobId: hired.jobId,
      hiringOutcomes: { totalRecorded: 1, hired: 1, rejected: 0 },
      evidenceQuality: { totalCandidates: 1 },
      dataQuality: { outcomeCoveragePercent: 100, employmentOutcomeCoveragePercent: 100 },
    });
    const foreignJob = await createHiringInterview(otherOrg, otherOwnerMember, { jobTitle: 'QA Foreign Role' });
    const foreign = await api().get(oq(org._id.toString())).query({ jobId: foreignJob.jobId }).set(authHeader(ownerToken)).expect(200);
    expect(foreign.body.data.hiringOutcomes).toEqual({ totalRecorded: 0, hired: 0, rejected: 0, withdrawn: 0, noDecision: 0 });
    expect(foreign.body.data.evidenceQuality.totalCandidates).toBe(0);
    const unknown = await api().get(oq(org._id.toString())).query({ jobId: new Types.ObjectId().toString() }).set(authHeader(ownerToken)).expect(200);
    expect(unknown.body.data.outcomeEvidenceMatrix).toEqual([]);
    await api().get(oq(org._id.toString())).query({ jobId: 'not-an-id' }).set(authHeader(ownerToken)).expect(400);
    // The persisted org-wide snapshot is untouched by job-scoped reads.
    const row = await EmployerOutcomeQualityAnalytics.findOne({ organizationId: org._id }).lean();
    expect(row?.hiringOutcomes.totalRecorded).toBe(3);
  });

  it('[TC-ANLT-006] concurrent builds converge on a single analytics row', async () => {
    const results = await Promise.all(
      [ownerToken, recruiterToken, ownerToken].map((token) => api().post(`${oq(org._id.toString())}/build`).set(authHeader(token)))
    );
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await EmployerOutcomeQualityAnalytics.countDocuments({ organizationId: org._id })).toBe(1);
  });

  it('[TC-ANLT-007] suspended organization: build is blocked with 409 and writes nothing; GET still serves (read)', async () => {
    const s = await createOrganization({ type: OrganizationType.COMPANY, status: OrganizationStatus.SUSPENDED });
    const token = await tokenFor(s.owner);
    const res = await api().post(`${oq(s.organization._id.toString())}/build`).set(authHeader(token)).expect(409);
    expect(res.body.message).toBe('Organization is suspended');
    expect(await EmployerOutcomeQualityAnalytics.countDocuments({ organizationId: s.organization._id })).toBe(0);
    const get = await api().get(oq(s.organization._id.toString())).set(authHeader(token)).expect(200);
    expect(get.body.data).toEqual({ built: false });
  });

  it('[TC-ANLT-008] non-company organizations are rejected (400) and unauthenticated calls are 401', async () => {
    const inst = await createOrganization({ type: OrganizationType.INSTITUTE });
    const token = await tokenFor(inst.owner);
    const res = await api().post(`${oq(inst.organization._id.toString())}/build`).set(authHeader(token)).expect(400);
    expect(res.body.message).toBe('This organization is not a company');
    await api().get(oq(org._id.toString())).expect(401);
    await api().post(`${oq(org._id.toString())}/build`).expect(401);
  });
});
