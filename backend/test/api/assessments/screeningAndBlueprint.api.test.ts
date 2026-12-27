/**
 * Hiring assessment preparation (QA Phase 2, group G, module M11): candidate screening (AI), explainable score, gap
 * analysis, shortlist decision, interview blueprint (AI) and competency rubric — preconditions, idempotency,
 * concurrency, AI failure and recovery, AI usage/cost capture, history reads, roles and tenant isolation.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import {
  BLUEPRINT_REPLY,
  PROMPT,
  SCREENING_REPLY,
  aiCallsFor,
  createEmployer,
  createJob,
  installHappyFixtures,
  preparedApplication,
  seedFinalizedJd,
  shortlistWithBlueprint,
  staff,
  startHiringAIMock,
  Employer,
  PreparedApplication,
} from './fixtures';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { OrganizationType } from '../../../src/constants/organization';
import Organization from '../../../src/models/Organization.model';
import EmployerJobApplication from '../../../src/models/EmployerJobApplication.model';
import EmployerJobDescriptionSource from '../../../src/models/EmployerJobDescriptionSource.model';
import EmployerCandidateScreening from '../../../src/models/EmployerCandidateScreening.model';
import EmployerCandidateShortlistDecision from '../../../src/models/EmployerCandidateShortlistDecision.model';
import EmployerInterviewBlueprint from '../../../src/models/EmployerInterviewBlueprint.model';
import EmployerInterviewCompetencyRubric from '../../../src/models/EmployerInterviewCompetencyRubric.model';
import { createCandidate } from '../helpers/factories';
import { EmployerJobDescriptionSourceType } from '../../../src/constants/employerJobDescription';

let ai: Awaited<ReturnType<typeof startHiringAIMock>>;
let mail: EmailSink;
beforeAll(async () => {
  ai = await startHiringAIMock();
});
afterAll(async () => ai.restore());
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => {
  mail.restore();
  jest.restoreAllMocks();
  ai.mock.clearFixtures();
  installHappyFixtures(ai.mock);
});

const failStage = (stage: RegExp) => {
  ai.mock.clearFixtures();
  ai.mock.addFixture({ match: stage, status: 400, error: 'QA forced provider failure' });
  installHappyFixtures(ai.mock);
};

async function toScreening(employer: Employer): Promise<PreparedApplication> {
  const app = await preparedApplication(employer);
  await api().post(`${app.appBase}/status`).set(authHeader(employer.ownerToken)).send({ status: 'screening' });
  return app;
}

describe('M11 Screening (AI)', () => {
  it('[TC-ASMT-016] owner screens an application: completed row with the validated AI result and AI cost captured; the application itself is unchanged', async () => {
    const employer = await createEmployer();
    const app = await toScreening(employer);
    const res = await api().post(`${app.appBase}/screening`).set(authHeader(employer.ownerToken)).send({});
    expect(res.status).toBe(200);
    expect(res.body.data.screening).toMatchObject({
      status: 'completed',
      applicationId: app.applicationId,
      result: { overallScore: 78, recommendation: 'match', competencyMatch: SCREENING_REPLY.competencyMatch },
      aiUsage: { provider: 'openai', pricingStatus: 'calculated' },
    });
    expect(res.body.data.screening.aiUsage.totalTokens).toBeGreaterThan(0);
    expect(res.body.data.screening.aiUsage.totalCostUsd).toBeGreaterThan(0);
    expect((await EmployerJobApplication.findById(app.applicationId).lean())!.status).toBe('screening');
    const current = await api().get(`${app.appBase}/screening`).set(authHeader(employer.ownerToken));
    expect(current.body.data.screening.id).toBe(res.body.data.screening.id);
    const history = await api().get(`${app.appBase}/screenings`).set(authHeader(employer.ownerToken));
    expect(history.body.data.screenings.map((s: { id: string }) => s.id)).toEqual([res.body.data.screening.id]);
  });

  it('[TC-ASMT-017] screening is idempotent for the same JD/resume pair: a repeat returns the same row with no second AI call; hallucinated competency names are dropped', async () => {
    const employer = await createEmployer();
    const app = await toScreening(employer);
    ai.mock.clearFixtures();
    ai.mock.addFixture({ match: PROMPT.screening, content: { ...SCREENING_REPLY, competencyMatch: [...SCREENING_REPLY.competencyMatch, { competencyName: 'Telepathy', score: 99, evidence: [] }] } });
    const h = authHeader(employer.ownerToken);
    const before = aiCallsFor(ai.mock, PROMPT.screening);
    const first = await api().post(`${app.appBase}/screening`).set(h).send({});
    const second = await api().post(`${app.appBase}/screening`).set(h).send({});
    expect(second.body.data.screening.id).toBe(first.body.data.screening.id);
    expect(aiCallsFor(ai.mock, PROMPT.screening) - before).toBe(1);
    expect(first.body.data.screening.result.competencyMatch.map((c: { competencyName: string }) => c.competencyName)).toEqual(['API Design', 'Data Modelling', 'Team Communication']);
    expect(await EmployerCandidateScreening.countDocuments({ applicationId: app.applicationId })).toBe(1);
  });

  it('[TC-ASMT-018] AI failure during screening is a safe 502 (no provider detail), leaves a FAILED row, and a retry revives the same row to COMPLETED', async () => {
    const employer = await createEmployer();
    const app = await toScreening(employer);
    const h = authHeader(employer.ownerToken);
    failStage(PROMPT.screening);
    const failed = await api().post(`${app.appBase}/screening`).set(h).send({});
    expect(failed.status).toBe(502);
    expect(failed.body.message).toBe('Failed to screen application');
    expect(JSON.stringify(failed.body)).not.toContain('QA forced provider failure');
    const row = await EmployerCandidateScreening.findOne({ applicationId: app.applicationId }).lean();
    expect(row).toMatchObject({ status: 'failed', errorMessage: 'Failed to screen this application. Please try again.' });

    // A structurally invalid reply (no recommendation) also fails closed.
    ai.mock.clearFixtures();
    ai.mock.addFixture({ match: PROMPT.screening, content: { overallScore: 50 } });
    expect((await api().post(`${app.appBase}/screening`).set(h).send({})).status).toBe(502);

    ai.mock.clearFixtures();
    installHappyFixtures(ai.mock);
    const retry = await api().post(`${app.appBase}/screening`).set(h).send({});
    expect(retry.status).toBe(200);
    expect(retry.body.data.screening).toMatchObject({ id: String(row!._id), status: 'completed' });
    expect(await EmployerCandidateScreening.countDocuments({ applicationId: app.applicationId })).toBe(1);
  });

  it('[TC-ASMT-019] screening preconditions: no finalized JD → 409, no analyzed resume → 409, archived application → 409; reads return null', async () => {
    const employer = await createEmployer();
    const h = authHeader(employer.ownerToken);
    const app = await toScreening(employer);
    await EmployerJobDescriptionSource.create({ organizationId: employer.organization._id, jobId: app.jobId, rawText: 'A newer JD version that was never finalized, long enough for validation.', sourceType: EmployerJobDescriptionSourceType.PASTED, version: 2, isCurrent: true, createdByMembershipId: employer.ownerMember._id });
    const noJd = await api().post(`${app.appBase}/screening`).set(h).send({});
    expect(noJd.status).toBe(409);
    expect(noJd.body.message).toBe('Finalize JD Intelligence before screening.');
    expect((await api().get(`${app.appBase}/screening`).set(h)).body.data.screening).toBeNull();

    const jobId = await createJob(employer, 'QA No Resume Role');
    await seedFinalizedJd(employer.organization, jobId, employer.ownerMember);
    const candidate = await createCandidate(employer.organization, employer.ownerMember);
    const created = await api().post(`${employer.base}/applications`).set(h).send({ jobId: jobId.toString(), candidateId: candidate._id.toString() });
    const noResume = await api().post(`${employer.base}/applications/${created.body.data.application.id}/screening`).set(h).send({});
    expect(noResume.status).toBe(409);
    expect(noResume.body.message).toBe('Analyze the candidate resume before screening.');

    const archived = await preparedApplication(employer);
    await api().post(`${archived.appBase}/status`).set(h).send({ status: 'archived' });
    expect((await api().post(`${archived.appBase}/screening`).set(h).send({})).body.message).toBe('This application is archived — screening is disabled');
    expect(await EmployerCandidateScreening.countDocuments({ applicationId: { $in: [app.applicationId, archived.applicationId] } })).toBe(0);
  });
});

describe('M11 Explainable score, gaps and shortlist', () => {
  it('[TC-ASMT-020] score is the fixed weighted formula over the JD weights; gaps are deterministic; both are readable by screening id and idempotent', async () => {
    const employer = await createEmployer();
    const app = await toScreening(employer);
    const h = authHeader(employer.ownerToken);
    expect((await api().post(`${app.appBase}/screening/score`).set(h).send({})).body.message).toBe('No screening found for this application. Screen this application first.');
    const screening = (await api().post(`${app.appBase}/screening`).set(h).send({})).body.data.screening;
    const score = await api().post(`${app.appBase}/screening/score`).set(h).send({});
    expect(score.status).toBe(200);
    // competencies: 82*40 + 70*35 + 75*25 = 7605 / 100 = 76.05
    expect(score.body.data.score.score.components.competencies.score).toBe(76.05);
    expect(score.body.data.score.score.competencyBreakdown.map((c: { name: string; jdWeight: number }) => [c.name, c.jdWeight])).toEqual([
      ['API Design', 40],
      ['Data Modelling', 35],
      ['Team Communication', 25],
    ]);
    const again = await api().post(`${app.appBase}/screening/score`).set(h).send({});
    expect(again.body.data.score.id).toBe(score.body.data.score.id);
    expect((await api().get(`${app.appBase}/screenings/${screening.id}/score`).set(h)).body.data.score.id).toBe(score.body.data.score.id);

    const gaps = await api().post(`${app.appBase}/screening/gaps`).set(h).send({});
    expect(gaps.status).toBe(200);
    expect((await api().post(`${app.appBase}/screening/gaps`).set(h).send({})).body.data.gap.id).toBe(gaps.body.data.gap.id);
    expect((await api().get(`${app.appBase}/screening/gaps`).set(h)).body.data.gap.id).toBe(gaps.body.data.gap.id);
    expect((await api().get(`${app.appBase}/screenings/${screening.id}/gaps`).set(h)).body.data.gap.id).toBe(gaps.body.data.gap.id);
    expect((await api().get(`${app.appBase}/screenings/${new Types.ObjectId()}/score`).set(h)).status).toBe(404);
    expect((await api().get(`${app.appBase}/screenings/not-an-id/gaps`).set(h)).status).toBe(400);
  });

  it('[TC-ASMT-021] shortlist: refused from applied, refused without a score, succeeds from screening with an audit decision, and a repeat returns the same decision', async () => {
    const employer = await createEmployer();
    const h = authHeader(employer.ownerToken);
    const applied = await preparedApplication(employer);
    expect((await api().post(`${applied.appBase}/shortlist`).set(h).send({})).body.message).toBe('Move application to screening first');

    const app = await toScreening(employer);
    await api().post(`${app.appBase}/screening`).set(h).send({});
    expect((await api().post(`${app.appBase}/shortlist`).set(h).send({})).body.message).toBe('An explainable score is required before shortlisting');
    await api().post(`${app.appBase}/screening/score`).set(h).send({});
    const decision = await api().post(`${app.appBase}/shortlist`).set(h).send({});
    expect(decision.status).toBe(200);
    expect((await EmployerJobApplication.findById(app.applicationId).lean())!.status).toBe('shortlisted');
    const repeat = await api().post(`${app.appBase}/shortlist`).set(h).send({});
    expect(repeat.body.data.decision.id).toBe(decision.body.data.decision.id);
    expect(await EmployerCandidateShortlistDecision.countDocuments({ applicationId: app.applicationId })).toBe(1);
    expect((await api().get(`${app.appBase}/shortlist`).set(h)).body.data.decision.id).toBe(decision.body.data.decision.id);
  });
});

describe('M11 Interview blueprint (AI) and competency rubric', () => {
  async function shortlisted(employer: Employer): Promise<PreparedApplication> {
    const app = await toScreening(employer);
    const h = authHeader(employer.ownerToken);
    for (const step of ['screening', 'screening/score', 'screening/gaps', 'shortlist']) await api().post(`${app.appBase}/${step}`).set(h).send({});
    return app;
  }

  it('[TC-ASMT-022] blueprint: only for shortlisted applications; generated once from the validated AI plan with critical-competency coverage; repeat calls reuse it without AI', async () => {
    const employer = await createEmployer();
    const h = authHeader(employer.ownerToken);
    const notShortlisted = await toScreening(employer);
    expect((await api().post(`${notShortlisted.appBase}/interview-blueprint`).set(h).send({})).body.message).toBe('Shortlist this candidate before generating an interview blueprint');

    const app = await shortlisted(employer);
    const before = aiCallsFor(ai.mock, PROMPT.blueprint);
    const res = await api().post(`${app.appBase}/interview-blueprint`).set(h).send({});
    expect(res.status).toBe(200);
    expect(res.body.data.blueprint).toMatchObject({ status: 'completed', blueprint: { title: BLUEPRINT_REPLY.title, metadata: { totalSections: 2, totalPlannedQuestions: 3 } } });
    const covered = new Set(res.body.data.blueprint.blueprint.sections.flatMap((s: { competencies: string[] }) => s.competencies));
    expect(covered.has('API Design') && covered.has('Data Modelling')).toBe(true);
    expect(res.body.data.blueprint.aiUsage.totalTokens).toBeGreaterThan(0);
    expect((await api().post(`${app.appBase}/interview-blueprint`).set(h).send({})).body.data.blueprint.id).toBe(res.body.data.blueprint.id);
    expect(aiCallsFor(ai.mock, PROMPT.blueprint) - before).toBe(1);
    expect((await api().get(`${app.appBase}/interview-blueprints`).set(h)).body.data.blueprints).toHaveLength(1);
  });

  it('[TC-ASMT-023] blueprint AI failure and too-few-sections replies are safe 502s with a FAILED row, and a retry revives the same row', async () => {
    const employer = await createEmployer();
    const h = authHeader(employer.ownerToken);
    const app = await shortlisted(employer);
    failStage(PROMPT.blueprint);
    const failed = await api().post(`${app.appBase}/interview-blueprint`).set(h).send({});
    expect(failed.status).toBe(502);
    expect(failed.body.message).toBe('Failed to generate interview blueprint');
    expect(JSON.stringify(failed.body)).not.toContain('QA forced');

    ai.mock.clearFixtures();
    ai.mock.addFixture({ match: PROMPT.blueprint, content: { ...BLUEPRINT_REPLY, sections: [BLUEPRINT_REPLY.sections[0]] } });
    expect((await api().post(`${app.appBase}/interview-blueprint`).set(h).send({})).status).toBe(502);
    const row = await EmployerInterviewBlueprint.findOne({ applicationId: app.applicationId }).lean();
    expect(row).toMatchObject({ status: 'failed' });
    expect(row!.blueprint).toBeUndefined();
    expect((await api().get(`${app.appBase}/interview-blueprint`).set(h)).body.data.blueprint.status).toBe('failed');
    expect((await api().post(`${app.appBase}/interview-blueprint/rubric`).set(h).send({})).status).toBe(409);

    ai.mock.clearFixtures();
    installHappyFixtures(ai.mock);
    const retry = await api().post(`${app.appBase}/interview-blueprint`).set(h).send({});
    expect(retry.body.data.blueprint).toMatchObject({ id: String(row!._id), status: 'completed' });
    expect(await EmployerInterviewBlueprint.countDocuments({ applicationId: app.applicationId })).toBe(1);
  });

  it('[TC-ASMT-024] three parallel blueprint requests make one AI call and one row', async () => {
    const employer = await createEmployer();
    const h = authHeader(employer.ownerToken);
    const app = await shortlisted(employer);
    const before = aiCallsFor(ai.mock, PROMPT.blueprint);
    const results = await Promise.all([0, 1, 2].map(() => api().post(`${app.appBase}/interview-blueprint`).set(h).send({})));
    expect(results.filter((r) => r.status === 200)).not.toHaveLength(0);
    for (const r of results.filter((x) => x.status !== 200)) {
      expect({ status: r.status, message: r.body.message }).toEqual({ status: 409, message: 'Interview blueprint is already being generated for this application' });
    }
    expect(aiCallsFor(ai.mock, PROMPT.blueprint) - before).toBe(1);
    expect(await EmployerInterviewBlueprint.countDocuments({ applicationId: app.applicationId })).toBe(1);
  });

  it('[TC-ASMT-025] rubric: deterministic from the blueprint + JD weights, idempotent, readable by blueprint id; unknown blueprint id is 404', async () => {
    const employer = await createEmployer();
    const h = authHeader(employer.ownerToken);
    const app = await preparedApplication(employer);
    expect((await api().get(`${app.appBase}/interview-blueprint/rubric`).set(h)).body.data.rubric).toBeNull();
    await shortlistWithBlueprint(employer, app);
    const rubric = await api().get(`${app.appBase}/interview-blueprint/rubric`).set(h);
    expect(rubric.body.data.rubric.rubric.competencies.map((c: { competencyName: string; jdWeight: number }) => [c.competencyName, c.jdWeight])).toEqual([
      ['API Design', 40],
      ['Data Modelling', 35],
      ['Team Communication', 25],
    ]);
    expect(rubric.body.data.rubric.rubric.coverage).toMatchObject({ criticalCovered: 2, criticalTotal: 2, coveragePercent: 100 });
    const again = await api().post(`${app.appBase}/interview-blueprint/rubric`).set(h).send({});
    expect(again.body.data.rubric.id).toBe(rubric.body.data.rubric.id);
    expect(await EmployerInterviewCompetencyRubric.countDocuments({ applicationId: app.applicationId })).toBe(1);
    const blueprintId = rubric.body.data.rubric.blueprintId;
    expect((await api().get(`${app.appBase}/interview-blueprints/${blueprintId}/rubric`).set(h)).body.data.rubric.id).toBe(rubric.body.data.rubric.id);
    expect((await api().get(`${app.appBase}/interview-blueprints/${new Types.ObjectId()}/rubric`).set(h)).status).toBe(404);
  });
});

describe('M11 Assessment preparation — roles, tenants, organization type', () => {
  it('[TC-ASMT-026] a recruiter drives the whole preparation; a member can neither read any artifact (QA-BL-006: candidates:view required) nor run any generation step (403, no AI call)', async () => {
    const employer = await createEmployer();
    const recruiter = await staff(employer, OrganizationMemberRole.RECRUITER);
    const member = await staff(employer, OrganizationMemberRole.MEMBER);
    const app = await preparedApplication(employer, { token: recruiter.token });
    await shortlistWithBlueprint(employer, app, recruiter.token);
    const m = authHeader(member.token);
    for (const path of ['screening', 'screenings', 'screening/score', 'screening/gaps', 'shortlist', 'interview-blueprint', 'interview-blueprints', 'interview-blueprint/rubric']) {
      // Phase 2D / QA-BL-006: was 200 for a plain member; candidate-derived reads now need candidates:view.
      expect({ path, status: (await api().get(`${app.appBase}/${path}`).set(m)).status }).toEqual({ path, status: 403 });
      expect({ path, status: (await api().get(`${app.appBase}/${path}`).set(authHeader(recruiter.token))).status }).toEqual({ path, status: 200 });
    }
    const calls = ai.mock.calls.length;
    for (const path of ['screening', 'screening/score', 'screening/gaps', 'shortlist', 'interview-blueprint', 'interview-blueprint/rubric']) {
      expect({ path, status: (await api().post(`${app.appBase}/${path}`).set(m).send({})).status }).toEqual({ path, status: 403 });
    }
    expect(ai.mock.calls.length).toBe(calls);
  });

  it('[TC-ASMT-027] another employer cannot screen or read org A\'s application (404 through its own URL) and no AI runs on its behalf', async () => {
    const a = await createEmployer('QA Tenant A');
    const b = await createEmployer('QA Tenant B');
    const appA = await toScreening(a);
    const viaB = `${b.base}/applications/${appA.applicationId}`;
    const hb = authHeader(b.ownerToken);
    const calls = ai.mock.calls.length;
    for (const path of ['screening', 'interview-blueprint', 'shortlist']) {
      expect({ path, status: (await api().post(`${viaB}/${path}`).set(hb).send({})).status }).toEqual({ path, status: 404 });
      expect({ path, status: (await api().get(`${viaB}/${path}`).set(hb)).status }).toEqual({ path, status: 404 });
    }
    expect(ai.mock.calls.length).toBe(calls);
    expect(await EmployerCandidateScreening.countDocuments({ applicationId: appA.applicationId })).toBe(0);
  });

  it('[TC-ASMT-028] screening, blueprint and invitation APIs refuse an institute organization (400)', async () => {
    const employer = await createEmployer();
    const app = await toScreening(employer);
    await Organization.updateOne({ _id: employer.organization._id }, { $set: { type: OrganizationType.INSTITUTE } });
    const h = authHeader(employer.ownerToken);
    for (const path of ['screening', 'interview-blueprint', 'interview-invitation']) {
      const res = await api().post(`${app.appBase}/${path}`).set(h).send({});
      expect({ path, status: res.status, message: res.body.message }).toEqual({ path, status: 400, message: 'This organization is not a company' });
    }
  });
});
