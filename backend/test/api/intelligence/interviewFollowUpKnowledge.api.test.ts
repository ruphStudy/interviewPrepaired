/**
 * QA Phase 2 (group H, M12/M13) — employer hiring-interview intelligence: dynamic follow-up routing (27B), knowledge-grounded evaluation and knowledge analytics (29E).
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
import EmployerInterviewBlueprint from '../../../src/models/EmployerInterviewBlueprint.model';
import EmployerInterviewFollowUpRoute from '../../../src/models/EmployerInterviewFollowUpRoute.model';
import EmployerHiringKnowledgeGroundedEvaluation from '../../../src/models/EmployerHiringKnowledgeGroundedEvaluation.model';
import EmployerInterviewKnowledgeAnalytics from '../../../src/models/EmployerInterviewKnowledgeAnalytics.model';
import OrganizationKnowledgeChunk from '../../../src/models/OrganizationKnowledgeChunk.model';
import {
  aiRepliesOnceWith,
  createHiringInterview,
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
let otherOwnerMember: IOrganizationMember;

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
  otherOwnerMember = b.ownerMember;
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

async function createIndexedKnowledgeBase(token: string, organizationId: string, text: string): Promise<{ knowledgeBaseId: string; documentId: string }> {
  const kb = await api().post(`/api/v1/organizations/${organizationId}/knowledge-bases`).set(authHeader(token)).send({ name: 'QA engineering handbook' }).expect(201);
  const knowledgeBaseId = kb.body.data.id;
  const doc = await api()
    .post(`/api/v1/organizations/${organizationId}/knowledge-bases/${knowledgeBaseId}/documents/text`)
    .set(authHeader(token))
    .send({ title: 'Retry policy', text })
    .expect(201);
  const documentId = doc.body.data.id;
  await api().post(`/api/v1/organizations/${organizationId}/knowledge-bases/${knowledgeBaseId}/documents/${documentId}/index`).set(authHeader(token)).expect(200);
  return { knowledgeBaseId, documentId };
}

describe('Dynamic follow-up routing (27B)', () => {
  it('[TC-OIV-039] follow-up preconditions: graph missing 409, unanswered 409, unevaluated 409; GET before generation is not generated', async () => {
    const noGraph = await hiring({ answered: true, evaluated: true });
    const r1 = await api().post(`${iv(orgId(), noGraph.interviewId)}/questions/0/follow-up-route`).set(authHeader(ownerToken)).expect(409);
    expect(r1.body.message).toBe('Interview graph has not been built yet. Build the interview graph first.');
    const unanswered = await hiring();
    await buildGraph(unanswered);
    const r2 = await api().post(`${iv(orgId(), unanswered.interviewId)}/questions/0/follow-up-route`).set(authHeader(ownerToken)).expect(409);
    expect(r2.body.message).toBe('This question has not been answered yet.');
    const unevaluated = await hiring({ answered: true });
    await buildGraph(unevaluated);
    const r3 = await api().post(`${iv(orgId(), unevaluated.interviewId)}/questions/0/follow-up-route`).set(authHeader(ownerToken)).expect(409);
    expect(r3.body.message).toBe('This answer has not been evaluated yet. Evaluate the assessment first.');
    // QA-BL-006 (Phase 2D policy): candidate interview data needs candidates:view; a plain member is refused.
    await api().get(`${iv(orgId(), noGraph.interviewId)}/questions/0/follow-up-route`).set(authHeader(memberToken)).expect(403);
    const get = await api().get(`${iv(orgId(), noGraph.interviewId)}/questions/0/follow-up-route`).set(authHeader(recruiterToken)).expect(200);
    expect(get.body.data.generated).toBe(false);
    expect(await EmployerInterviewFollowUpRoute.countDocuments({ interviewId: { $in: [noGraph.interview._id, unanswered.interview._id, unevaluated.interview._id] } })).toBe(0);
  });

  it('[TC-OIV-040] a "continue" decision completes the route without changing the interview', async () => {
    const fx = await hiring({ answered: true, evaluated: true });
    await buildGraph(fx);
    aiRepliesOnceWith({ decision: 'continue' });
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/questions/0/follow-up-route`).set(authHeader(recruiterToken)).expect(200);
    expect(res.body.data).toMatchObject({ generated: true, decision: 'continue' });
    expect((await EmployerInterviewFollowUpRoute.findOne({ interviewId: fx.interview._id }).lean())?.status).toBe('completed');
    const interview = await Interview.findById(fx.interview._id).lean();
    expect(interview?.questions).toHaveLength(3);
    expect(interview?.totalQuestions).toBe(3);
  });

  it('[TC-OIV-041] a "follow_up" decision appends exactly one dynamic question; coverage picks it up; it cannot be routed again', async () => {
    const fx = await hiring({ answered: true, evaluated: true });
    await buildGraph(fx);
    aiRepliesOnceWith({
      decision: 'follow_up',
      reasonType: 'insufficient_evidence',
      targetCompetencyName: 'Debugging',
      followUpQuestion: 'Walk me through how you confirmed the retry fix actually resolved the latency issue.',
    });
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/questions/0/follow-up-route`).set(authHeader(ownerToken)).expect(200);
    expect(res.body.data).toMatchObject({ generated: true, decision: 'follow_up', reasonType: 'insufficient_evidence', targetCompetencyName: 'Debugging', generatedQuestionIndex: 3 });
    const interview = await Interview.findById(fx.interview._id).lean();
    expect(interview?.questions).toHaveLength(4);
    expect(interview?.totalQuestions).toBe(4);
    expect(interview?.questions[3]).toMatchObject({ dynamicFollowUp: true, followUpSourceQuestionIndex: 0, competencyNames: ['Debugging'] });
    // Idempotent: the same source question is never routed twice.
    const again = await api().post(`${iv(orgId(), fx.interviewId)}/questions/0/follow-up-route`).set(authHeader(ownerToken)).expect(200);
    expect(again.body.data.decision).toBe('follow_up');
    expect((await Interview.findById(fx.interview._id).lean())?.questions).toHaveLength(4);
    const coverage = await api().post(`${iv(orgId(), fx.interviewId)}/competency-coverage/build`).set(authHeader(ownerToken)).expect(200);
    const debugging = coverage.body.data.competencies.find((c: { competencyName: string }) => c.competencyName === 'Debugging');
    expect(debugging).toMatchObject({ dynamicFollowUpCount: 1, questionIndexes: [2, 3] });
    // The appended follow-up, once answered and evaluated, still cannot be routed for another follow-up.
    await setQuestion(fx, 3, { answerText: 'Follow-up answer.', evaluation: evaluation(3) });
    const nested = await api().post(`${iv(orgId(), fx.interviewId)}/questions/3/follow-up-route`).set(authHeader(ownerToken)).expect(409);
    expect(nested.body.message).toBe('A dynamic follow-up question cannot itself be routed for another follow-up.');
  });

  it('[TC-OIV-042] an AI follow-up targeting a competency outside the graph is a 502 and no question is appended', async () => {
    const fx = await hiring({ answered: true, evaluated: true });
    await buildGraph(fx);
    aiRepliesOnceWith({ decision: 'follow_up', reasonType: 'competency_gap', targetCompetencyName: 'Telepathy', followUpQuestion: 'Describe how you read minds in production.' });
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/questions/1/follow-up-route`).set(authHeader(ownerToken)).expect(502);
    expect(res.body.message).toBe('Follow-up routing selected an invalid target competency');
    expect((await Interview.findById(fx.interview._id).lean())?.questions).toHaveLength(3);
    expect((await EmployerInterviewFollowUpRoute.findOne({ interviewId: fx.interview._id }).lean())?.status).toBe('failed');
  });

  it('[TC-OIV-043] a follow-up duplicating an existing question is a 502 and no question is appended', async () => {
    const fx = await hiring({ answered: true, evaluated: true });
    await buildGraph(fx);
    aiRepliesOnceWith({
      decision: 'follow_up',
      reasonType: 'clarification_needed',
      targetCompetencyName: 'Communication',
      followUpQuestion: 'QA HIRING QUESTION NUMBER 2: describe your approach in detail.',
    });
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/questions/1/follow-up-route`).set(authHeader(ownerToken)).expect(502);
    expect(res.body.message).toBe('Generated follow-up question duplicates an existing question');
    expect((await Interview.findById(fx.interview._id).lean())?.questions).toHaveLength(3);
  });
});

describe('Knowledge-grounded evaluation and knowledge analytics (29E)', () => {
  it('[TC-OIV-044] with grounding disabled the evaluation reports unavailable and writes nothing; unanswered questions are 409', async () => {
    const fx = await hiring({ answered: true, evaluated: true });
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/questions/0/knowledge-evaluation`).set(authHeader(ownerToken)).expect(200);
    expect(res.body.data).toEqual({ available: false, reason: 'knowledge_grounding_disabled' });
    expect(await EmployerHiringKnowledgeGroundedEvaluation.countDocuments({ interviewId: fx.interview._id })).toBe(0);
    const unanswered = await hiring();
    const r2 = await api().post(`${iv(orgId(), unanswered.interviewId)}/questions/0/knowledge-evaluation`).set(authHeader(ownerToken)).expect(409);
    expect(r2.body.message).toBe('This question has not been answered yet.');
    await api().post(`${iv(orgId(), fx.interviewId)}/questions/9/knowledge-evaluation`).set(authHeader(ownerToken)).expect(404);
  });

  it('[TC-OIV-045] workflow: owner indexes a KB, recruiter enables grounding, evaluation cites only retrieved chunks, analytics totals match', async () => {
    const fx = await hiring({ answered: true, evaluated: true });
    const { knowledgeBaseId, documentId } = await createIndexedKnowledgeBase(
      ownerToken,
      orgId(),
      'Our payment service retries with exponential backoff and jitter. Every charge carries an idempotency key.'
    );
    await api().put(`${iv(orgId(), fx.interviewId)}/knowledge-config`).set(authHeader(recruiterToken)).send({ enabled: true, knowledgeBaseIds: [knowledgeBaseId] }).expect(200);
    const chunk = await OrganizationKnowledgeChunk.findOne({ documentId }).lean();
    const chunkId = chunk!._id.toString();
    aiRepliesOnceWith({
      claims: [
        { claim: 'Retries use backoff', status: 'supported', sourceChunkIds: [chunkId, new Types.ObjectId().toString()], explanation: 'Matches the handbook.' },
        { claim: 'Charges are deduplicated', status: 'partially_supported', sourceChunkIds: [chunkId], explanation: 'Partially.' },
      ],
      signals: { demonstratesKnowledge: true, usesRelevantTerminology: true, respectsKnownConstraints: false, evidence: ['Mentions retries'], gaps: [] },
      summary: 'Answer partially aligns with organization knowledge.',
    });
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/questions/0/knowledge-evaluation`).set(authHeader(recruiterToken)).expect(200);
    expect(res.body.data.status).toBe('completed');
    const row = await EmployerHiringKnowledgeGroundedEvaluation.findOne({ interviewId: fx.interview._id, questionIndex: 0 }).lean();
    expect(row?.knowledgeContext?.retrievalAvailable).toBe(true);
    expect(row?.knowledgeContext?.sources.map((s) => s.chunkId.toString())).toEqual([chunkId]);
    expect(row?.alignment?.overall).toBe('partially_aligned');
    expect(row?.alignment?.claims[0].sourceChunkIds).toEqual([chunkId]);
    // QA-BL-006 (Phase 2D policy): candidate interview data needs candidates:view; a plain member is refused.
    await api().get(`${iv(orgId(), fx.interviewId)}/questions/0/knowledge-evaluation`).set(authHeader(memberToken)).expect(403);
    const get = await api().get(`${iv(orgId(), fx.interviewId)}/questions/0/knowledge-evaluation`).set(authHeader(recruiterToken)).expect(200);
    expect(get.body.data.status).toBe('completed');

    const analytics = await api().post(`${iv(orgId(), fx.interviewId)}/knowledge-analytics/build`).set(authHeader(recruiterToken)).expect(200);
    expect(analytics.body.data).toMatchObject({
      configuration: { enabled: true, selectedKnowledgeBaseCount: 1 },
      retrieval: { evaluatedQuestionCount: 1, groundedQuestionCount: 1, noKnowledgeQuestionCount: 0, uniqueKnowledgeBaseCount: 1, uniqueDocumentCount: 1, uniqueChunkCount: 1 },
      alignment: { partiallyAlignedCount: 1, alignedCount: 0 },
      claims: { totalClaimCount: 2, supportedCount: 1, partiallySupportedCount: 1 },
      knowledgeSignals: { demonstratesKnowledgeCount: 1, usesRelevantTerminologyCount: 1, respectsKnownConstraintsCount: 0 },
      coverage: { answeredQuestionCount: 3, knowledgeEvaluatedQuestionCount: 1, coveragePercent: 33.33 },
    });
    expect(await EmployerInterviewKnowledgeAnalytics.countDocuments({ interviewId: fx.interview._id })).toBe(1);
    const read = await api().get(`${iv(orgId(), fx.interviewId)}/knowledge-analytics`).set(authHeader(recruiterToken)).expect(200);
    expect(read.body.data.retrieval.groundedQuestionCount).toBe(1);
  });

  it('[TC-OIV-046] knowledge analytics needs analytics:view (member 403) and is { built: false } before a build', async () => {
    const fx = await hiring();
    await api().get(`${iv(orgId(), fx.interviewId)}/knowledge-analytics`).set(authHeader(memberToken)).expect(403);
    await api().post(`${iv(orgId(), fx.interviewId)}/knowledge-analytics/build`).set(authHeader(memberToken)).expect(403);
    const res = await api().get(`${iv(orgId(), fx.interviewId)}/knowledge-analytics`).set(authHeader(ownerToken)).expect(200);
    expect(res.body.data).toEqual({ built: false });
  });

  it('[TC-OIV-047] a blueprint lookup never crosses tenants: org B blueprint ids on org A interviews keep the chain "not ready"', async () => {
    const fx = await hiring();
    const foreign = await createHiringInterview(otherOrg, otherOwnerMember);
    await Interview.updateOne({ _id: fx.interview._id }, { $set: { employerBlueprintId: new Types.ObjectId(foreign.blueprintId) } });
    expect(await EmployerInterviewBlueprint.countDocuments({ _id: foreign.blueprintId, organizationId: otherOrg._id })).toBe(1);
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/graph/build`).set(authHeader(ownerToken)).expect(409);
    expect(res.body.message).toBe('Interview blueprint is not ready');
  });
});
