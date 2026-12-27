/**
 * Unit tests for InterviewAnswerOrchestratorService — the retry-safety wrapper
 * around the legacy InterviewService.submitAnswer. Covers the production-gap
 * scenarios this service exists to close: identical-answer retries, stale
 * question rejection, conflicting-answer rejection, response-loss replay,
 * recovery after a partially-persisted answer, concurrent-retry rejection
 * (both before and after the answer is persisted), uploaded-mode pointer
 * recovery, and final-question retry after completion.
 *
 * Interview documents are modeled as plain mutable objects and `Interview
 * .updateOne` is wired to apply the same $set/$push the real Mongo driver
 * would, so persistence side effects are visible to subsequent
 * `findById`/`findOne` calls exactly like a real database would behave.
 */

jest.mock('../../models/interview.model', () => {
  const InterviewMock = {
    findOne: jest.fn(),
    findById: jest.fn(),
    updateOne: jest.fn(),
  };
  return { __esModule: true, Interview: InterviewMock, default: InterviewMock };
});

jest.mock('../../models/InterviewAnswerRecoveryClaim.model', () => ({
  __esModule: true,
  default: {
    create: jest.fn(),
    updateOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
  },
}));

jest.mock('../../models/InstituteStudentInterviewAssignment.model', () => ({
  __esModule: true,
  default: { updateOne: jest.fn() },
}));

// Phase 13 (13A) — see the identical mock/comment in
// InterviewService.submitAnswer.deferral.test.ts.
jest.mock('../InterviewConversationAnalyticsService', () => ({
  __esModule: true,
  recordEvent: jest.fn().mockResolvedValue(undefined),
  recordMoveDecisionEvents: jest.fn().mockResolvedValue(undefined),
  recordClientTelemetryBatch: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../ai', () => ({
  __esModule: true,
  getAIService: jest.fn(),
}));

// Phase 6 (6D) — recoverInterruptedSubmission now also enqueues the
// deferred-enrichment OperationalJob (lazy-imported, see
// InterviewAnswerOrchestratorService.enqueueDeferredEnrichment). Mocked here
// so that best-effort call never reaches the real (unmocked in this file)
// OperationalJob Mongoose model — it's covered on its own in
// OperationalJobService.test.ts / InterviewService's deferred-enrichment tests.
jest.mock('../OperationalJobService', () => ({
  __esModule: true,
  operationalJobService: { enqueue: jest.fn().mockResolvedValue({}) },
}));

import Interview from '../../models/interview.model';
import InterviewAnswerRecoveryClaim from '../../models/InterviewAnswerRecoveryClaim.model';
import InstituteStudentInterviewAssignment from '../../models/InstituteStudentInterviewAssignment.model';
import { getAIService } from '../../ai';
import { operationalJobService } from '../OperationalJobService';
import { InterviewStatus } from '../../constants/interview';
import { InterviewAnswerOrchestratorService } from '../InterviewAnswerOrchestratorService';

const mockFindOne = Interview.findOne as jest.Mock;
const mockFindById = Interview.findById as jest.Mock;
const mockUpdateOne = Interview.updateOne as jest.Mock;
const mockClaimCreate = InterviewAnswerRecoveryClaim.create as jest.Mock;
const mockClaimUpdateOne = InterviewAnswerRecoveryClaim.updateOne as jest.Mock;
const mockClaimFindOneAndUpdate = InterviewAnswerRecoveryClaim.findOneAndUpdate as jest.Mock;
const mockGetAIService = getAIService as jest.Mock;

const INTERVIEW_ID = '507f1f77bcf86cd799439011';
const USER_ID = '507f1f77bcf86cd799439012';

/** Applies a Mongo-style {$set, $push} update object onto a plain JS object in place. */
function applyMongoUpdate(doc: any, update: any) {
  if (update.$set) {
    for (const [path, value] of Object.entries(update.$set)) {
      setPath(doc, path, value);
    }
  }
  if (update.$push) {
    for (const [path, value] of Object.entries(update.$push)) {
      const arr = getPath(doc, path) || [];
      arr.push(value);
      setPath(doc, path, arr);
    }
  }
}
function setPath(obj: any, path: string, value: any) {
  const parts = path.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (cur[key] === undefined) cur[key] = /^\d+$/.test(parts[i + 1]) ? [] : {};
    cur = cur[key];
  }
  cur[parts[parts.length - 1]] = value;
}
function getPath(obj: any, path: string) {
  return path.split('.').reduce((acc, key) => (acc == null ? acc : acc[key]), obj);
}

function makeInterview(overrides: Partial<any> = {}): any {
  return {
    _id: { toString: () => INTERVIEW_ID },
    userId: { toString: () => USER_ID },
    status: InterviewStatus.IN_PROGRESS,
    currentQuestion: 1,
    totalQuestions: 2,
    interviewMode: 'ai-generated',
    organizationId: undefined,
    experienceYears: 3,
    topic: 'Node.js',
    difficulty: 'intermediate',
    questions: [{ questionText: 'Q1', questionType: 'technical', expectedPoints: [] }],
    ...overrides,
  };
}

/** Wires Interview.findOne/findById/updateOne to a single shared, mutable doc. */
function wireInterviewStore(doc: any) {
  mockFindOne.mockResolvedValue(doc);
  mockFindById.mockImplementation(() => Promise.resolve(doc));
  mockUpdateOne.mockImplementation((_filter: any, update: any) => {
    applyMongoUpdate(doc, update);
    return Promise.resolve({ acknowledged: true, matchedCount: 1, modifiedCount: 1 });
  });
  return doc;
}

describe('InterviewAnswerOrchestratorService.submitAnswer', () => {
  let core: { submitAnswer: jest.Mock; getInterviewReport: jest.Mock };
  let orchestrator: InterviewAnswerOrchestratorService;
  let aiService: { evaluateAnswer: jest.Mock; generateQuestion: jest.Mock };

  beforeEach(() => {
    jest.clearAllMocks();
    core = { submitAnswer: jest.fn(), getInterviewReport: jest.fn().mockResolvedValue({}) };
    aiService = { evaluateAnswer: jest.fn(), generateQuestion: jest.fn() };
    mockGetAIService.mockReturnValue(aiService);
    (InstituteStudentInterviewAssignment.updateOne as jest.Mock).mockResolvedValue({ acknowledged: true });
    mockClaimUpdateOne.mockResolvedValue({ acknowledged: true });
    orchestrator = new InterviewAnswerOrchestratorService(core as any);
  });

  it('rejects a stale questionNumber that is no longer a valid index (409 INTERVIEW_QUESTION_STALE)', async () => {
    const doc = wireInterviewStore(makeInterview());

    await expect(
      orchestrator.submitAnswer({ interviewId: INTERVIEW_ID, userId: USER_ID, answer: 'anything', duration: 5, questionNumber: 9 })
    ).rejects.toMatchObject({ statusCode: 409, code: 'INTERVIEW_QUESTION_STALE' });
    expect(core.submitAnswer).not.toHaveBeenCalled();
    void doc;
  });

  it('rejects a different-answer retry for an already-answered question (409 INTERVIEW_ANSWER_CONFLICT), never overwriting the saved answer', async () => {
    wireInterviewStore(
      makeInterview({
        currentQuestion: 2,
        questions: [
          { questionText: 'Q1', answerText: 'Answer A', evaluation: { overallScore: 8 } },
          { questionText: 'Q2', questionType: 'technical', expectedPoints: [] },
        ],
      })
    );

    await expect(
      orchestrator.submitAnswer({ interviewId: INTERVIEW_ID, userId: USER_ID, answer: 'Answer B', duration: 5, questionNumber: 1 })
    ).rejects.toMatchObject({ statusCode: 409, code: 'INTERVIEW_ANSWER_CONFLICT' });
    expect(core.submitAnswer).not.toHaveBeenCalled();
  });

  it('replays the persisted result for an identical-answer retry after progression (response-loss replay), with zero additional AI cost', async () => {
    wireInterviewStore(
      makeInterview({
        currentQuestion: 2,
        questions: [
          { questionText: 'Q1', answerText: 'Answer A', evaluation: { overallScore: 8 } },
          { questionText: 'Q2', questionType: 'technical', expectedPoints: [] },
        ],
      })
    );

    const result = await orchestrator.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Answer A',
      duration: 5,
      questionNumber: 1,
    });

    expect(result.evaluation).toEqual({ overallScore: 8 });
    expect(result.nextQuestion?.question).toBe('Q2');
    expect(result.isCompleted).toBe(false);
    expect(core.submitAnswer).not.toHaveBeenCalled();
    expect(aiService.evaluateAnswer).not.toHaveBeenCalled();
    expect(aiService.generateQuestion).not.toHaveBeenCalled();
  });

  it('replays a terminal (completed) interview on an identical-answer retry of the final question, without duplicating the report', async () => {
    wireInterviewStore(
      makeInterview({
        status: InterviewStatus.COMPLETED,
        currentQuestion: 2,
        totalQuestions: 2,
        questions: [
          { questionText: 'Q1', answerText: 'Answer A', evaluation: { overallScore: 8 } },
          { questionText: 'Q2', answerText: 'Answer B', evaluation: { overallScore: 9 } },
        ],
      })
    );

    const result = await orchestrator.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Answer B',
      duration: 5,
      questionNumber: 2,
    });

    expect(result.isCompleted).toBe(true);
    expect(result.evaluation).toEqual({ overallScore: 9 });
    expect(core.submitAnswer).not.toHaveBeenCalled();
    expect(core.getInterviewReport).not.toHaveBeenCalled();
  });

  it('recovers a persisted answer with no evaluation yet by evaluating it directly, without re-entering the legacy submission path', async () => {
    wireInterviewStore(
      makeInterview({
        currentQuestion: 1,
        totalQuestions: 2,
        questions: [{ questionText: 'Q1', answerText: 'Answer A' }],
      })
    );
    mockClaimCreate.mockResolvedValue({});
    aiService.evaluateAnswer.mockResolvedValue({ data: { overallScore: 7, dimensions: [], strengths: [], weaknesses: [], suggestions: [], missingPoints: [] } });
    aiService.generateQuestion.mockResolvedValue({ data: { question: 'What is closures in JS?', questionType: 'technical', expectedPoints: [] } });

    const result = await orchestrator.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Answer A',
      duration: 5,
      questionNumber: 1,
    });

    expect(core.submitAnswer).not.toHaveBeenCalled();
    expect(aiService.evaluateAnswer).toHaveBeenCalledTimes(1);
    expect(aiService.generateQuestion).toHaveBeenCalledTimes(1);
    expect(result.evaluation.overallScore).toBe(7);
    expect(result.nextQuestion?.question).toBe('What is closures in JS?');
    expect(result.isCompleted).toBe(false);
    expect(mockClaimUpdateOne).toHaveBeenCalledWith(
      expect.objectContaining({ questionIndex: 0 }),
      expect.objectContaining({ $set: expect.objectContaining({ status: 'completed' }) })
    );
    // Phase 6 (6D) — recovering a persisted-but-unevaluated answer now also
    // enqueues the SAME deferred-enrichment job the normal submitAnswer path
    // uses (closing the pre-Phase-6 gap where this recovery path never ran
    // STAR/model-answer generation at all), keyed identically so a duplicate
    // enqueue from either path is a safe no-op.
    expect(operationalJobService.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: { interviewId: INTERVIEW_ID, questionIndex: 0 },
        idempotencyKey: `deferred-enrichment:${INTERVIEW_ID}:0`,
      })
    );
  });

  it('tags the recovery-path regenerated question the same way as the normal next-question path (Phase 1 + Phase 3 question metadata, via the real NextQuestionDecisionEngine)', async () => {
    const doc = wireInterviewStore(
      makeInterview({
        currentQuestion: 1,
        // Deliberately well above the Phase 3 low-budget-pressure threshold
        // (default 2) so this test exercises ordinary coverage-gap
        // progression rather than budget-pressure progression.
        totalQuestions: 8,
        questions: [{ questionText: 'Q1', answerText: 'Answer A' }],
        competencyCoverage: {
          items: [
            { competencyName: 'System Design', coveragePercentage: 0, questionCount: 0, evidenceCount: 0 },
            { competencyName: 'Communication', coveragePercentage: 50, questionCount: 2, evidenceCount: 1 },
          ],
          overallCoverage: 25,
          leastCoveredCompetency: 'System Design',
          lastUpdated: new Date(),
        },
        difficultyTracking: { currentLevel: 4, startingLevel: 3, adjustmentHistory: [], rollingAverageScore: 7, confidenceLevel: 60 },
      })
    );
    mockClaimCreate.mockResolvedValue({});
    aiService.evaluateAnswer.mockResolvedValue({ data: { overallScore: 7, dimensions: [], strengths: [], weaknesses: [], suggestions: [], missingPoints: [] } });
    aiService.generateQuestion.mockResolvedValue({ data: { question: 'Design a rate limiter.', questionType: 'system-design', expectedPoints: [] } });

    await orchestrator.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Answer A',
      duration: 5,
      questionNumber: 1,
    });

    const pushedQuestion = doc.questions[1];
    expect(pushedQuestion).toMatchObject({
      questionText: 'Design a rate limiter.',
      questionSource: 'blueprint',
      competencyName: 'System Design',
      sourceReasonCode: 'blueprint_progression',
      difficultyAtGeneration: 'advanced',
    });
    // Phase 3: the recovery path now tags via the SAME NextQuestionDecisionEngine
    // the normal next-question path uses — not a separate reimplementation.
    expect(pushedQuestion.decision).toMatchObject({ moveType: 'CONTINUE_BLUEPRINT', reasonCode: 'blueprint_progression' });
  });

  it('end-to-end: a meaningful unresolved claim drives the decision engine to CLAIM_PROBE, constrains the AI generateQuestion call with an explicit moveDirective (not just the old loose priorityCompetency hint), and tags the persisted question with the decision metadata', async () => {
    const doc = wireInterviewStore(
      makeInterview({
        currentQuestion: 1,
        totalQuestions: 8,
        questions: [{ questionText: 'Tell me about a major project you led.', answerText: 'I led a project that increased revenue by 40% for our team.', competencyName: 'Leadership' }],
        claimVerification: {
          claims: [
            {
              claim: 'Increased revenue by 40% for our team',
              claimType: 'achievement',
              questionNumber: 1,
              confidence: 85,
              verificationStatus: 'unverified',
              suggestedFollowUps: [],
              followUpAsked: false,
              timestamp: new Date(),
            },
          ],
          totalClaims: 1,
          unverifiedCount: 1,
          verifiedCount: 0,
          highPriorityClaims: [],
          lastUpdated: new Date(),
        },
      })
    );
    mockClaimCreate.mockResolvedValue({});
    aiService.evaluateAnswer.mockResolvedValue({ data: { overallScore: 7, dimensions: [], strengths: [], weaknesses: [], suggestions: [], missingPoints: [] } });
    aiService.generateQuestion.mockResolvedValue({
      data: { question: 'Can you walk me through exactly how you drove that 40% revenue increase?', questionType: 'behavioral', expectedPoints: [] },
    });

    await orchestrator.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'I led a project that increased revenue by 40% for our team.',
      duration: 5,
      questionNumber: 1,
    });

    // The AI generator was given an explicit, move-specific directive
    // referencing the claim — not just the old loose priorityCompetency hint.
    expect(aiService.generateQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        moveType: 'CLAIM_PROBE',
        moveDirective: expect.stringContaining('Increased revenue by 40%'),
      }),
      expect.anything()
    );

    const pushedQuestion = doc.questions[1];
    expect(pushedQuestion).toMatchObject({
      questionSource: 'claim_probe',
      sourceReasonCode: 'unresolved_claim',
    });
    expect(pushedQuestion.decision).toMatchObject({ moveType: 'CLAIM_PROBE', reasonCode: 'unresolved_claim' });

    // The probed claim is marked followUpAsked so it is never re-suggested.
    expect(doc.claimVerification.claims[0].followUpAsked).toBe(true);
  });

  it('Phase 4 recovery-consistency: a strong/deep answer with a production claim hint drives the SAME decision engine to SCENARIO with a "harder" difficultyIntent on the recovery path (not just the trivial CONTINUE_BLUEPRINT case above)', async () => {
    const doc = wireInterviewStore(
      makeInterview({
        currentQuestion: 1,
        totalQuestions: 8,
        questions: [
          {
            questionText: 'How do you use caching in your backend systems?',
            answerText: 'I personally scaled our Redis cluster to handle 10x more traffic during peak load.',
            competencyName: 'Caching',
          },
        ],
        competencyCoverage: {
          items: [
            { competencyName: 'Caching', coveragePercentage: 20, questionCount: 1, evidenceCount: 1 },
            { competencyName: 'Databases', coveragePercentage: 0, questionCount: 0, evidenceCount: 0 },
          ],
          overallCoverage: 10,
          leastCoveredCompetency: 'Databases',
          lastUpdated: new Date(),
        },
        difficultyTracking: { currentLevel: 3, startingLevel: 3, adjustmentHistory: [], rollingAverageScore: 0, confidenceLevel: 50 },
      })
    );
    mockClaimCreate.mockResolvedValue({});
    aiService.evaluateAnswer.mockResolvedValue({
      data: {
        overallScore: 9,
        dimensions: [],
        strengths: [],
        weaknesses: [],
        suggestions: [],
        missingPoints: [],
        pointComparison: [{ expectedPoint: 'caching strategy', status: 'covered', candidateEvidence: 'Scaled Redis cluster', evaluatorReason: 'r', improvementPoint: '' }],
      },
    });
    aiService.generateQuestion.mockResolvedValue({
      data: { question: 'What would you check first if your Redis cache became temporarily unavailable during a traffic spike?', questionType: 'system-design', expectedPoints: [] },
    });

    await orchestrator.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'I personally scaled our Redis cluster to handle 10x more traffic during peak load.',
      duration: 5,
      questionNumber: 1,
    });

    const pushedQuestion = doc.questions[1];
    expect(pushedQuestion.decision).toMatchObject({ moveType: 'SCENARIO', difficultyIntent: 'harder' });
    expect(pushedQuestion.questionSource).toBe('scenario');
    // The generation call received the SAME moveDirective-building path the
    // normal (non-recovery) next-question flow uses — a "harder" clause
    // riding on the SCENARIO production-dimension directive, not a generic
    // fallback prompt.
    expect(aiService.generateQuestion).toHaveBeenCalledWith(
      expect.objectContaining({
        moveType: 'SCENARIO',
        moveDirective: expect.stringContaining('Raise the technical bar'),
      }),
      expect.anything()
    );
  });

  it('recovers a lost currentQuestion pointer by reusing an already-persisted next question, with zero AI calls (covers post-persist and uploaded-mode retry)', async () => {
    wireInterviewStore(
      makeInterview({
        interviewMode: 'uploaded',
        currentQuestion: 1,
        totalQuestions: 2,
        questions: [
          { questionText: 'Q1', answerText: 'Answer A', evaluation: { overallScore: 6 } },
          { questionText: 'Q2 (pre-loaded)', questionType: 'technical', expectedPoints: [] },
        ],
      })
    );

    const result = await orchestrator.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Answer A',
      duration: 5,
      questionNumber: 1,
    });

    expect(core.submitAnswer).not.toHaveBeenCalled();
    expect(aiService.evaluateAnswer).not.toHaveBeenCalled();
    expect(aiService.generateQuestion).not.toHaveBeenCalled();
    expect(result.nextQuestion?.question).toBe('Q2 (pre-loaded)');
    expect(result.isCompleted).toBe(false);
  });

  it('completes the interview on the final question and never re-runs report generation on a subsequent identical retry', async () => {
    const doc = wireInterviewStore(
      makeInterview({
        currentQuestion: 2,
        totalQuestions: 2,
        questions: [
          { questionText: 'Q1', answerText: 'Answer A', evaluation: { overallScore: 8 } },
          { questionText: 'Q2', answerText: 'Answer B' },
        ],
      })
    );
    aiService.evaluateAnswer.mockResolvedValue({ data: { overallScore: 9, dimensions: [], strengths: [], weaknesses: [], suggestions: [], missingPoints: [] } });

    const result = await orchestrator.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Answer B',
      duration: 5,
      questionNumber: 2,
    });

    // Q2 had an answer but no evaluation yet, so recovery evaluates it once.
    expect(aiService.evaluateAnswer).toHaveBeenCalledTimes(1);
    expect(result.isCompleted).toBe(true);
    expect(doc.status).toBe(InterviewStatus.COMPLETED);
    expect(InstituteStudentInterviewAssignment.updateOne).not.toHaveBeenCalled(); // no organizationId set
    expect(core.getInterviewReport).toHaveBeenCalledTimes(1);
    // Phase 11 — same terminal interviewPhase InterviewService.submitAnswer's
    // own completing branch persists, and the same mode-aware closing plan.
    expect(doc.interviewPhase).toBe('COMPLETED');
    expect(result.presentation?.presentationType).toBe('closing');
    expect(result.presentation?.spokenQuestionText.length).toBeGreaterThan(0);

    // A subsequent identical retry must replay, not regenerate the report —
    // AND (Phase 11) must still surface the closing plan (a genuine retry
    // after a lost response still needs it) without submitting/enqueueing
    // anything a second time.
    const retryResult = await orchestrator.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Answer B',
      duration: 5,
      questionNumber: 2,
    });
    expect(retryResult.isCompleted).toBe(true);
    expect(core.getInterviewReport).toHaveBeenCalledTimes(1);
    expect(core.submitAnswer).not.toHaveBeenCalled();
    expect(retryResult.presentation?.presentationType).toBe('closing');
  });

  it('syncs the institute assignment to completed when a final-question recovery completes an organization-owned interview', async () => {
    wireInterviewStore(
      makeInterview({
        organizationId: { toString: () => 'org-1' },
        currentQuestion: 1,
        totalQuestions: 1,
        questions: [{ questionText: 'Q1', answerText: 'Answer A' }],
      })
    );
    aiService.evaluateAnswer.mockResolvedValue({ data: { overallScore: 9, dimensions: [], strengths: [], weaknesses: [], suggestions: [], missingPoints: [] } });

    const result = await orchestrator.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Answer A',
      duration: 5,
      questionNumber: 1,
    });

    expect(result.isCompleted).toBe(true);
    expect(InstituteStudentInterviewAssignment.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: expect.objectContaining({}) }),
      expect.objectContaining({ $set: expect.objectContaining({ status: 'completed' }) })
    );
    expect(core.getInterviewReport).toHaveBeenCalledTimes(1);
  });

  it('rejects a concurrent duplicate first-time submission with 409 ANSWER_PROCESSING_IN_PROGRESS while the winner is still processing (pre-persistence race)', async () => {
    wireInterviewStore(makeInterview({ currentQuestion: 1, questions: [{ questionText: 'Q1' }] }));

    // First caller wins the claim.
    mockClaimCreate.mockResolvedValueOnce({});
    core.submitAnswer.mockImplementation(() => new Promise(() => {})); // never resolves during this test

    const winnerPromise = orchestrator.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Answer A',
      duration: 5,
      questionNumber: 1,
    });

    // Second caller loses: unique-index violation, and the claim is still
    // fresh ("processing"), so stealing it must fail.
    mockClaimCreate.mockRejectedValueOnce({ code: 11000 });
    mockClaimFindOneAndUpdate.mockResolvedValueOnce(null);

    await expect(
      orchestrator.submitAnswer({ interviewId: INTERVIEW_ID, userId: USER_ID, answer: 'Answer A', duration: 5, questionNumber: 1 })
    ).rejects.toMatchObject({ statusCode: 409, code: 'ANSWER_PROCESSING_IN_PROGRESS' });

    expect(core.submitAnswer).toHaveBeenCalledTimes(1); // only the winner ever reached the legacy path
    void winnerPromise; // intentionally left pending; the process under test doesn't await it
  });

  it('rejects a concurrent duplicate recovery attempt with 409 ANSWER_PROCESSING_IN_PROGRESS while an evaluation is already being recovered (post-persistence race)', async () => {
    wireInterviewStore(
      makeInterview({
        currentQuestion: 1,
        totalQuestions: 2,
        questions: [{ questionText: 'Q1', answerText: 'Answer A' }],
      })
    );

    // Simulate another in-flight recovery already holding the claim.
    mockClaimCreate.mockRejectedValueOnce({ code: 11000 });
    mockClaimFindOneAndUpdate.mockResolvedValueOnce(null);

    await expect(
      orchestrator.submitAnswer({ interviewId: INTERVIEW_ID, userId: USER_ID, answer: 'Answer A', duration: 5, questionNumber: 1 })
    ).rejects.toMatchObject({ statusCode: 409, code: 'ANSWER_PROCESSING_IN_PROGRESS' });

    expect(aiService.evaluateAnswer).not.toHaveBeenCalled();
    expect(core.submitAnswer).not.toHaveBeenCalled();
  });

  // QA-BL-106: the legacy (questionNumber-less) path used to bypass the claim entirely ("unprotected direct
  // pass-through"), which let two concurrent legacy submissions both be evaluated and one fail with a 500. It now
  // derives the current question number and is serialized by the same claim as the questionNumber path.
  it('legacy caller with no questionNumber is serialized on the current question via the same claim (QA-BL-106)', async () => {
    wireInterviewStore(makeInterview({ currentQuestion: 1, questions: [{ questionText: 'Q1' }] }));
    mockClaimCreate.mockResolvedValueOnce({});
    core.submitAnswer.mockResolvedValue({ interview: {}, evaluation: {}, isCompleted: false });
    await orchestrator.submitAnswer({ interviewId: INTERVIEW_ID, userId: USER_ID, answer: 'Answer A', duration: 5 });
    expect(mockClaimCreate).toHaveBeenCalledWith(expect.objectContaining({ questionIndex: 0, status: 'processing' }));
    expect(core.submitAnswer).toHaveBeenCalledTimes(1);
    expect(core.submitAnswer).toHaveBeenCalledWith(expect.objectContaining({ questionNumber: 1, expectedQuestionNumber: 1 }));
  });

  it('a concurrent duplicate legacy submission (no questionNumber) is refused with 409 while the first is processing (QA-BL-106)', async () => {
    wireInterviewStore(makeInterview({ currentQuestion: 1, questions: [{ questionText: 'Q1' }] }));
    mockClaimCreate.mockRejectedValueOnce({ code: 11000 });
    mockClaimFindOneAndUpdate.mockResolvedValueOnce(null);
    await expect(
      orchestrator.submitAnswer({ interviewId: INTERVIEW_ID, userId: USER_ID, answer: 'Answer A', duration: 5 })
    ).rejects.toMatchObject({ statusCode: 409, code: 'ANSWER_PROCESSING_IN_PROGRESS' });
    expect(core.submitAnswer).not.toHaveBeenCalled();
  });

  it('legacy caller falls back to the core unchanged when the current question is already answered (keeps the legacy 400)', async () => {
    wireInterviewStore(makeInterview({ currentQuestion: 1, questions: [{ questionText: 'Q1', answerText: 'Answer A' }] }));
    core.submitAnswer.mockResolvedValue({ interview: {}, evaluation: {}, isCompleted: false });
    await orchestrator.submitAnswer({ interviewId: INTERVIEW_ID, userId: USER_ID, answer: 'Answer A', duration: 5 });
    expect(mockClaimCreate).not.toHaveBeenCalled();
    expect(core.submitAnswer).toHaveBeenCalledWith(expect.not.objectContaining({ expectedQuestionNumber: expect.anything() }));
  });
});
