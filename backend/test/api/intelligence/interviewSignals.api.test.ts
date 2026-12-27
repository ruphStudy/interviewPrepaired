/**
 * QA Phase 2 (group H, M12/M13) — employer hiring-interview intelligence: per-interview knowledge config (29D), answer reasoning/confidence signals (26A/26B), consistency (26C), claim verification (26D) and the reasoning/confidence aggregate (26E).
 *
 * Deterministic builds are asserted against the seeded interview state and
 * the persisted artifact rows. AI-backed generators are driven through the
 * OpenAI SDK client held by the real OpenAIService (provider boundary);
 * anything not stubbed falls through to the run-wide local OpenAI mock.
 * Embeddings always come from the local mock. Kept under the real global
 * per-IP limiter (100 requests per window): the limiter is NOT bypassed.
 */
import { api } from '../helpers/app';
import { addMember, authHeader, createOrganization, createUserWithToken, tokenFor } from '../helpers/factories';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { OrganizationType } from '../../../src/constants/organization';
import { IOrganization } from '../../../src/models/Organization.model';
import { IOrganizationMember } from '../../../src/models/OrganizationMember.model';
import Interview from '../../../src/models/interview.model';
import EmployerInterviewKnowledgeConfig from '../../../src/models/EmployerInterviewKnowledgeConfig.model';
import EmployerHiringAnswerReasoningSignal from '../../../src/models/EmployerHiringAnswerReasoningSignal.model';
import EmployerHiringAnswerConfidenceSignal from '../../../src/models/EmployerHiringAnswerConfidenceSignal.model';
import EmployerHiringAssessmentConsistency from '../../../src/models/EmployerHiringAssessmentConsistency.model';
import EmployerHiringClaimVerification from '../../../src/models/EmployerHiringClaimVerification.model';
import EmployerHiringReasoningConfidenceAggregate from '../../../src/models/EmployerHiringReasoningConfidenceAggregate.model';
import {
  aiFailsOnce,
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
let otherOwnerToken: string;

const orgId = () => org._id.toString();
const hiring = (options: HiringInterviewOptions = {}) => createHiringInterview(org, ownerMember, options);

const REASONING_TYPES = [
  'problem_decomposition',
  'tradeoff_awareness',
  'assumption_awareness',
  'evidence_usage',
  'causal_reasoning',
  'alternative_consideration',
  'decision_clarity',
];
const reasoningReply = (overall = 'sufficient', level = 'present') => ({
  signals: REASONING_TYPES.map((type) => ({ type, level, evidenceSummary: `The answer mentions ${type.replace(/_/g, ' ')}.` })),
  overallReasoningEvidence: overall,
  limitations: ['Answer was brief', 'answer was brief'],
});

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

async function setQuestion(fx: HiringInterviewFixture, index: number, fields: Record<string, unknown>): Promise<void> {
  const set: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) set[`questions.${index}.${k}`] = v;
  await Interview.updateOne({ _id: fx.interview._id }, { $set: set });
}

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

describe('Knowledge config (29D)', () => {
  it('[TC-OIV-021] default config is disabled; PUT persists enabled/KB selection/chunk limit with KB summaries', async () => {
    const fx = await hiring();
    const def = await api().get(`${iv(orgId(), fx.interviewId)}/knowledge-config`).set(authHeader(memberToken)).expect(200);
    expect(def.body.data).toEqual({ interviewId: fx.interviewId, enabled: false, knowledgeBaseIds: [], maxRetrievedChunks: 5, knowledgeBases: [] });
    const { knowledgeBaseId } = await createIndexedKnowledgeBase(ownerToken, orgId(), 'Retries use exponential backoff with jitter. Idempotency keys prevent double charges.');
    const put = await api()
      .put(`${iv(orgId(), fx.interviewId)}/knowledge-config`)
      .set(authHeader(recruiterToken))
      .send({ enabled: true, knowledgeBaseIds: [knowledgeBaseId, knowledgeBaseId], maxRetrievedChunks: 3 })
      .expect(200);
    expect(put.body.data).toMatchObject({ enabled: true, knowledgeBaseIds: [knowledgeBaseId], maxRetrievedChunks: 3 });
    expect(put.body.data.knowledgeBases).toEqual([
      { knowledgeBaseId, name: 'QA engineering handbook', status: 'active', documentCount: 1, indexedChunkCount: 1, hasIndexedContent: true },
    ]);
    const row = await EmployerInterviewKnowledgeConfig.findOne({ interviewId: fx.interview._id }).lean();
    expect(row).toMatchObject({ enabled: true, maxRetrievedChunks: 3 });
    expect(row?.applicationId.toString()).toBe(fx.applicationId);
    expect(row?.jobId.toString()).toBe(fx.jobId);
  });

  it('[TC-OIV-022] another organization\'s knowledge base cannot be selected (400, nothing persisted)', async () => {
    const fx = await hiring();
    const foreign = await createIndexedKnowledgeBase(otherOwnerToken, otherOrg._id.toString(), 'Org B confidential runbook text.');
    const res = await api()
      .put(`${iv(orgId(), fx.interviewId)}/knowledge-config`)
      .set(authHeader(ownerToken))
      .send({ enabled: true, knowledgeBaseIds: [foreign.knowledgeBaseId] })
      .expect(400);
    expect(res.body.message).toBe('One or more selected knowledge bases are not available for this organization.');
    expect(await EmployerInterviewKnowledgeConfig.countDocuments({ interviewId: fx.interview._id })).toBe(0);
  });

  it('[TC-OIV-023] knowledge-config validation and permissions: bad ids/limits 400, member PUT 403', async () => {
    const fx = await hiring();
    await api().put(`${iv(orgId(), fx.interviewId)}/knowledge-config`).set(authHeader(ownerToken)).send({ knowledgeBaseIds: ['nope'] }).expect(400);
    await api().put(`${iv(orgId(), fx.interviewId)}/knowledge-config`).set(authHeader(ownerToken)).send({ maxRetrievedChunks: 11 }).expect(400);
    await api().put(`${iv(orgId(), fx.interviewId)}/knowledge-config`).set(authHeader(ownerToken)).send({ enabled: 'yes' }).expect(400);
    await api().put(`${iv(orgId(), fx.interviewId)}/knowledge-config`).set(authHeader(memberToken)).send({ enabled: true }).expect(403);
    expect(await EmployerInterviewKnowledgeConfig.countDocuments({ interviewId: fx.interview._id })).toBe(0);
  });
});

describe('Answer reasoning signals (26A)', () => {
  it('[TC-OIV-024] generation preconditions: unanswered 409, unevaluated 409, out-of-range question 404; nothing written', async () => {
    const unanswered = await hiring();
    const r1 = await api().post(`${iv(orgId(), unanswered.interviewId)}/questions/0/reasoning-signals/generate`).set(authHeader(ownerToken)).expect(409);
    expect(r1.body.message).toBe('This question has not been answered yet.');
    const unevaluated = await hiring({ answered: true });
    const r2 = await api().post(`${iv(orgId(), unevaluated.interviewId)}/questions/0/reasoning-signals/generate`).set(authHeader(ownerToken)).expect(409);
    expect(r2.body.message).toBe('This answer has not been evaluated yet. Evaluate the assessment first.');
    const r3 = await api().post(`${iv(orgId(), unevaluated.interviewId)}/questions/7/reasoning-signals/generate`).set(authHeader(ownerToken)).expect(404);
    expect(r3.body.message).toBe('Question not found');
    expect(await EmployerHiringAnswerReasoningSignal.countDocuments({ interviewId: { $in: [unanswered.interview._id, unevaluated.interview._id] } })).toBe(0);
  });

  it('[TC-OIV-025] success: all 7 signals persisted in canonical order, limitations deduped; repeat POST returns it without a new AI call', async () => {
    const fx = await hiring({ answered: true, evaluated: true });
    const spy = aiRepliesOnceWith(reasoningReply('strong', 'present'));
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/questions/1/reasoning-signals/generate`).set(authHeader(recruiterToken)).expect(200);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(res.body.data).toMatchObject({ generated: true, overallReasoningEvidence: 'strong', limitations: ['Answer was brief'] });
    expect(res.body.data.signals.map((s: { type: string }) => s.type)).toEqual(REASONING_TYPES);
    const row = await EmployerHiringAnswerReasoningSignal.findOne({ interviewId: fx.interview._id, questionIndex: 1 }).lean();
    expect(row?.status).toBe('completed');
    expect(row?.signals).toHaveLength(7);
    const again = await api().post(`${iv(orgId(), fx.interviewId)}/questions/1/reasoning-signals/generate`).set(authHeader(ownerToken)).expect(200);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(again.body.data.overallReasoningEvidence).toBe('strong');
    // QA-BL-006 (Phase 2D policy): candidate interview data needs candidates:view; a plain member is refused.
    await api().get(`${iv(orgId(), fx.interviewId)}/questions/1/reasoning-signals`).set(authHeader(memberToken)).expect(403);
    const get = await api().get(`${iv(orgId(), fx.interviewId)}/questions/1/reasoning-signals`).set(authHeader(recruiterToken)).expect(200);
    expect(get.body.data.generated).toBe(true);
    // QA-BL-006 (Phase 2D policy): candidate interview data needs candidates:view; a plain member is refused.
    await api().get(`${iv(orgId(), fx.interviewId)}/questions/2/reasoning-signals`).set(authHeader(memberToken)).expect(403);
    const none = await api().get(`${iv(orgId(), fx.interviewId)}/questions/2/reasoning-signals`).set(authHeader(recruiterToken)).expect(200);
    expect(none.body.data).toEqual({ generated: false });
  });

  it('[TC-OIV-026] structurally invalid AI output is a 502 with a failed row (no signals); a retry reclaims the same row and completes', async () => {
    const fx = await hiring({ answered: true, evaluated: true });
    const bad = await api().post(`${iv(orgId(), fx.interviewId)}/questions/0/reasoning-signals/generate`).set(authHeader(ownerToken)).expect(502);
    expect(bad.body.message).toBe('Reasoning signals were structurally invalid');
    const failed = await EmployerHiringAnswerReasoningSignal.findOne({ interviewId: fx.interview._id, questionIndex: 0 }).lean();
    expect(failed?.status).toBe('failed');
    expect(failed?.signals ?? []).toHaveLength(0);
    expect(failed?.overallReasoningEvidence).toBeUndefined();
    aiRepliesOnceWith(reasoningReply());
    const ok = await api().post(`${iv(orgId(), fx.interviewId)}/questions/0/reasoning-signals/generate`).set(authHeader(ownerToken)).expect(200);
    expect(ok.body.data.generated).toBe(true);
    const rows = await EmployerHiringAnswerReasoningSignal.find({ interviewId: fx.interview._id, questionIndex: 0 }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]._id.toString()).toBe(failed?._id.toString());
    expect(rows[0].errorMessage).toBeUndefined();
  });

  it('[TC-OIV-027] an incomplete signal set (6 of 7 types) is rejected as 502 "incomplete" and never persisted as completed', async () => {
    const fx = await hiring({ answered: true, evaluated: true });
    const reply = reasoningReply();
    reply.signals = reply.signals.slice(0, 6);
    aiRepliesOnceWith(reply);
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/questions/0/reasoning-signals/generate`).set(authHeader(ownerToken)).expect(502);
    expect(res.body.message).toBe('Reasoning signals were incomplete');
    expect((await EmployerHiringAnswerReasoningSignal.findOne({ interviewId: fx.interview._id }).lean())?.status).toBe('failed');
  });

  it('[TC-OIV-028] provider outage leaves a failed row with no signals (status code covered by QA-BL-P2-H50)', async () => {
    const fx = await hiring({ answered: true, evaluated: true });
    aiFailsOnce();
    await api().post(`${iv(orgId(), fx.interviewId)}/questions/0/reasoning-signals/generate`).set(authHeader(ownerToken));
    const row = await EmployerHiringAnswerReasoningSignal.findOne({ interviewId: fx.interview._id, questionIndex: 0 }).lean();
    expect(row?.status).toBe('failed');
    expect(row?.signals ?? []).toHaveLength(0);
    expect(row?.overallReasoningEvidence).toBeUndefined();
  });

  it('[TC-OIV-029] concurrent generate requests for one answer create one row and call the provider once', async () => {
    const fx = await hiring({ answered: true, evaluated: true });
    const spy = aiRepliesOnceWith(reasoningReply());
    await Promise.all([
      api().post(`${iv(orgId(), fx.interviewId)}/questions/2/reasoning-signals/generate`).set(authHeader(ownerToken)),
      api().post(`${iv(orgId(), fx.interviewId)}/questions/2/reasoning-signals/generate`).set(authHeader(ownerToken)),
    ]);
    expect(spy).toHaveBeenCalledTimes(1);
    const rows = await EmployerHiringAnswerReasoningSignal.find({ interviewId: fx.interview._id, questionIndex: 2 }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('completed');
  });

  it('[TC-OIV-030] member cannot generate (403); org B cannot generate for org A interview (404)', async () => {
    const fx = await hiring({ answered: true, evaluated: true });
    await api().post(`${iv(orgId(), fx.interviewId)}/questions/0/reasoning-signals/generate`).set(authHeader(memberToken)).expect(403);
    await api().post(`${iv(otherOrg._id.toString(), fx.interviewId)}/questions/0/reasoning-signals/generate`).set(authHeader(otherOwnerToken)).expect(404);
    expect(await EmployerHiringAnswerReasoningSignal.countDocuments({ interviewId: fx.interview._id })).toBe(0);
  });
});

describe('Confidence signals (26B), consistency (26C), claim verification (26D)', () => {
  it('[TC-OIV-031] confidence signals: preconditions mirror 26A; invalid AI output is a 502 with a failed row; GET reports generated:false first', async () => {
    const unevaluated = await hiring({ answered: true });
    await api().post(`${iv(orgId(), unevaluated.interviewId)}/questions/0/confidence-signals/generate`).set(authHeader(ownerToken)).expect(409);
    const fx = await hiring({ answered: true, evaluated: true });
    // QA-BL-006 (Phase 2D policy): candidate interview data needs candidates:view; a plain member is refused.
    await api().get(`${iv(orgId(), fx.interviewId)}/questions/0/confidence-signals`).set(authHeader(memberToken)).expect(403);
    const get = await api().get(`${iv(orgId(), fx.interviewId)}/questions/0/confidence-signals`).set(authHeader(recruiterToken)).expect(200);
    expect(get.body.data).toEqual({ generated: false });
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/questions/0/confidence-signals/generate`).set(authHeader(recruiterToken)).expect(502);
    expect(res.body.message).toBe('Confidence signals were structurally invalid');
    expect((await EmployerHiringAnswerConfidenceSignal.findOne({ interviewId: fx.interview._id }).lean())?.status).toBe('failed');
    await api().post(`${iv(orgId(), fx.interviewId)}/questions/0/confidence-signals/generate`).set(authHeader(memberToken)).expect(403);
  });

  it('[TC-OIV-032] consistency requires an evaluated assessment (409)', async () => {
    const fx = await hiring({ answered: true });
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/consistency/generate`).set(authHeader(ownerToken)).expect(409);
    expect(res.body.message).toBe('This assessment has not been evaluated yet. Evaluate the assessment first.');
  });

  it('[TC-OIV-033] consistency with fewer than 2 answers is a deterministic insufficient_evidence result with no AI call', async () => {
    const fx = await hiring({ evaluated: true });
    await setQuestion(fx, 0, { answerText: 'Only one answer.' });
    const spy = aiRepliesOnceWith({ overallConsistency: 'consistent' });
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/consistency/generate`).set(authHeader(ownerToken)).expect(200);
    expect(spy).not.toHaveBeenCalled();
    expect(res.body.data).toMatchObject({ generated: true, overallConsistency: 'insufficient_evidence', findings: [] });
    expect(await EmployerHiringAssessmentConsistency.countDocuments({ interviewId: fx.interview._id })).toBe(1);
  });

  it('[TC-OIV-034] consistency success persists the validated AI analysis; invalid finding types are dropped', async () => {
    const fx = await hiring({ answered: true, evaluated: true });
    aiRepliesOnceWith({
      findings: [
        { type: 'scope_change', severity: 'low', questionIndexes: [0, 1], summary: 'Scope widened between answers.', evidence: [{ questionIndex: 0, answerExcerptOrSummary: 'queue' }] },
        { type: 'lie_detected', severity: 'high', questionIndexes: [0], summary: 'Not allowed.', evidence: [] },
      ],
      overallConsistency: 'mostly_consistent',
      consistentThemes: ['Uses metrics'],
      limitations: [],
    });
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/consistency/generate`).set(authHeader(ownerToken)).expect(200);
    expect(res.body.data).toMatchObject({ generated: true, overallConsistency: 'mostly_consistent', consistentThemes: ['Uses metrics'] });
    expect(res.body.data.findings.map((f: { type: string }) => f.type)).toEqual(['scope_change']);
    // QA-BL-006 (Phase 2D policy): candidate interview data needs candidates:view; a plain member is refused.
    await api().get(`${iv(orgId(), fx.interviewId)}/consistency`).set(authHeader(memberToken)).expect(403);
    const get = await api().get(`${iv(orgId(), fx.interviewId)}/consistency`).set(authHeader(recruiterToken)).expect(200);
    expect(get.body.data.overallConsistency).toBe('mostly_consistent');
  });

  it('[TC-OIV-035] claim verification requires an evaluated assessment (409) and member cannot generate (403)', async () => {
    const fx = await hiring({ answered: true });
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/claim-verification/generate`).set(authHeader(ownerToken)).expect(409);
    expect(res.body.message).toBe('This assessment has not been evaluated yet. Evaluate the assessment first.');
    await api().post(`${iv(orgId(), fx.interviewId)}/claim-verification/generate`).set(authHeader(memberToken)).expect(403);
    // QA-BL-006 (Phase 2D policy): candidate interview data needs candidates:view; a plain member is refused.
    await api().get(`${iv(orgId(), fx.interviewId)}/claim-verification`).set(authHeader(memberToken)).expect(403);
    const get = await api().get(`${iv(orgId(), fx.interviewId)}/claim-verification`).set(authHeader(recruiterToken)).expect(200);
    expect(get.body.data).toEqual({ generated: false });
  });

  it('[TC-OIV-036] claim verification with structurally invalid AI output is a 502 and leaves a failed row', async () => {
    const fx = await hiring({ answered: true, evaluated: true });
    const res = await api().post(`${iv(orgId(), fx.interviewId)}/claim-verification/generate`).set(authHeader(ownerToken)).expect(502);
    expect(res.body.message).toBe('Claim evidence alignment was structurally invalid');
    expect((await EmployerHiringClaimVerification.findOne({ interviewId: fx.interview._id }).lean())?.status).toBe('failed');
  });
});

describe('Reasoning/confidence aggregate (26E)', () => {
  it('[TC-OIV-037] aggregate requires an evaluated assessment (409); GET before build is { built: false }', async () => {
    const fx = await hiring({ answered: true });
    await api().post(`${iv(orgId(), fx.interviewId)}/reasoning-confidence-aggregate/build`).set(authHeader(ownerToken)).expect(409);
    // QA-BL-006 (Phase 2D policy): candidate interview data needs candidates:view; a plain member is refused.
    await api().get(`${iv(orgId(), fx.interviewId)}/reasoning-confidence-aggregate`).set(authHeader(memberToken)).expect(403);
    const get = await api().get(`${iv(orgId(), fx.interviewId)}/reasoning-confidence-aggregate`).set(authHeader(recruiterToken)).expect(200);
    expect(get.body.data).toEqual({ built: false });
  });

  it('[TC-OIV-038] aggregate totals equal the completed 26A/26C artifacts (failed rows excluded) and rebuilds upsert one row', async () => {
    const fx = await hiring({ answered: true, evaluated: true });
    aiRepliesOnceWith(reasoningReply('strong', 'strong'));
    await api().post(`${iv(orgId(), fx.interviewId)}/questions/0/reasoning-signals/generate`).set(authHeader(ownerToken)).expect(200);
    aiRepliesOnceWith(reasoningReply('limited', 'not_observed'));
    await api().post(`${iv(orgId(), fx.interviewId)}/questions/1/reasoning-signals/generate`).set(authHeader(ownerToken)).expect(200);
    // Question 2 fails (invalid output) and must not be counted.
    await api().post(`${iv(orgId(), fx.interviewId)}/questions/2/reasoning-signals/generate`).set(authHeader(ownerToken)).expect(502);
    aiRepliesOnceWith({ findings: [{ type: 'scope_change', severity: 'high', questionIndexes: [0, 1], summary: 'Changed scope.', evidence: [] }], overallConsistency: 'mixed', consistentThemes: [], limitations: [] });
    await api().post(`${iv(orgId(), fx.interviewId)}/consistency/generate`).set(authHeader(ownerToken)).expect(200);

    const res = await api().post(`${iv(orgId(), fx.interviewId)}/reasoning-confidence-aggregate/build`).set(authHeader(recruiterToken)).expect(200);
    expect(res.body.data.reasoning).toMatchObject({ analyzedAnswerCount: 2, strongAnswerCount: 1, limitedAnswerCount: 1, sufficientAnswerCount: 0 });
    expect(res.body.data.reasoning.signalCounts.tradeoff_awareness).toEqual({ strong: 1, present: 0, limited: 0, notObserved: 1 });
    expect(res.body.data.confidence.analyzedAnswerCount).toBe(0);
    expect(res.body.data.consistency).toMatchObject({ available: true, overallConsistency: 'mixed', findingCount: 1, highSeverityFindingCount: 1 });
    expect(res.body.data.claimAlignment).toMatchObject({ available: false, totalClaims: 0 });
    expect(res.body.data.coverage).toMatchObject({
      totalAnsweredQuestions: 3,
      reasoningAnalyzedQuestions: 2,
      reasoningCoveragePercent: 66.67,
      confidenceCoveragePercent: 0,
      consistencyAvailable: true,
      claimVerificationAvailable: false,
    });
    await api().post(`${iv(orgId(), fx.interviewId)}/reasoning-confidence-aggregate/build`).set(authHeader(ownerToken)).expect(200);
    expect(await EmployerHiringReasoningConfidenceAggregate.countDocuments({ interviewId: fx.interview._id })).toBe(1);
    await api().post(`${iv(orgId(), fx.interviewId)}/reasoning-confidence-aggregate/build`).set(authHeader(memberToken)).expect(403);
  });
});
