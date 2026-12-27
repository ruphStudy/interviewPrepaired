/**
 * QA Phase 2 (group H, M12/M13) — employer hiring-interview intelligence: interview graph (27A), live competency coverage (27C), adaptive routing (27D) and graph analytics (27E).
 *
 * Deterministic builds are asserted against the seeded interview state and
 * the persisted artifact rows. AI-backed generators are driven through the
 * OpenAI SDK client held by the real OpenAIService (provider boundary);
 * anything not stubbed falls through to the run-wide local OpenAI mock.
 * Embeddings always come from the local mock. Kept under the real global
 * per-IP limiter (100 requests per window): the limiter is NOT bypassed.
 */
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { addMember, authHeader, createOrganization, createUserWithToken, tokenFor } from '../helpers/factories';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { OrganizationType } from '../../../src/constants/organization';
import { IOrganization } from '../../../src/models/Organization.model';
import { IOrganizationMember } from '../../../src/models/OrganizationMember.model';
import Interview from '../../../src/models/interview.model';
import EmployerInterviewGraph from '../../../src/models/EmployerInterviewGraph.model';
import EmployerInterviewCompetencyCoverage from '../../../src/models/EmployerInterviewCompetencyCoverage.model';
import EmployerInterviewAdaptiveRoute from '../../../src/models/EmployerInterviewAdaptiveRoute.model';
import EmployerInterviewGraphAnalytics from '../../../src/models/EmployerInterviewGraphAnalytics.model';
import { EmployerInterviewBlueprintStatus } from '../../../src/constants/employerInterviewBlueprint';
import {
  COMPETENCIES,
  createHiringInterview,
  createPracticeInterviewInOrg,
  HiringInterviewFixture,
  HiringInterviewOptions,
} from './fixtures';

const iv = (orgId: string, interviewId: string) => `/api/v1/organizations/${orgId}/interviews/${interviewId}`;

let org: IOrganization;
let ownerMember: IOrganizationMember;
let ownerToken: string;
let recruiterToken: string;
let memberToken: string;
let otherOrg: IOrganization;
let otherOwnerToken: string;

const orgId = () => org._id.toString();
const hiring = (options: HiringInterviewOptions = {}) => createHiringInterview(org, ownerMember, options);

beforeAll(async () => {
  const a = await createOrganization({ type: OrganizationType.COMPANY });
  org = a.organization;
  ownerMember = a.ownerMember;
  ownerToken = await tokenFor(a.owner);
  const recruiter = await createUserWithToken({ label: 'oiv-recruiter' });
  await addMember(org, recruiter.user, OrganizationMemberRole.RECRUITER);
  recruiterToken = recruiter.token;
  const member = await createUserWithToken({ label: 'oiv-member' });
  await addMember(org, member.user, OrganizationMemberRole.MEMBER);
  memberToken = member.token;

  const b = await createOrganization({ type: OrganizationType.COMPANY });
  otherOrg = b.organization;
  otherOwnerToken = await tokenFor(b.owner);
});

afterEach(() => {
  jest.restoreAllMocks();
});

async function buildGraph(fx: HiringInterviewFixture): Promise<void> {
  await api().post(`${iv(orgId(), fx.interviewId)}/graph/build`).set(authHeader(ownerToken)).expect(200);
}

async function setQuestion(fx: HiringInterviewFixture, index: number, fields: Record<string, unknown>): Promise<void> {
  const set: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) set[`questions.${index}.${k}`] = v;
  await Interview.updateOne({ _id: fx.interview._id }, { $set: set });
}

const evaluation = (score: number) => ({
  overallScore: 6,
  hiringRubricScore: score,
  strengths: [],
  weaknesses: [],
  hiringCompetencyScores: [],
});

describe('Interview graph (27A)', () => {
  it('[TC-OIV-001] owner builds the graph: one node per rubric competency and per question, symmetric coverage edges, persisted once', async () => {
    const fx = await hiring();
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/graph/build`).set(authHeader(ownerToken)).expect(200);
    const data = res.body.data;
    expect(data.summary).toEqual({ competencyNodeCount: 3, questionNodeCount: 3, edgeCount: 6, coveredCompetencyCount: 3 });
    expect(data.uncoveredCompetencies).toEqual([]);
    expect(data.nodes.filter((n: { type: string }) => n.type === 'competency').map((n: { competencyName: string }) => n.competencyName)).toEqual([...COMPETENCIES]);
    expect(data.edges).toContainEqual(
      expect.objectContaining({ fromNodeId: 'competency:system-design', toNodeId: 'question:0', type: 'competency_to_question' })
    );
    expect(data.edges).toContainEqual(
      expect.objectContaining({ fromNodeId: 'question:0', toNodeId: 'competency:system-design', type: 'question_to_competency' })
    );
    const row = await EmployerInterviewGraph.findOne({ interviewId: fx.interview._id }).lean();
    expect(row?.organizationId.toString()).toBe(orgId());
    expect(row?.blueprintId.toString()).toBe(fx.blueprintId);
    expect(row?.rubricId.toString()).toBe(fx.rubricId);
  });

  it('[TC-OIV-002] GET graph is read-only: { built: false } before a build, the stored graph after; a plain member is refused (QA-BL-006: candidates:view)', async () => {
    const fx = await hiring();
    // QA-BL-006 (Phase 2D policy): candidate interview data needs candidates:view; a plain member is refused.
    await api().get(`${iv(orgId(), fx.interviewId)}/graph`).set(authHeader(memberToken)).expect(403);
    const before = await api().get(`${iv(orgId(), fx.interviewId)}/graph`).set(authHeader(recruiterToken)).expect(200);
    expect(before.body.data).toEqual({ built: false });
    expect(await EmployerInterviewGraph.countDocuments({ interviewId: fx.interview._id })).toBe(0);
    await buildGraph(fx);
    // QA-BL-006 (Phase 2D policy): candidate interview data needs candidates:view; a plain member is refused.
    await api().get(`${iv(orgId(), fx.interviewId)}/graph`).set(authHeader(memberToken)).expect(403);
    const after = await api().get(`${iv(orgId(), fx.interviewId)}/graph`).set(authHeader(recruiterToken)).expect(200);
    expect(after.body.data).toMatchObject({ built: true, graphVersion: 'interview-graph-v1', summary: { questionNodeCount: 3 } });
  });

  it('[TC-OIV-003] member cannot build (403, nothing written); recruiter (interviews:manage) can', async () => {
    const fx = await hiring();
    await api().post(`${iv(orgId(), fx.interviewId)}/graph/build`).set(authHeader(memberToken)).expect(403);
    expect(await EmployerInterviewGraph.countDocuments({ interviewId: fx.interview._id })).toBe(0);
    await api().post(`${iv(orgId(), fx.interviewId)}/graph/build`).set(authHeader(recruiterToken)).expect(200);
    expect(await EmployerInterviewGraph.countDocuments({ interviewId: fx.interview._id })).toBe(1);
  });

  it('[TC-OIV-004] rebuilds (sequential and concurrent) upsert the same row and reflect new questions', async () => {
    const fx = await hiring();
    await buildGraph(fx);
    const first = await EmployerInterviewGraph.findOne({ interviewId: fx.interview._id }).lean();
    await Interview.updateOne(
      { _id: fx.interview._id },
      { $push: { questions: { questionText: 'QA hiring question number 4: explain a trade-off.', competencyNames: ['Communication'] } } }
    );
    const results = await Promise.all([
      api().post(`${iv(orgId(), fx.interviewId)}/graph/build`).set(authHeader(ownerToken)),
      api().post(`${iv(orgId(), fx.interviewId)}/graph/build`).set(authHeader(ownerToken)),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    const rows = await EmployerInterviewGraph.find({ interviewId: fx.interview._id }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]._id.toString()).toBe(first?._id.toString());
    expect(rows[0].summary.questionNodeCount).toBe(4);
  });

  it('[TC-OIV-005] graph build refuses an incomplete chain with 409 and writes nothing', async () => {
    const notReady = await hiring({ blueprintStatus: EmployerInterviewBlueprintStatus.PROCESSING });
    const r1 = await api().post(`${iv(orgId(), notReady.interviewId)}/graph/build`).set(authHeader(ownerToken)).expect(409);
    expect(r1.body.message).toBe('Interview blueprint is not ready');
    const noRubric = await hiring({ withoutRubric: true });
    const r2 = await api().post(`${iv(orgId(), noRubric.interviewId)}/graph/build`).set(authHeader(ownerToken)).expect(409);
    expect(r2.body.message).toBe('Interview evaluation rubric is not ready');
    const pending = await hiring();
    await Interview.updateOne({ _id: pending.interview._id }, { $set: { questionMaterializationStatus: 'pending' } });
    const r3 = await api().post(`${iv(orgId(), pending.interviewId)}/graph/build`).set(authHeader(ownerToken)).expect(409);
    expect(r3.body.message).toBe('Interview questions have not been materialized yet.');
    const unlinked = await hiring({ unlinked: true });
    await api().post(`${iv(orgId(), unlinked.interviewId)}/graph/build`).set(authHeader(ownerToken)).expect(409);
    expect(
      await EmployerInterviewGraph.countDocuments({
        interviewId: { $in: [notReady, noRubric, pending, unlinked].map((f) => f.interview._id) },
      })
    ).toBe(0);
  });

  it('[TC-OIV-006] a question naming a non-rubric competency gets no edge and that rubric competency is reported uncovered', async () => {
    const fx = await hiring();
    await setQuestion(fx, 2, { competencyNames: ['Telepathy'] });
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/graph/build`).set(authHeader(ownerToken)).expect(200);
    expect(res.body.data.summary).toEqual({ competencyNodeCount: 3, questionNodeCount: 3, edgeCount: 4, coveredCompetencyCount: 2 });
    expect(res.body.data.uncoveredCompetencies).toEqual(['Debugging']);
    expect(res.body.data.nodes.some((n: { competencyName?: string }) => n.competencyName === 'Telepathy')).toBe(false);
  });

  it('[TC-OIV-007] cross-tenant: org B gets 403 on org A paths and 404 for org A interview ids on its own paths', async () => {
    const fx = await hiring();
    await buildGraph(fx);
    await api().get(`${iv(orgId(), fx.interviewId)}/graph`).set(authHeader(otherOwnerToken)).expect(403);
    await api().get(`${iv(otherOrg._id.toString(), fx.interviewId)}/graph`).set(authHeader(otherOwnerToken)).expect(404);
    await api().post(`${iv(otherOrg._id.toString(), fx.interviewId)}/graph/build`).set(authHeader(otherOwnerToken)).expect(404);
    await api().get(`${iv(otherOrg._id.toString(), fx.interviewId)}/competency-coverage`).set(authHeader(otherOwnerToken)).expect(404);
    await api().get(`${iv(otherOrg._id.toString(), fx.interviewId)}/adaptive-routes`).set(authHeader(otherOwnerToken)).expect(404);
    await api().get(`${iv(otherOrg._id.toString(), fx.interviewId)}/knowledge-config`).set(authHeader(otherOwnerToken)).expect(404);
    expect(await EmployerInterviewGraph.countDocuments({ organizationId: otherOrg._id })).toBe(0);
  });

  it('[TC-OIV-008] malformed ids are 400 and practice (non-hiring) interviews are 404 on every intelligence read', async () => {
    await api().get(`${iv(orgId(), 'nope')}/graph`).set(authHeader(ownerToken)).expect(400);
    await api().get(`${iv(orgId(), new Types.ObjectId().toString())}/questions/abc/reasoning-signals`).set(authHeader(ownerToken)).expect(400);
    await api().get(`${iv(orgId(), new Types.ObjectId().toString())}/questions/-1/follow-up-route`).set(authHeader(ownerToken)).expect(400);
    const practice = await createPracticeInterviewInOrg(org, new Types.ObjectId());
    const pid = practice._id.toString();
    for (const path of ['graph', 'competency-coverage', 'adaptive-routes', 'consistency', 'claim-verification', 'reasoning-confidence-aggregate', 'knowledge-config']) {
      const res = await api().get(`${iv(orgId(), pid)}/${path}`).set(authHeader(ownerToken));
      expect({ path, status: res.status }).toEqual({ path, status: 404 });
    }
  });
});

describe('Competency coverage (27C)', () => {
  it('[TC-OIV-009] coverage build before the graph is 409 and GET reports { built: false }', async () => {
    const fx = await hiring();
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/competency-coverage/build`).set(authHeader(ownerToken)).expect(409);
    expect(res.body.message).toBe('Interview graph has not been built yet. Build the interview graph first.');
    // QA-BL-006 (Phase 2D policy): candidate interview data needs candidates:view; a plain member is refused.
    await api().get(`${iv(orgId(), fx.interviewId)}/competency-coverage`).set(authHeader(memberToken)).expect(403);
    const get = await api().get(`${iv(orgId(), fx.interviewId)}/competency-coverage`).set(authHeader(recruiterToken)).expect(200);
    expect(get.body.data).toEqual({ built: false });
  });

  it('[TC-OIV-010] coverage states and totals match the seeded answers/evaluations (covered/partial/not_started)', async () => {
    const fx = await hiring();
    await buildGraph(fx);
    await setQuestion(fx, 0, { answerText: 'Answer zero with detail.', evaluation: evaluation(4) });
    await setQuestion(fx, 1, { answerText: 'Answer one with detail.' });
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/competency-coverage/build`).set(authHeader(recruiterToken)).expect(200);
    const byName = new Map(res.body.data.competencies.map((c: { competencyName: string }) => [c.competencyName, c]));
    expect(byName.get('System Design')).toMatchObject({ evidenceState: 'covered', questionIndexes: [0], answeredQuestionIndexes: [0], evaluatedQuestionIndexes: [0] });
    expect(byName.get('Communication')).toMatchObject({ evidenceState: 'partial', answeredQuestionCount: 1, evaluatedQuestionCount: 0 });
    expect(byName.get('Debugging')).toMatchObject({ evidenceState: 'not_started', plannedQuestionCount: 1, answeredQuestionCount: 0 });
    expect(res.body.data.summary).toEqual({
      competencyCount: 3,
      coveredCount: 1,
      partialCount: 1,
      notStartedCount: 1,
      totalQuestionCount: 3,
      answeredQuestionCount: 2,
      evaluatedQuestionCount: 1,
      coveragePercent: 33.33,
    });
    const rows = await EmployerInterviewCompetencyCoverage.find({ interviewId: fx.interview._id }).lean();
    expect(rows).toHaveLength(1);
    await api().post(`${iv(orgId(), fx.interviewId)}/competency-coverage/build`).set(authHeader(memberToken)).expect(403);
  });
});

describe('Adaptive routing (27D)', () => {
  it('[TC-OIV-011] adaptive routing before a graph exists is 409 and writes no route', async () => {
    const fx = await hiring();
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/adaptive-route`).set(authHeader(ownerToken)).send({}).expect(409);
    expect(res.body.message).toBe('Interview graph has not been built yet. Build the interview graph first.');
    expect(await EmployerInterviewAdaptiveRoute.countDocuments({ interviewId: fx.interview._id })).toBe(0);
  });

  it('[TC-OIV-012] selects the lowest-index question covering a not-started competency; the same state is idempotent', async () => {
    const fx = await hiring();
    await buildGraph(fx);
    const first = await api().post(`${iv(orgId(), fx.interviewId)}/adaptive-route`).set(authHeader(recruiterToken)).send({}).expect(200);
    expect(first.body.data).toMatchObject({ decision: 'select_question', reasonType: 'uncovered_competency', selectedQuestionIndex: 0, selectedCompetencyNames: ['System Design'] });
    expect(first.body.data.consideredQuestions).toHaveLength(3);
    const again = await api().post(`${iv(orgId(), fx.interviewId)}/adaptive-route`).set(authHeader(recruiterToken)).send({}).expect(200);
    expect(again.body.data.id).toBe(first.body.data.id);
    // QA-BL-006 (Phase 2D policy): candidate interview data needs candidates:view; a plain member is refused.
    await api().get(`${iv(orgId(), fx.interviewId)}/adaptive-routes`).set(authHeader(memberToken)).expect(403);
    const history = await api().get(`${iv(orgId(), fx.interviewId)}/adaptive-routes`).set(authHeader(recruiterToken)).expect(200);
    expect(history.body.data.routes.map((r: { id: string }) => r.id)).toEqual([first.body.data.id]);
  });

  it('[TC-OIV-013] concurrent routing at the same state yields exactly one route row', async () => {
    const fx = await hiring();
    await buildGraph(fx);
    const results = await Promise.all([
      api().post(`${iv(orgId(), fx.interviewId)}/adaptive-route`).set(authHeader(ownerToken)).send({}),
      api().post(`${iv(orgId(), fx.interviewId)}/adaptive-route`).set(authHeader(ownerToken)).send({}),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(results[0].body.data.id).toBe(results[1].body.data.id);
    expect(await EmployerInterviewAdaptiveRoute.countDocuments({ interviewId: fx.interview._id })).toBe(1);
  });

  it('[TC-OIV-014] an answered-but-unevaluated source question yields wait_for_evaluation; progress creates a new step', async () => {
    const fx = await hiring();
    await buildGraph(fx);
    await setQuestion(fx, 0, { answerText: 'An answer to question zero.' });
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/adaptive-route`).set(authHeader(ownerToken)).send({ sourceQuestionIndex: 0 }).expect(200);
    expect(res.body.data).toMatchObject({ decision: 'wait_for_evaluation', sourceQuestionIndex: 0, selectedCompetencyNames: [] });
    expect(res.body.data.selectedQuestionIndex).toBeUndefined();
    await setQuestion(fx, 0, { evaluation: evaluation(3) });
    const next = await api().post(`${iv(orgId(), fx.interviewId)}/adaptive-route`).set(authHeader(ownerToken)).send({ sourceQuestionIndex: 0 }).expect(200);
    expect(next.body.data.decision).toBe('select_question');
    expect(next.body.data.id).not.toBe(res.body.data.id);
    expect(await EmployerInterviewAdaptiveRoute.countDocuments({ interviewId: fx.interview._id })).toBe(2);
  });

  it('[TC-OIV-015] a strong source score (>=4) progresses difficulty: the harder remaining question wins', async () => {
    const fx = await hiring();
    for (let i = 0; i < 3; i += 1) await setQuestion(fx, i, { competencyNames: ['System Design'] });
    await setQuestion(fx, 0, { answerText: 'Strong answer.', evaluation: evaluation(5), difficulty: 'medium' });
    await setQuestion(fx, 1, { difficulty: 'medium' });
    await setQuestion(fx, 2, { difficulty: 'hard' });
    await buildGraph(fx);
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/adaptive-route`).set(authHeader(ownerToken)).send({ sourceQuestionIndex: 0 }).expect(200);
    expect(res.body.data).toMatchObject({ decision: 'select_question', selectedQuestionIndex: 2, selectedDifficulty: 'hard', reasonType: 'difficulty_progression' });
  });

  it('[TC-OIV-016] a weak source score (<2.5) recovers difficulty: the easier remaining question wins', async () => {
    const fx = await hiring();
    for (let i = 0; i < 3; i += 1) await setQuestion(fx, i, { competencyNames: ['System Design'] });
    await setQuestion(fx, 0, { answerText: 'Weak answer.', evaluation: evaluation(1), difficulty: 'medium' });
    await setQuestion(fx, 1, { difficulty: 'hard' });
    await setQuestion(fx, 2, { difficulty: 'easy' });
    await buildGraph(fx);
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/adaptive-route`).set(authHeader(ownerToken)).send({ sourceQuestionIndex: 0 }).expect(200);
    expect(res.body.data).toMatchObject({ selectedQuestionIndex: 2, selectedDifficulty: 'easy', reasonType: 'difficulty_recovery' });
  });

  it('[TC-OIV-017] when every question is answered the decision is complete', async () => {
    const fx = await hiring({ answered: true });
    await buildGraph(fx);
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/adaptive-route`).set(authHeader(ownerToken)).send({}).expect(200);
    expect(res.body.data).toMatchObject({ decision: 'complete', selectedCompetencyNames: [] });
  });

  it('[TC-OIV-018] invalid source indexes: out of range 404, negative/non-integer 400; member cannot route (403)', async () => {
    const fx = await hiring();
    await buildGraph(fx);
    const r = await api().post(`${iv(orgId(), fx.interviewId)}/adaptive-route`).set(authHeader(ownerToken)).send({ sourceQuestionIndex: 9 }).expect(404);
    expect(r.body.message).toBe('Source question not found');
    await api().post(`${iv(orgId(), fx.interviewId)}/adaptive-route`).set(authHeader(ownerToken)).send({ sourceQuestionIndex: -1 }).expect(400);
    await api().post(`${iv(orgId(), fx.interviewId)}/adaptive-route`).set(authHeader(ownerToken)).send({ sourceQuestionIndex: 'x' }).expect(400);
    await api().post(`${iv(orgId(), fx.interviewId)}/adaptive-route`).set(authHeader(memberToken)).send({}).expect(403);
    expect(await EmployerInterviewAdaptiveRoute.countDocuments({ interviewId: fx.interview._id })).toBe(0);
  });
});

describe('Graph analytics (27E)', () => {
  it('[TC-OIV-019] graph analytics 409 before a graph; after graph + coverage + routes the totals match the seeded state', async () => {
    const fx = await hiring();
    const pre = await api().post(`${iv(orgId(), fx.interviewId)}/graph-analytics/build`).set(authHeader(ownerToken)).expect(409);
    expect(pre.body.message).toBe('Interview graph has not been built yet. Build the interview graph first.');
    await buildGraph(fx);
    await setQuestion(fx, 0, { answerText: 'Answered with detail.', evaluation: evaluation(3) });
    await api().post(`${iv(orgId(), fx.interviewId)}/competency-coverage/build`).set(authHeader(ownerToken)).expect(200);
    await api().post(`${iv(orgId(), fx.interviewId)}/adaptive-route`).set(authHeader(ownerToken)).send({}).expect(200);
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/graph-analytics/build`).set(authHeader(recruiterToken)).expect(200);
    expect(res.body.data).toMatchObject({
      built: true,
      graph: { competencyCount: 3, plannedQuestionCount: 3, dynamicFollowUpCount: 0, totalCurrentQuestionCount: 3 },
      execution: { answeredQuestionCount: 1, evaluatedQuestionCount: 1, unansweredQuestionCount: 2, adaptiveRouteCount: 1, completedRouteCount: 1 },
      followUps: { analyzedSourceQuestionCount: 0, followUpGeneratedCount: 0, continueDecisionCount: 0, followUpRatePercent: 0 },
      coverage: { available: true, competencyCount: 3, coveredCount: 1, partialCount: 0, notStartedCount: 2, coveragePercent: 33.33 },
      adaptiveRouting: { selectionCount: 1, uncoveredCompetencySelections: 1 },
      difficulty: { selectedMediumCount: 1, selectedHardCount: 0 },
    });
    expect(await EmployerInterviewGraphAnalytics.countDocuments({ interviewId: fx.interview._id })).toBe(1);
  });

  it('[TC-OIV-020] graph analytics read needs analytics:view: member 403, recruiter 200', async () => {
    const fx = await hiring();
    await api().get(`${iv(orgId(), fx.interviewId)}/graph-analytics`).set(authHeader(memberToken)).expect(403);
    const res = await api().get(`${iv(orgId(), fx.interviewId)}/graph-analytics`).set(authHeader(recruiterToken)).expect(200);
    expect(res.body.data).toEqual({ built: false });
    await api().post(`${iv(orgId(), fx.interviewId)}/graph-analytics/build`).set(authHeader(memberToken)).expect(403);
  });
});
