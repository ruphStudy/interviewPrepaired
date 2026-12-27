/**
 * QA Phase 2D — coverage for the six API routes that never returned a 2xx in the Phase 2C run
 * (qa/catalog/route-coverage.json), four of them authorized mutations:
 *
 *   1. POST .../candidates/:candidateId/skill-evolution/refresh                     (M10, interviews:manage)
 *   2. POST .../interviews/:interviewId/claim-verification/generate                (M12, interviews:manage, AI)
 *   3. POST .../interviews/:interviewId/questions/:questionId/confidence-signals/generate (M12, interviews:manage, AI)
 *   4. GET  .../knowledge-bases/:knowledgeBaseId/documents/:documentId              (M13, question-sets:view)
 *   5. GET  /public/employer-interview-invitations/:token/session/scenarios/:scenarioId  (M15, public token)
 *   6. POST /public/employer-interview-invitations/:token/session/scenarios/:scenarioId  (M15, public token)
 *
 * Fixtures are REAL hiring chains built by the group G fixtures (test/api/assessments/fixtures.ts): finalized JD and
 * analysed resume seeded through their models, then application, screening, shortlist, blueprint, rubric, emailed
 * invitation, the public candidate session, answers, completion, evaluation, result, evidence matrix and report — all
 * over HTTP. Skill graph / skill intelligence / skill memory are built through their own routes, and the scenario
 * plan through the staff scenario routes.
 *
 * AI: every AI-backed step goes to this file's own instance of the local OpenAI mock (qa/mocks/openai-server.js);
 * tests that exercise AI generation say "mocked AI provider" in the title. These verify the product's validation,
 * persistence, idempotency, authorization and tenant isolation around the provider boundary — they are NOT
 * real-provider acceptance.
 *
 * Functional suite: the shared rate-limit passthrough is used, as every other group G suite does.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import {
  aiCallsFor,
  answerAll,
  buildReport,
  createEmployer,
  installHappyFixtures,
  invitedApplication,
  preparedApplication,
  pub,
  staff,
  startAssessment,
  startHiringAIMock,
  Employer,
  PreparedApplication,
} from '../assessments/fixtures';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import Interview from '../../../src/models/interview.model';
import EmployerHiringAnswerConfidenceSignal from '../../../src/models/EmployerHiringAnswerConfidenceSignal.model';
import EmployerHiringClaimVerification from '../../../src/models/EmployerHiringClaimVerification.model';
import EmployerHiringAssessmentResult from '../../../src/models/EmployerHiringAssessmentResult.model';
import EmployerCandidateResumeAnalysis from '../../../src/models/EmployerCandidateResumeAnalysis.model';
import EmployerApplicationSkillIntelligence from '../../../src/models/EmployerApplicationSkillIntelligence.model';
import EmployerCandidateSkillMemory from '../../../src/models/EmployerCandidateSkillMemory.model';
import EmployerCandidateSkillEvolution from '../../../src/models/EmployerCandidateSkillEvolution.model';
import OrganizationKnowledgeDocument from '../../../src/models/OrganizationKnowledgeDocument.model';
import EmployerInterviewScenarioSession from '../../../src/models/EmployerInterviewScenarioSession.model';
import { EmployerCandidateResumeAnalysisStatus } from '../../../src/constants/employerCandidateResumeAnalysis';

type Token = { token: string };

/** Prompt phrases, verbatim from the services' prompts. */
const PROMPT_P2D = {
  confidence: /OBSERVABLE claim confidence and uncertainty handling/,
  claims: /ALIGN with structured evidence ALREADY available internally/,
  scenarioPlan: /multi-step workplace assessment SCENARIO question plan/,
};

const CONFIDENCE_REPLY = {
  expressionConfidence: 'moderate',
  uncertaintyAwareness: 'present',
  calibration: 'well_calibrated',
  claims: [
    { claimSummary: 'Keeps the previous API version running until clients migrate', confidenceExpression: 'high', supportLevel: 'supported_by_answer', uncertaintyAcknowledged: false },
    { claimSummary: '   ', confidenceExpression: 'high', supportLevel: 'supported_by_answer', uncertaintyAcknowledged: false },
    { claimSummary: 'Uses deprecation headers', confidenceExpression: 'certain', supportLevel: 'supported_by_answer', uncertaintyAcknowledged: true },
  ],
  strengths: ['Names a concrete migration mechanism', 'names a concrete migration mechanism'],
  concerns: [],
  limitations: ['Single short answer'],
};

const CLAIMS_REPLY = {
  claims: [
    {
      questionIndex: 0,
      claimSummary: 'Versions public REST APIs with a path segment',
      category: 'skill',
      alignment: 'supported',
      evidenceSources: [
        { type: 'assessment', evidenceSummary: 'Assessment result shows strong API Design evidence' },
        { type: 'consistency', evidenceSummary: 'No consistency analysis exists for this interview — must be dropped' },
      ],
    },
    {
      questionIndex: 1,
      claimSummary: 'Models one-to-many data by reference with an index',
      category: 'experience',
      alignment: 'partially_supported',
      evidenceSources: [{ type: 'resume', evidenceSummary: 'Resume lists MongoDB among tools' }],
    },
    { questionIndex: 42, claimSummary: 'Out-of-range question index must be dropped', category: 'skill', alignment: 'supported', evidenceSources: [] },
    { questionIndex: 2, claimSummary: 'Resolved a design-review disagreement', category: 'achievement', alignment: 'unverifiable', evidenceSources: [], limitation: 'No internal source covers this claim' },
  ],
  limitations: ['Internal evidence only'],
};

const HIDDEN_EVIDENCE_MARKER = 'qa-hidden-evidence-marker';
const SCENARIO_PLAN_REPLY = {
  questions: [
    { sequence: 1, type: 'opening', questionText: 'A partner reports that v1 of the API broke overnight. What do you check first?', targetCompetencies: ['API Design'], evidenceExpected: [HIDDEN_EVIDENCE_MARKER], difficulty: 'easy' },
    { sequence: 2, type: 'probe', questionText: 'How would you change the data model so the fix does not require a migration?', targetCompetencies: ['Data Modelling'], evidenceExpected: [HIDDEN_EVIDENCE_MARKER], difficulty: 'medium' },
    { sequence: 3, type: 'decision', questionText: 'Do you roll back or roll forward? Explain the decision.', targetCompetencies: ['API Design', 'Data Modelling'], evidenceExpected: [], difficulty: 'hard', scenarioUpdate: 'The rollback window closes in 20 minutes.' },
  ],
};

let ai: Awaited<ReturnType<typeof startHiringAIMock>>;
let mail: EmailSink;

const installFixtures = () => {
  ai.mock.clearFixtures();
  ai.mock.addFixture({ match: PROMPT_P2D.confidence, content: CONFIDENCE_REPLY });
  ai.mock.addFixture({ match: PROMPT_P2D.claims, content: CLAIMS_REPLY });
  ai.mock.addFixture({ match: PROMPT_P2D.scenarioPlan, content: SCENARIO_PLAN_REPLY });
  installHappyFixtures(ai.mock);
};

let employer: Employer;
let other: Employer;
let recruiter: Token;
let trainer: Token;
let member: Token;

/** A fully evaluated hiring assessment in `employer` (interview completed, evaluated, result + evidence + report built). */
let evaluated: PreparedApplication & { token: string; interviewId: string };

beforeAll(async () => {
  ai = await startHiringAIMock();
  installFixtures();
  mail = captureEmails();
  employer = await createEmployer('QA P2D Coverage Employer');
  other = await createEmployer('QA P2D Other Employer');
  recruiter = await staff(employer, OrganizationMemberRole.RECRUITER);
  trainer = await staff(employer, OrganizationMemberRole.TRAINER);
  member = await staff(employer, OrganizationMemberRole.MEMBER);

  const app = await invitedApplication(employer, mail, { firstName: 'Evaluated' });
  await startAssessment(app.token);
  await answerAll(app.token);
  const done = await api().post(pub(app.token, '/session/complete')).send({});
  if (done.status !== 200) throw new Error(`complete failed: ${done.status} ${JSON.stringify(done.body)}`);
  await buildReport(employer, app);
  const interview = await Interview.findOne({ employerApplicationId: app.applicationId }).lean();
  if (!interview || interview.hiringEvaluationStatus !== 'completed') throw new Error('fixture: evaluated interview missing');
  evaluated = { ...app, interviewId: interview._id.toString() };
  mail.restore();
});
afterAll(async () => ai.restore());
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => {
  mail.restore();
  jest.restoreAllMocks();
  installFixtures();
});

const ivBase = (e: Employer, interviewId: string) => `${e.base}/interviews/${interviewId}`;

describe('M12 confidence signals — POST .../questions/:questionId/confidence-signals/generate', () => {
  it('[TC-COV-P2D-001] mocked AI provider: recruiter generates signals for an evaluated answer; validated output is persisted; a repeat POST makes no new AI call', async () => {
    const path = `${ivBase(employer, evaluated.interviewId)}/questions/0/confidence-signals`;
    const callsBefore = aiCallsFor(ai.mock, PROMPT_P2D.confidence);
    const res = await api().post(`${path}/generate`).set(authHeader(recruiter.token));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      generated: true,
      expressionConfidence: 'moderate',
      uncertaintyAwareness: 'present',
      calibration: 'well_calibrated',
      strengths: ['Names a concrete migration mechanism'],
      concerns: [],
      limitations: ['Single short answer'],
    });
    // Blank claim and unknown confidence label are dropped by validation, not persisted.
    expect(res.body.data.claims).toEqual([
      { claimSummary: 'Keeps the previous API version running until clients migrate', confidenceExpression: 'high', supportLevel: 'supported_by_answer', uncertaintyAcknowledged: false },
    ]);
    expect(aiCallsFor(ai.mock, PROMPT_P2D.confidence) - callsBefore).toBe(1);

    const rows = await EmployerHiringAnswerConfidenceSignal.find({ interviewId: evaluated.interviewId }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'completed', questionIndex: 0, calibration: 'well_calibrated' });
    expect(String(rows[0].organizationId)).toBe(String(employer.organization._id));
    expect(String(rows[0].applicationId)).toBe(evaluated.applicationId);
    expect(rows[0].claims).toHaveLength(1);
    expect(rows[0].aiUsage).toMatchObject({ provider: expect.any(String), totalTokens: expect.any(Number) });

    // The prompt carries the candidate's own answer but never the candidate's contact details.
    const prompt = JSON.stringify(ai.mock.calls.filter((c) => PROMPT_P2D.confidence.test(JSON.stringify(c.body))).pop()?.body);
    expect(prompt).toContain('version segment to the path');
    expect(prompt).not.toContain(evaluated.candidate.email as string);

    const again = await api().post(`${path}/generate`).set(authHeader(trainer.token));
    expect(again.status).toBe(200);
    expect(again.body.data.claims).toHaveLength(1);
    expect(aiCallsFor(ai.mock, PROMPT_P2D.confidence) - callsBefore).toBe(1);
    expect(await EmployerHiringAnswerConfidenceSignal.countDocuments({ interviewId: evaluated.interviewId })).toBe(1);

    const read = await api().get(path).set(authHeader(recruiter.token));
    expect(read.status).toBe(200);
    expect(read.body.data).toMatchObject({ generated: true, calibration: 'well_calibrated' });
  });

  it('[TC-COV-P2D-002] confidence-signal generation: unauthenticated 401, member 403, other company 403 on this org path and 404 on its own path; nothing written', async () => {
    const q = (e: Employer) => `${ivBase(e, evaluated.interviewId)}/questions/1/confidence-signals/generate`;
    const callsBefore = aiCallsFor(ai.mock, PROMPT_P2D.confidence);
    expect((await api().post(q(employer))).status).toBe(401);
    expect((await api().post(q(employer)).set(authHeader(member.token))).status).toBe(403);
    expect((await api().post(q(employer)).set(authHeader(other.ownerToken))).status).toBe(403);
    const foreign = await api().post(q(other)).set(authHeader(other.ownerToken));
    expect({ status: foreign.status, message: foreign.body.message }).toEqual({ status: 404, message: 'Interview session not found' });
    expect(await EmployerHiringAnswerConfidenceSignal.countDocuments({ interviewId: evaluated.interviewId, questionIndex: 1 })).toBe(0);
    expect(await EmployerHiringAnswerConfidenceSignal.countDocuments({ organizationId: other.organization._id })).toBe(0);
    expect(aiCallsFor(ai.mock, PROMPT_P2D.confidence) - callsBefore).toBe(0);
  });
});

describe('M12 claim verification — POST .../interviews/:interviewId/claim-verification/generate', () => {
  it('[TC-COV-P2D-003] mocked AI provider: owner generates claim alignment; only resolved evidence sources survive, tied to the real artifact ids; summary is server-computed; repeat POST makes no new AI call', async () => {
    const path = `${ivBase(employer, evaluated.interviewId)}/claim-verification`;
    const callsBefore = aiCallsFor(ai.mock, PROMPT_P2D.claims);
    const res = await api().post(`${path}/generate`).set(authHeader(employer.ownerToken));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      generated: true,
      summary: { totalClaims: 3, supported: 1, partiallySupported: 1, unsupported: 0, conflicting: 0, unverifiable: 1 },
      limitations: ['Internal evidence only'],
    });
    const claims = res.body.data.claims as Array<{ claimId: string; questionIndex: number; evidenceSources: Array<{ type: string; sourceArtifactId: string }>; limitation?: string }>;
    expect(claims.map((c) => [c.claimId, c.questionIndex])).toEqual([
      ['c1', 0],
      ['c2', 1],
      ['c3', 2],
    ]);

    const result = await EmployerHiringAssessmentResult.findOne({ interviewId: evaluated.interviewId }).lean();
    const resume = await EmployerCandidateResumeAnalysis.findOne({ candidateId: evaluated.candidate._id, status: EmployerCandidateResumeAnalysisStatus.COMPLETED }).lean();
    expect(claims[0].evidenceSources.map((s) => [s.type, String(s.sourceArtifactId)])).toEqual([['assessment', String(result!._id)]]);
    expect(claims[1].evidenceSources.map((s) => [s.type, String(s.sourceArtifactId)])).toEqual([['resume', String(resume!._id)]]);
    expect(claims[2]).toMatchObject({ evidenceSources: [], limitation: 'No internal source covers this claim' });
    expect(aiCallsFor(ai.mock, PROMPT_P2D.claims) - callsBefore).toBe(1);

    const prompt = JSON.stringify(ai.mock.calls.filter((c) => PROMPT_P2D.claims.test(JSON.stringify(c.body))).pop()?.body);
    expect(prompt).not.toContain(evaluated.candidate.email as string);

    const rows = await EmployerHiringClaimVerification.find({ interviewId: evaluated.interviewId }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'completed', summary: { totalClaims: 3 } });
    expect(String(rows[0].organizationId)).toBe(String(employer.organization._id));

    const again = await api().post(`${path}/generate`).set(authHeader(recruiter.token));
    expect(again.status).toBe(200);
    expect(again.body.data.summary.totalClaims).toBe(3);
    expect(aiCallsFor(ai.mock, PROMPT_P2D.claims) - callsBefore).toBe(1);
    expect(await EmployerHiringClaimVerification.countDocuments({ interviewId: evaluated.interviewId })).toBe(1);
    expect((await api().get(path).set(authHeader(recruiter.token))).body.data).toMatchObject({ generated: true, summary: { totalClaims: 3 } });
  });

  it('[TC-COV-P2D-004] claim-verification generation: unauthenticated 401, member 403, other company 403 on this org path and 404 on its own path; nothing written for the other company', async () => {
    const g = (e: Employer) => `${ivBase(e, evaluated.interviewId)}/claim-verification/generate`;
    const callsBefore = aiCallsFor(ai.mock, PROMPT_P2D.claims);
    expect((await api().post(g(employer))).status).toBe(401);
    expect((await api().post(g(employer)).set(authHeader(member.token))).status).toBe(403);
    expect((await api().post(g(employer)).set(authHeader(other.ownerToken))).status).toBe(403);
    expect((await api().post(g(other)).set(authHeader(other.ownerToken))).status).toBe(404);
    expect(await EmployerHiringClaimVerification.countDocuments({ organizationId: other.organization._id })).toBe(0);
    expect(aiCallsFor(ai.mock, PROMPT_P2D.claims) - callsBefore).toBe(0);
  });
});

describe('M10 skill evolution — POST .../candidates/:candidateId/skill-evolution/refresh', () => {
  let second: PreparedApplication;

  it('[TC-COV-P2D-005] recruiter refreshes skill evolution over skill memory built from two applications; rows persist one per memory skill; re-refresh upserts without duplicates', async () => {
    const h = authHeader(employer.ownerToken);
    second = await preparedApplication(employer, { candidate: evaluated.candidate, jobTitle: 'QA Platform Engineer' });
    for (const app of [evaluated, second]) {
      const g = await api().post(`${app.appBase}/skill-graph/build`).set(h).send({});
      expect(g.status).toBe(200);
      const i = await api().post(`${app.appBase}/skill-intelligence/build`).set(h).send({});
      expect(i.status).toBe(200);
    }
    const candidateBase = `${employer.base}/candidates/${evaluated.candidate._id}`;
    const memory = await api().post(`${candidateBase}/skill-memory/refresh`).set(authHeader(recruiter.token));
    expect(memory.status).toBe(200);
    expect(memory.body.data.built).toBe(true);
    const memoryRows = await EmployerCandidateSkillMemory.find({ candidateId: evaluated.candidate._id }).lean();
    expect(memoryRows.length).toBeGreaterThan(0);

    const res = await api().post(`${candidateBase}/skill-evolution/refresh`).set(authHeader(recruiter.token));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      built: true,
      candidate: { id: String(evaluated.candidate._id), firstName: 'Evaluated' },
      summary: { skillCount: memoryRows.length, staleEvidenceCount: 0 },
    });
    type Skill = { skillNodeId: string; canonicalName: string; trend: string; observationCount: number; applicationCount: number; previous?: unknown; recency: { bucket: string } };
    const skills = res.body.data.skills as Skill[];
    expect(skills).toHaveLength(memoryRows.length);
    // Expected observations per skill node, derived from the persisted 25B rows of BOTH applications.
    const intel = await EmployerApplicationSkillIntelligence.find({ candidateId: evaluated.candidate._id }).lean();
    expect(intel).toHaveLength(2);
    const seen = (id: string) => intel.filter((row) => row.skills.some((e) => String(e.skillNodeId) === id)).length;
    const byName = new Map(skills.map((sk) => [sk.canonicalName, sk]));
    // The three JD skills were observed in both applications. The second application has no assessment evidence and
    // is the latest observation, so the evidence trend is honestly "weaker", never "improved".
    for (const name of ['MongoDB', 'REST', 'TypeScript']) {
      expect(byName.get(name)).toMatchObject({ observationCount: 2, applicationCount: 2, trend: 'weaker_evidence', recency: { bucket: 'recent' } });
    }
    for (const sk of skills) {
      expect(sk.observationCount).toBe(seen(sk.skillNodeId));
      if (sk.observationCount === 1) expect(sk).toMatchObject({ trend: 'first_observation', applicationCount: 1 });
      if (sk.observationCount === 1) expect(sk.previous).toBeUndefined();
    }
    const s = res.body.data.summary;
    expect(s.weakerEvidenceCount).toBe(skills.filter((sk) => sk.trend === 'weaker_evidence').length);
    expect(s.strongerEvidenceCount + s.stableEvidenceCount + s.weakerEvidenceCount).toBe(memoryRows.length);

    const rows = await EmployerCandidateSkillEvolution.find({ candidateId: evaluated.candidate._id }).lean();
    expect(rows).toHaveLength(memoryRows.length);
    expect(rows.every((r) => String(r.organizationId) === String(employer.organization._id))).toBe(true);
    expect(new Set(rows.map((r) => String(r.memoryId)))).toEqual(new Set(memoryRows.map((m) => String(m._id))));

    const again = await api().post(`${candidateBase}/skill-evolution/refresh`).set(authHeader(trainer.token));
    expect(again.status).toBe(200);
    expect(await EmployerCandidateSkillEvolution.countDocuments({ candidateId: evaluated.candidate._id })).toBe(memoryRows.length);
    const read = await api().get(`${candidateBase}/skill-evolution`).set(authHeader(recruiter.token));
    expect(read.status).toBe(200);
    expect(read.body.data.summary.skillCount).toBe(memoryRows.length);
  });

  it('[TC-COV-P2D-006] skill-evolution refresh: unauthenticated 401, member 403, other company 403 on this org path and 404 on its own path; nothing written for the other company', async () => {
    const r = (e: Employer) => `${e.base}/candidates/${evaluated.candidate._id}/skill-evolution/refresh`;
    const before = await EmployerCandidateSkillEvolution.countDocuments({});
    expect((await api().post(r(employer))).status).toBe(401);
    expect((await api().post(r(employer)).set(authHeader(member.token))).status).toBe(403);
    expect((await api().post(r(employer)).set(authHeader(other.ownerToken))).status).toBe(403);
    const foreign = await api().post(r(other)).set(authHeader(other.ownerToken));
    expect({ status: foreign.status, message: foreign.body.message }).toEqual({ status: 404, message: 'Candidate not found' });
    expect(await EmployerCandidateSkillEvolution.countDocuments({})).toBe(before);
    expect(await EmployerCandidateSkillEvolution.countDocuments({ organizationId: other.organization._id })).toBe(0);
  });

  it('[TC-COV-P2D-012] with real skill evidence the organization skill map aggregates it (no candidate identities) and skill search finds the candidate; another company sees none of it', async () => {
    const memoryRows = await EmployerCandidateSkillMemory.find({ organizationId: employer.organization._id }).lean();
    expect(memoryRows.length).toBeGreaterThan(0);
    const map = await api().get(`${employer.base}/talent/skill-map`).set(authHeader(recruiter.token));
    expect(map.status).toBe(200);
    expect(map.body.data.summary).toEqual({
      candidateCountWithSkillMemory: 1,
      uniqueSkillCount: memoryRows.length,
      totalSkillObservations: memoryRows.reduce((sum, m) => sum + m.observationCount, 0),
    });
    expect(map.body.data.skills.find((sk: { canonicalName: string }) => sk.canonicalName === 'MongoDB')).toMatchObject({ candidateCount: 1, observationCount: 2, recentEvidenceCandidateCount: 1 });
    const mapJson = JSON.stringify(map.body);
    expect(mapJson).not.toContain(String(evaluated.candidate._id));
    expect(mapJson).not.toContain('Evaluated');

    const search = await api().get(`${employer.base}/talent/skill-search?search=mongo`).set(authHeader(recruiter.token));
    expect(search.status).toBe(200);
    expect(search.body.data.pagination.total).toBe(1);
    expect(search.body.data.candidates[0].candidate).toEqual({ id: String(evaluated.candidate._id), firstName: 'Evaluated', lastName: 'Candidate' });

    const foreignMap = await api().get(`${other.base}/talent/skill-map`).set(authHeader(other.ownerToken));
    expect(foreignMap.body.data.summary.candidateCountWithSkillMemory).toBe(0);
    const foreignSearch = await api().get(`${other.base}/talent/skill-search?search=mongo`).set(authHeader(other.ownerToken));
    expect(foreignSearch.body.data.pagination.total).toBe(0);
  });
});

describe('M13 knowledge document detail — GET .../knowledge-bases/:knowledgeBaseId/documents/:documentId', () => {
  const kbs = (e: Employer) => `${e.base}/knowledge-bases`;

  it('[TC-COV-P2D-007] a view-only recruiter reads a text and an uploaded document; detail matches the stored row and the parsed-text preview is bounded to 500 characters', async () => {
    const kb = await api().post(kbs(employer)).set(authHeader(trainer.token)).send({ name: 'QA P2D handbook' });
    expect(kb.status).toBe(201);
    const kbId = kb.body.data.id as string;
    const longText = `Retries use exponential backoff. ${'Idempotency keys prevent double charges. '.repeat(40)}`;
    const text = await api().post(`${kbs(employer)}/${kbId}/documents/text`).set(authHeader(trainer.token)).send({ title: 'Retry policy', text: longText });
    expect(text.status).toBe(201);
    const upload = await api()
      .post(`${kbs(employer)}/${kbId}/documents/upload`)
      .set(authHeader(employer.ownerToken))
      .attach('file', Buffer.from('On-call engineers acknowledge pages within five minutes.'), { filename: 'oncall.txt', contentType: 'text/plain' });
    expect(upload.status).toBe(201);

    const res = await api().get(`${kbs(employer)}/${kbId}/documents/${text.body.data.id}`).set(authHeader(recruiter.token));
    expect(res.status).toBe(200);
    const stored = await OrganizationKnowledgeDocument.findById(text.body.data.id).lean();
    expect(res.body.data).toMatchObject({
      id: text.body.data.id,
      title: 'Retry policy',
      sourceType: stored!.sourceType,
      status: 'ready',
      characterCount: stored!.characterCount,
      wordCount: stored!.wordCount,
    });
    expect(res.body.data.parsedTextPreview).toBe(stored!.rawText!.slice(0, 500));
    expect(res.body.data.parsedTextPreview).toHaveLength(500);
    expect(res.body.data).not.toHaveProperty('rawText');
    expect(res.body.data).not.toHaveProperty('parseError');

    const file = await api().get(`${kbs(employer)}/${kbId}/documents/${upload.body.data.id}`).set(authHeader(recruiter.token));
    expect(file.status).toBe(200);
    expect(file.body.data).toMatchObject({ id: upload.body.data.id, originalFileName: 'oncall.txt', mimeType: 'text/plain', status: 'ready' });
    expect(file.body.data.parsedTextPreview).toBe('On-call engineers acknowledge pages within five minutes.');
    expect(JSON.stringify(file.body.data)).not.toMatch(/storedFileName|storageKey|qa-local-storage/i);

    // Archived documents remain readable (status archived), not hidden.
    await api().post(`${kbs(employer)}/${kbId}/documents/${upload.body.data.id}/archive`).set(authHeader(employer.ownerToken)).expect(200);
    const archived = await api().get(`${kbs(employer)}/${kbId}/documents/${upload.body.data.id}`).set(authHeader(recruiter.token));
    expect({ status: archived.status, docStatus: archived.body.data.status }).toEqual({ status: 200, docStatus: 'archived' });
  });

  it('[TC-COV-P2D-008] document detail: unauthenticated 401, member (no question-sets:view) 403, other company 403 on this org path and 404 on its own path', async () => {
    const kb = await api().post(kbs(employer)).set(authHeader(employer.ownerToken)).send({ name: 'QA P2D private KB' });
    const kbId = kb.body.data.id as string;
    const doc = await api().post(`${kbs(employer)}/${kbId}/documents/text`).set(authHeader(employer.ownerToken)).send({ title: 'Confidential', text: 'Org A confidential runbook.' });
    const path = (e: Employer) => `${kbs(e)}/${kbId}/documents/${doc.body.data.id}`;
    expect((await api().get(path(employer))).status).toBe(401);
    expect((await api().get(path(employer)).set(authHeader(member.token))).status).toBe(403);
    const cross = await api().get(path(employer)).set(authHeader(other.ownerToken));
    expect(cross.status).toBe(403);
    const foreign = await api().get(path(other)).set(authHeader(other.ownerToken));
    expect({ status: foreign.status, message: foreign.body.message }).toEqual({ status: 404, message: 'Knowledge base not found' });
    for (const r of [cross, foreign]) expect(JSON.stringify(r.body)).not.toContain('confidential runbook');
  });
});

describe('M15 public scenario session — GET/POST /public/employer-interview-invitations/:token/session/scenarios/:scenarioId', () => {
  let live: PreparedApplication & { token: string; interviewId: string };
  let scenarioId: string;

  /** A second candidate with an in-progress assessment, plus a READY scenario with a generated 3-step plan (mocked AI provider). */
  beforeAll(async () => {
    const sink = captureEmails();
    const app = await invitedApplication(employer, sink, { firstName: 'Scenario' });
    await startAssessment(app.token);
    sink.restore();
    const interview = await Interview.findOne({ employerApplicationId: app.applicationId }).lean();
    live = { ...app, interviewId: interview!._id.toString() };
    const base = `${ivBase(employer, live.interviewId)}/scenarios`;
    const h = authHeader(employer.ownerToken);
    const created = await api()
      .post(base)
      .set(h)
      .send({
        title: 'Overnight API breakage',
        description: 'A partner integration broke after a deploy.',
        category: 'incident',
        difficulty: 'medium',
        context: { situation: 'Partner traffic is failing with 400s since 02:00', candidateRole: 'On-call backend engineer' },
        targetCompetencies: ['API Design', 'Data Modelling'],
        objectives: ['Restore the partner integration'],
      });
    if (created.status !== 201) throw new Error(`scenario create failed: ${created.status} ${JSON.stringify(created.body)}`);
    scenarioId = created.body.data.id;
    const ready = await api().patch(`${base}/${scenarioId}`).set(h).send({ status: 'ready' });
    if (ready.status !== 200) throw new Error(`scenario ready failed: ${ready.status} ${JSON.stringify(ready.body)}`);
    const plan = await api().post(`${base}/${scenarioId}/questions/generate`).set(h);
    if (plan.status !== 200) throw new Error(`scenario plan failed: ${plan.status} ${JSON.stringify(plan.body)}`);
  });

  it('[TC-COV-P2D-009] mocked AI provider (plan only): candidate opens the ready scenario; the first step is returned without hidden rubric/evidence fields and the session starts once (idempotent)', async () => {
    const list = await api().get(pub(live.token, '/session/scenarios'));
    expect(list.status).toBe(200);
    expect(list.body.data.scenarios).toEqual([{ id: scenarioId, title: 'Overnight API breakage', category: 'incident', difficulty: 'medium' }]);

    const res = await api().get(pub(live.token, `/session/scenarios/${scenarioId}`));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      scenario: expect.objectContaining({ title: 'Overnight API breakage', situation: 'Partner traffic is failing with 400s since 02:00', candidateRole: 'On-call backend engineer' }),
      progress: { current: 1, total: 3 },
      completed: false,
      step: { sequence: 1, type: 'opening', questionText: SCENARIO_PLAN_REPLY.questions[0].questionText, difficulty: 'easy' },
    });
    const body = JSON.stringify(res.body);
    for (const hidden of [HIDDEN_EVIDENCE_MARKER, 'targetCompetencies', 'evidenceExpected', 'successEvidence', 'failureSignals', 'objectives']) {
      expect(body).not.toContain(hidden);
    }

    expect((await api().get(pub(live.token, `/session/scenarios/${scenarioId}`))).status).toBe(200);
    const sessions = await EmployerInterviewScenarioSession.find({ scenarioId }).lean();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ status: 'in_progress', currentSequence: 1, responses: [] });
    expect(String(sessions[0].interviewId)).toBe(live.interviewId);
    expect(String(sessions[0].applicationId)).toBe(live.applicationId);
    expect(String(sessions[0].organizationId)).toBe(String(employer.organization._id));
  });

  it('[TC-COV-P2D-010] candidate answers every step in order; responses persist with question snapshots; the last answer completes the session; further answers are 409 and staff see the same responses', async () => {
    const answers = ['Check the deploy diff and the partner error payloads first.', 'Add an optional field instead of renaming the existing one.', 'Roll back now, then roll forward with a compatible change.'];
    for (let i = 0; i < answers.length; i++) {
      const res = await api().post(pub(live.token, `/session/scenarios/${scenarioId}`)).send({ answerText: `  ${answers[i]}  ` });
      expect({ i, status: res.status }).toEqual({ i, status: 200 });
      if (i < answers.length - 1) {
        expect(res.body.data).toMatchObject({ completed: false, progress: { current: i + 2, total: 3 }, step: { sequence: i + 2 } });
      } else {
        expect(res.body.data).toMatchObject({ completed: true, progress: { current: 3, total: 3 } });
        expect(res.body.data.step).toBeUndefined();
      }
    }
    expect((await api().get(pub(live.token, `/session/scenarios/${scenarioId}`))).body.data).toMatchObject({ completed: true });

    const session = await EmployerInterviewScenarioSession.findOne({ scenarioId }).lean();
    expect(session).toMatchObject({ status: 'completed' });
    expect(session!.completedAt).toBeInstanceOf(Date);
    expect(session!.responses.map((r) => [r.questionSequence, r.answerText, r.questionTextSnapshot])).toEqual(
      answers.map((a, i) => [i + 1, a, SCENARIO_PLAN_REPLY.questions[i].questionText])
    );
    expect(session!.responses[2].scenarioUpdateSnapshot).toBe('The rollback window closes in 20 minutes.');

    const again = await api().post(pub(live.token, `/session/scenarios/${scenarioId}`)).send({ answerText: 'One more thing.' });
    expect({ status: again.status, message: again.body.message }).toEqual({ status: 409, message: 'This scenario has already been completed.' });
    expect((await EmployerInterviewScenarioSession.findOne({ scenarioId }).lean())!.responses).toHaveLength(3);

    const staffView = await api().get(`${ivBase(employer, live.interviewId)}/scenarios/${scenarioId}/session`).set(authHeader(recruiter.token));
    expect(staffView.status).toBe(200);
    expect(staffView.body.data).toMatchObject({ started: true, status: 'completed', progress: { current: 3, total: 3 } });
    expect(staffView.body.data.responses).toHaveLength(3);
  });

  it('[TC-COV-P2D-011] scenario isolation: another candidate\'s token, another company\'s token and a fabricated token cannot open or answer this scenario (generic 404, nothing written); empty answers are 400', async () => {
    const sink = captureEmails();
    const sameOrgOther = await invitedApplication(employer, sink, { firstName: 'Neighbour' });
    await startAssessment(sameOrgOther.token);
    const foreignOrg = await invitedApplication(other, sink, { firstName: 'Foreign' });
    await startAssessment(foreignOrg.token);
    sink.restore();
    const sessionsBefore = await EmployerInterviewScenarioSession.countDocuments({});

    for (const token of [sameOrgOther.token, foreignOrg.token]) {
      const get = await api().get(pub(token, `/session/scenarios/${scenarioId}`));
      expect(get.status).toBe(404);
      const post = await api().post(pub(token, `/session/scenarios/${scenarioId}`)).send({ answerText: 'Injected answer' });
      expect(post.status).toBe(404);
      expect(get.body.message).toBe(post.body.message);
      expect(JSON.stringify(get.body)).not.toContain('Overnight API breakage');
      expect((await api().get(pub(token, '/session/scenarios'))).body.data.scenarios).toEqual([]);
    }
    const fabricated = 'A'.repeat(43);
    expect((await api().get(pub(fabricated, `/session/scenarios/${scenarioId}`))).status).toBe(404);
    expect((await api().get(pub(live.token, `/session/scenarios/${new Types.ObjectId()}`))).status).toBe(404);
    expect((await api().post(pub(live.token, `/session/scenarios/${scenarioId}`)).send({ answerText: '   ' })).status).toBe(400);
    expect((await api().post(pub(live.token, `/session/scenarios/${scenarioId}`)).send({})).status).toBe(400);

    expect(await EmployerInterviewScenarioSession.countDocuments({})).toBe(sessionsBefore);
    const stored = await EmployerInterviewScenarioSession.findOne({ scenarioId }).lean();
    expect(stored!.responses.map((r) => r.answerText)).not.toContain('Injected answer');
  });
});
