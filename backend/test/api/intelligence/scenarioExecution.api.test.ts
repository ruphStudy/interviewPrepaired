/**
 * QA Phase 2 (group H, M12) — staff-facing scenario execution artifacts:
 * AI scenario question plan (28B), employer read of the candidate scenario
 * session (28D), per-step response evaluation (28C) and the deterministic
 * scenario report (28E).
 *
 * The candidate side of the scenario session is the public token flow
 * (group G); here the session row it would leave behind is persisted
 * directly through the real model. AI calls are stubbed at the OpenAI SDK
 * client inside the real OpenAIService; unstubbed calls reach the run-wide
 * local mock (`{"mock":true}`), which exercises structurally invalid output.
 * Runs under the real global per-IP limiter (not bypassed).
 */
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { addMember, authHeader, createOrganization, createUserWithToken, tokenFor } from '../helpers/factories';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { OrganizationType } from '../../../src/constants/organization';
import { IOrganization } from '../../../src/models/Organization.model';
import { IOrganizationMember } from '../../../src/models/OrganizationMember.model';
import EmployerInterviewScenarioQuestionSet from '../../../src/models/EmployerInterviewScenarioQuestionSet.model';
import EmployerInterviewScenarioSession from '../../../src/models/EmployerInterviewScenarioSession.model';
import EmployerInterviewScenarioResponseEvaluation from '../../../src/models/EmployerInterviewScenarioResponseEvaluation.model';
import EmployerInterviewScenarioReport from '../../../src/models/EmployerInterviewScenarioReport.model';
import { aiRepliesOnceWith, COMPETENCIES, createHiringInterview, HiringInterviewFixture } from './fixtures';

const scn = (orgId: string, interviewId: string) => `/api/v1/organizations/${orgId}/interviews/${interviewId}/scenarios`;

let org: IOrganization;
let ownerMember: IOrganizationMember;
let ownerToken: string;
let recruiterToken: string;
let memberToken: string;
let otherOrg: IOrganization;
let otherOwnerToken: string;

const scenarioBody = {
  title: 'Queue backlog incident',
  description: 'A message queue backlog is growing during peak traffic.',
  category: 'incident',
  difficulty: 'medium',
  context: { situation: 'Backlog doubled in 10 minutes', candidateRole: 'On-call engineer' },
  targetCompetencies: [COMPETENCIES[0], COMPETENCIES[2]],
  objectives: ['Stabilize throughput'],
};

const planReply = {
  questions: [
    { sequence: 1, type: 'opening', questionText: 'What do you check first?', targetCompetencies: ['Debugging'], evidenceExpected: ['Metrics first'], difficulty: 'easy' },
    { sequence: 2, type: 'probe', questionText: 'How do you size the consumers?', targetCompetencies: ['System Design', 'Mind Reading'], evidenceExpected: [], difficulty: 'medium' },
    { sequence: 3, type: 'complication', questionText: 'Traffic doubles again. What now?', targetCompetencies: ['System Design'], evidenceExpected: [], difficulty: 'hard', scenarioUpdate: 'Traffic doubles.' },
    { sequence: 4, type: 'decision', questionText: 'what do you check first?', targetCompetencies: ['Debugging'], evidenceExpected: [], difficulty: 'easy' },
    { sequence: 5, type: 'opinion', questionText: 'Invalid type is dropped.', targetCompetencies: ['Debugging'], evidenceExpected: [], difficulty: 'easy' },
  ],
};

const evaluationReply = (debuggingState: string) => ({
  competencyEvidence: [
    { competencyName: 'Debugging', evidenceState: debuggingState, evidence: ['Checked lag metrics'], missingEvidence: [] },
    { competencyName: 'Telepathy', evidenceState: 'strong', evidence: ['dropped'], missingEvidence: [] },
  ],
  responseAssessment: { relevance: 'strong', reasoningQuality: 'sufficient', decisionClarity: 'limited', constraintAwareness: 'sufficient' },
  evidenceSummary: 'Starts from metrics.',
  followUpUseful: true,
  followUpReason: 'Probe consumer scaling.',
});

beforeAll(async () => {
  const a = await createOrganization({ type: OrganizationType.COMPANY });
  org = a.organization;
  ownerMember = a.ownerMember;
  ownerToken = await tokenFor(a.owner);
  const recruiter = await createUserWithToken({ label: 'scnx-recruiter' });
  await addMember(org, recruiter.user, OrganizationMemberRole.RECRUITER);
  recruiterToken = recruiter.token;
  const member = await createUserWithToken({ label: 'scnx-member' });
  await addMember(org, member.user, OrganizationMemberRole.MEMBER);
  memberToken = member.token;
  const b = await createOrganization({ type: OrganizationType.COMPANY });
  otherOrg = b.organization;
  otherOwnerToken = await tokenFor(b.owner);
});

afterEach(() => {
  jest.restoreAllMocks();
});

async function readyScenario(): Promise<{ fx: HiringInterviewFixture; scenarioId: string; base: string }> {
  const fx = await createHiringInterview(org, ownerMember);
  const base = scn(org._id.toString(), fx.interviewId);
  const created = await api().post(base).set(authHeader(ownerToken)).send(scenarioBody).expect(201);
  const scenarioId = created.body.data.id;
  await api().patch(`${base}/${scenarioId}`).set(authHeader(ownerToken)).send({ status: 'ready' }).expect(200);
  return { fx, scenarioId, base };
}

async function withPlan(): Promise<{ fx: HiringInterviewFixture; scenarioId: string; base: string }> {
  const ctx = await readyScenario();
  aiRepliesOnceWith(planReply);
  await api().post(`${ctx.base}/${ctx.scenarioId}/questions/generate`).set(authHeader(ownerToken)).expect(200);
  return ctx;
}

async function seedSession(
  fx: HiringInterviewFixture,
  scenarioId: string,
  status: 'in_progress' | 'completed',
  answeredSequences: number[]
): Promise<void> {
  const set = await EmployerInterviewScenarioQuestionSet.findOne({ scenarioId, status: 'completed' }).lean();
  if (!set) throw new Error('fixture: scenario question plan missing');
  const planQuestions = set.questions ?? [];
  const startedAt = new Date(Date.now() - 600_000);
  await EmployerInterviewScenarioSession.create({
    organizationId: org._id,
    applicationId: new Types.ObjectId(fx.applicationId),
    interviewId: fx.interview._id,
    scenarioId: new Types.ObjectId(scenarioId),
    questionSetId: set._id,
    sessionVersion: 'qa-fixture',
    status,
    currentSequence: answeredSequences.length,
    responses: answeredSequences.map((sequence) => ({
      questionSequence: sequence,
      questionTextSnapshot: planQuestions.find((q) => q.sequence === sequence)?.questionText ?? '',
      answerText: `QA scenario answer for step ${sequence}: check consumer lag, then scale.`,
      answeredAt: new Date(),
      durationSeconds: 60,
    })),
    startedAt,
    ...(status === 'completed' ? { completedAt: new Date(startedAt.getTime() + 300_000) } : {}),
  });
}

describe('Scenario question plan (28B)', () => {
  it('[TC-SCN-101] a draft scenario cannot get a question plan (409) and nothing is written', async () => {
    const fx = await createHiringInterview(org, ownerMember);
    const base = scn(org._id.toString(), fx.interviewId);
    const created = await api().post(base).set(authHeader(ownerToken)).send(scenarioBody).expect(201);
    const res = await api().post(`${base}/${created.body.data.id}/questions/generate`).set(authHeader(ownerToken)).expect(409);
    expect(res.body.message).toBe('Scenario must be marked ready before generating questions.');
    expect(await EmployerInterviewScenarioQuestionSet.countDocuments({ scenarioId: created.body.data.id })).toBe(0);
  });

  it('[TC-SCN-102] generation keeps only valid, non-duplicate questions, strips unknown competencies and renumbers sequences', async () => {
    const { scenarioId, base } = await readyScenario();
    const spy = aiRepliesOnceWith(planReply);
    const res = await api().post(`${base}/${scenarioId}/questions/generate`).set(authHeader(recruiterToken)).expect(200);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(res.body.data.generated).toBe(true);
    const questions = res.body.data.questions;
    expect(questions.map((q: { sequence: number }) => q.sequence)).toEqual([1, 2, 3]);
    expect(questions.map((q: { type: string }) => q.type)).toEqual(['opening', 'probe', 'complication']);
    expect(questions[1].targetCompetencies).toEqual(['System Design']);
    expect(questions[2].scenarioUpdate).toBe('Traffic doubles.');
    expect(res.body.data.summary).toEqual({ questionCount: 3, competencyCount: 2 });
    const row = await EmployerInterviewScenarioQuestionSet.findOne({ scenarioId }).lean();
    expect(row?.status).toBe('completed');
    const get = await api().get(`${base}/${scenarioId}/questions`).set(authHeader(memberToken)).expect(200);
    expect(get.body.data.questions).toHaveLength(3);
    // Idempotent: a second generate returns the stored plan without another AI call.
    await api().post(`${base}/${scenarioId}/questions/generate`).set(authHeader(ownerToken)).expect(200);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('[TC-SCN-103] invalid AI output is a 502 leaving a failed plan; GET before any plan is { generated: false }; retry completes', async () => {
    const { scenarioId, base } = await readyScenario();
    const before = await api().get(`${base}/${scenarioId}/questions`).set(authHeader(memberToken)).expect(200);
    expect(before.body.data).toEqual({ generated: false });
    const bad = await api().post(`${base}/${scenarioId}/questions/generate`).set(authHeader(ownerToken)).expect(502);
    expect(bad.body.message).toBe('Scenario questions were structurally invalid');
    expect((await EmployerInterviewScenarioQuestionSet.findOne({ scenarioId }).lean())?.status).toBe('failed');
    aiRepliesOnceWith({ questions: planReply.questions.slice(0, 2) });
    const tooFew = await api().post(`${base}/${scenarioId}/questions/generate`).set(authHeader(ownerToken)).expect(502);
    expect(tooFew.body.message).toBe('Scenario questions were incomplete');
    aiRepliesOnceWith(planReply);
    await api().post(`${base}/${scenarioId}/questions/generate`).set(authHeader(ownerToken)).expect(200);
    expect(await EmployerInterviewScenarioQuestionSet.countDocuments({ scenarioId })).toBe(1);
    expect((await EmployerInterviewScenarioQuestionSet.findOne({ scenarioId }).lean())?.status).toBe('completed');
  });

  it('[TC-SCN-104] member cannot generate (403); org B gets 404 for org A scenario ids through its own path', async () => {
    const { fx, scenarioId, base } = await readyScenario();
    await api().post(`${base}/${scenarioId}/questions/generate`).set(authHeader(memberToken)).expect(403);
    const foreign = scn(otherOrg._id.toString(), fx.interviewId);
    await api().post(`${foreign}/${scenarioId}/questions/generate`).set(authHeader(otherOwnerToken)).expect(404);
    await api().get(`${foreign}/${scenarioId}/questions`).set(authHeader(otherOwnerToken)).expect(404);
    await api().get(`${foreign}/${scenarioId}/session`).set(authHeader(otherOwnerToken)).expect(404);
    await api().get(`${foreign}/${scenarioId}/report`).set(authHeader(otherOwnerToken)).expect(404);
    expect(await EmployerInterviewScenarioQuestionSet.countDocuments({ scenarioId })).toBe(0);
  });
});

describe('Scenario session, response evaluation and report (28C-28E)', () => {
  it('[TC-SCN-105] session detail before the candidate starts is not_started with the plan size; after seeding it mirrors the responses', async () => {
    const { fx, scenarioId, base } = await withPlan();
    // QA-BL-006 (Phase 2D policy): candidate interview data needs candidates:view; a plain member is refused.
    await api().get(`${base}/${scenarioId}/session`).set(authHeader(memberToken)).expect(403);
    const before = await api().get(`${base}/${scenarioId}/session`).set(authHeader(recruiterToken)).expect(200);
    expect(before.body.data).toEqual({ started: false, status: 'not_started', progress: { current: 0, total: 3 }, responses: [] });
    await seedSession(fx, scenarioId, 'in_progress', [1]);
    // QA-BL-006 (Phase 2D policy): candidate interview data needs candidates:view; a plain member is refused.
    await api().get(`${base}/${scenarioId}/session`).set(authHeader(memberToken)).expect(403);
    const after = await api().get(`${base}/${scenarioId}/session`).set(authHeader(recruiterToken)).expect(200);
    expect(after.body.data).toMatchObject({ started: true, status: 'in_progress', progress: { current: 1, total: 3 } });
    expect(after.body.data.responses).toHaveLength(1);
    expect(after.body.data.responses[0]).toMatchObject({ questionSequence: 1, questionTextSnapshot: 'What do you check first?' });
  });

  it('[TC-SCN-106] evaluation preconditions: no plan 409, unknown step 404, unanswered step 409, sequence 0 is 400', async () => {
    const noPlan = await readyScenario();
    const r1 = await api().post(`${noPlan.base}/${noPlan.scenarioId}/responses/1/evaluate`).set(authHeader(ownerToken)).expect(409);
    expect(r1.body.message).toBe('Scenario question plan is not ready.');
    const { fx, scenarioId, base } = await withPlan();
    await seedSession(fx, scenarioId, 'in_progress', [1]);
    const r2 = await api().post(`${base}/${scenarioId}/responses/9/evaluate`).set(authHeader(ownerToken)).expect(404);
    expect(r2.body.message).toBe('Scenario question not found');
    const r3 = await api().post(`${base}/${scenarioId}/responses/2/evaluate`).set(authHeader(ownerToken)).expect(409);
    expect(r3.body.message).toBe('No response has been submitted for this scenario step yet.');
    await api().post(`${base}/${scenarioId}/responses/0/evaluate`).set(authHeader(ownerToken)).expect(400);
    expect(await EmployerInterviewScenarioResponseEvaluation.countDocuments({ scenarioId })).toBe(0);
  });

  it('[TC-SCN-107] evaluation success: one entry per targeted competency (missing ones not_observed, unknown dropped); repeat does not re-call AI', async () => {
    const { fx, scenarioId, base } = await withPlan();
    await seedSession(fx, scenarioId, 'in_progress', [1]);
    const spy = aiRepliesOnceWith(evaluationReply('sufficient'));
    const callsBefore = spy.mock.calls.length;
    const res = await api().post(`${base}/${scenarioId}/responses/1/evaluate`).set(authHeader(recruiterToken)).expect(200);
    expect(spy.mock.calls.length - callsBefore).toBe(1);
    expect(res.body.data).toMatchObject({
      evaluated: true,
      responseAssessment: { relevance: 'strong', reasoningQuality: 'sufficient', decisionClarity: 'limited', constraintAwareness: 'sufficient' },
      followUpUseful: true,
    });
    expect(res.body.data.competencyEvidence).toEqual([{ competencyName: 'Debugging', evidenceState: 'sufficient', evidence: ['Checked lag metrics'], missingEvidence: [] }]);
    await api().post(`${base}/${scenarioId}/responses/1/evaluate`).set(authHeader(ownerToken)).expect(200);
    expect(spy.mock.calls.length - callsBefore).toBe(1);
    // QA-BL-006 (Phase 2D policy): candidate interview data needs candidates:view; a plain member is refused.
    await api().get(`${base}/${scenarioId}/responses/1/evaluate`).set(authHeader(memberToken)).expect(403);
    const get = await api().get(`${base}/${scenarioId}/responses/1/evaluate`).set(authHeader(recruiterToken)).expect(200);
    expect(get.body.data.evaluated).toBe(true);
    expect(await EmployerInterviewScenarioResponseEvaluation.countDocuments({ scenarioId })).toBe(1);
  });

  it('[TC-SCN-108] invalid evaluation output is a 502 with a failed row; member cannot evaluate (403)', async () => {
    const { fx, scenarioId, base } = await withPlan();
    await seedSession(fx, scenarioId, 'in_progress', [1]);
    await api().post(`${base}/${scenarioId}/responses/1/evaluate`).set(authHeader(memberToken)).expect(403);
    const res = await api().post(`${base}/${scenarioId}/responses/1/evaluate`).set(authHeader(ownerToken)).expect(502);
    expect(res.body.message).toBe('Scenario response evaluation was structurally invalid');
    expect((await EmployerInterviewScenarioResponseEvaluation.findOne({ scenarioId }).lean())?.status).toBe('failed');
  });

  it('[TC-SCN-109] report build refuses an unfinished session (409 not started, 409 not completed) and writes nothing', async () => {
    const { fx, scenarioId, base } = await withPlan();
    const r1 = await api().post(`${base}/${scenarioId}/report/build`).set(authHeader(ownerToken)).expect(409);
    expect(r1.body.message).toBe('Scenario session does not exist yet.');
    await seedSession(fx, scenarioId, 'in_progress', [1]);
    const r2 = await api().post(`${base}/${scenarioId}/report/build`).set(authHeader(ownerToken)).expect(409);
    expect(r2.body.message).toBe('Scenario session is not completed yet.');
    expect(await EmployerInterviewScenarioReport.countDocuments({ scenarioId })).toBe(0);
    // QA-BL-006 (Phase 2D policy): candidate interview data needs candidates:view; a plain member is refused.
    await api().get(`${base}/${scenarioId}/report`).set(authHeader(memberToken)).expect(403);
    const get = await api().get(`${base}/${scenarioId}/report`).set(authHeader(recruiterToken)).expect(200);
    expect(get.body.data.built).toBe(false);
  });

  it('[TC-SCN-110] workflow: owner plans, candidate session completes, recruiter evaluates, report totals equal the evaluations', async () => {
    const { fx, scenarioId, base } = await withPlan();
    await seedSession(fx, scenarioId, 'completed', [1, 2, 3]);
    aiRepliesOnceWith(evaluationReply('strong'));
    await api().post(`${base}/${scenarioId}/responses/1/evaluate`).set(authHeader(recruiterToken)).expect(200);
    aiRepliesOnceWith(evaluationReply('partial'));
    await api().post(`${base}/${scenarioId}/responses/2/evaluate`).set(authHeader(recruiterToken)).expect(200);
    const res = await api().post(`${base}/${scenarioId}/report/build`).set(authHeader(recruiterToken)).expect(200);
    const data = res.body.data;
    expect(data.execution).toEqual({ totalSteps: 3, answeredSteps: 3, evaluatedSteps: 2, durationSeconds: 300, completed: true });
    expect(data.scenarioSnapshot).toMatchObject({ title: 'Queue backlog incident', targetCompetencies: ['System Design', 'Debugging'] });
    const debugging = data.competencyEvidence.find((c: { competencyName: string }) => c.competencyName === 'Debugging');
    // Evidence is counted per step against that step's own target competencies:
    // step 1 targets Debugging, step 2 targets System Design only (the AI's
    // Debugging entry for step 2 is outside that step's targets and is dropped).
    expect(debugging).toMatchObject({ evaluatedStepCount: 1, states: { strong: 1, sufficient: 0, partial: 0, insufficient: 0, notObserved: 0 }, overallEvidenceState: 'strong' });
    const design = data.competencyEvidence.find((c: { competencyName: string }) => c.competencyName === 'System Design');
    expect(design).toMatchObject({ evaluatedStepCount: 1, states: { strong: 0, notObserved: 1 }, overallEvidenceState: 'not_observed' });
    expect(data.responseSignals.relevance).toEqual({ strong: 2, sufficient: 0, limited: 0, insufficient: 0 });
    expect(data.followUp).toEqual({ usefulCount: 2, notUsefulCount: 0, reasons: ['Probe consumer scaling.'] });
    expect(data.coverage).toEqual({ targetCompetencyCount: 2, observedCompetencyCount: 1, missingCompetencyCount: 1, coveragePercent: 50 });
    // Rebuild upserts; member (reports:view) can read; member cannot build.
    await api().post(`${base}/${scenarioId}/report/build`).set(authHeader(ownerToken)).expect(200);
    expect(await EmployerInterviewScenarioReport.countDocuments({ scenarioId })).toBe(1);
    // QA-BL-006 (Phase 2D policy): candidate interview data needs candidates:view; a plain member is refused.
    await api().get(`${base}/${scenarioId}/report`).set(authHeader(memberToken)).expect(403);
    const read = await api().get(`${base}/${scenarioId}/report`).set(authHeader(recruiterToken)).expect(200);
    expect(read.body.data.execution.evaluatedSteps).toBe(2);
    await api().post(`${base}/${scenarioId}/report/build`).set(authHeader(memberToken)).expect(403);
    const row = await EmployerInterviewScenarioReport.findOne({ scenarioId }).lean();
    expect(row?.applicationId.toString()).toBe(fx.applicationId);
  });
});
