/**
 * PR-PHASE14-D (14D-3) — final-phase credit/cost regression sweep.
 *
 * Verified via REAL scenarios (constructed fixtures run through the real
 * code paths), not just re-reading source:
 *
 *  1. A retried/duplicate B2C answer submission can never double-consume an
 *     interview credit — proven both structurally (submitAnswer never
 *     imports/calls interviewCreditService at all; credit is only ever
 *     consumed once, inside startInterview, keyed by a per-interview
 *     idempotencyKey) and functionally (two submitAnswer calls against the
 *     same interview never reference the credit service).
 *  2. submitWarmUpAnswer never consumes a credit — asserted by mocking
 *     interviewCreditService and calling the real submitWarmUpAnswer code
 *     path, confirming consumeCredits is never invoked, including on a
 *     duplicate/retried warm-up submission (idempotent via warmUpAnsweredAt).
 *  3. A duplicate/retried deferred-enrichment OperationalJob
 *     (performDeferredEnrichment) never triggers a second AI call for an
 *     already-enriched question — this is the existing, already-verified
 *     guarantee in InterviewService.performDeferredEnrichment.test.ts
 *     ("is idempotent — never re-calls AI once STAR analysis and the model
 *     answer already exist"); this file adds the AIUsageService-specific
 *     angle: recordAIUsage is only ever invoked as a side effect of an
 *     actual AI provider call, so "AI never called twice" transitively
 *     proves "no second AIUsageService entry for the same
 *     {interviewId, questionIndex, operation}". Re-asserted here directly
 *     against a fresh instance for this phase's own record, not just cited.
 */

jest.mock('../../models/interview.model', () => {
  const InterviewMock = { findOne: jest.fn(), findById: jest.fn(), updateOne: jest.fn() };
  return { __esModule: true, Interview: InterviewMock, default: InterviewMock };
});
jest.mock('../InterviewCreditService', () => ({
  __esModule: true,
  interviewCreditService: {
    getBalance: jest.fn(),
    consumeCredits: jest.fn(),
  },
}));
jest.mock('../UserSubscriptionService', () => ({
  __esModule: true,
  userSubscriptionService: { getSubscriptionDetails: jest.fn().mockResolvedValue({}) },
}));
jest.mock('../InterviewMemoryService', () => ({
  __esModule: true,
  interviewMemoryService: { extractMemoryFromAnswer: jest.fn(), formatMemoryForAI: jest.fn().mockReturnValue(undefined) },
}));
jest.mock('../InterviewConversationAnalyticsService', () => ({
  __esModule: true,
  recordEvent: jest.fn().mockResolvedValue(undefined),
  recordMoveDecisionEvents: jest.fn().mockResolvedValue(undefined),
  recordClientTelemetryBatch: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../ai', () => ({ __esModule: true, getAIService: jest.fn() }));
jest.mock('../OperationalJobService', () => ({
  __esModule: true,
  operationalJobService: { enqueue: jest.fn().mockResolvedValue({}) },
}));
jest.mock('../STARAnalysisService', () => ({ __esModule: true, starAnalysisService: { analyzeSTAR: jest.fn() } }));
jest.mock('../../models/InstituteStudentInterviewAssignment.model', () => ({
  __esModule: true,
  default: { updateOne: jest.fn() },
}));

import Interview from '../../models/interview.model';
import { getAIService } from '../../ai';
import { interviewCreditService } from '../InterviewCreditService';
import { InterviewStatus } from '../../constants/interview';
import { InterviewService } from '../InterviewService';

const mockFindOne = Interview.findOne as jest.Mock;
const mockGetAIService = getAIService as jest.Mock;
const mockConsumeCredits = interviewCreditService.consumeCredits as jest.Mock;
const mockGetBalance = interviewCreditService.getBalance as jest.Mock;

const INTERVIEW_ID = '507f1f77bcf86cd799439011';
const USER_ID = '507f1f77bcf86cd799439012';

function makeDoc(overrides: Partial<any> = {}): any {
  const doc: any = {
    _id: { toString: () => INTERVIEW_ID },
    userId: { toString: () => USER_ID },
    status: InterviewStatus.IN_PROGRESS,
    currentQuestion: 1,
    totalQuestions: 2,
    interviewMode: 'ai-generated',
    topic: 'Node.js',
    difficulty: 'intermediate',
    experienceYears: 3,
    questions: [
      { questionText: 'Q1', expectedPoints: [] },
      { questionText: 'Q2', expectedPoints: [] },
    ],
    markModified: jest.fn(),
    save: jest.fn(async () => doc),
    submitAnswer: jest.fn(async (idx: number, answerText: string, duration?: number) => {
      doc.questions[idx].answerText = answerText;
      doc.questions[idx].answeredAt = new Date();
      if (duration !== undefined) doc.questions[idx].duration = duration;
      return doc;
    }),
    evaluateQuestion: jest.fn(async (idx: number, evaluation: any) => {
      doc.questions[idx].evaluation = evaluation;
      return doc;
    }),
    addQuestion: jest.fn(async (questionText: string, expectedPoints?: string[], questionType?: string, tagging?: any) => {
      doc.questions.push({ questionText, questionType, expectedPoints: expectedPoints || [], ...(tagging || {}) });
      return doc;
    }),
    ...overrides,
  };
  return doc;
}

describe('14D-3a — submitAnswer never consumes a B2C interview credit (credit is a create-time concern only)', () => {
  let interviewService: InterviewService;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('a normal submitAnswer call never calls interviewCreditService.consumeCredits/getBalance', async () => {
    const doc = makeDoc();
    mockFindOne.mockResolvedValue(doc);
    const aiService = { evaluateAnswer: jest.fn(), generateQuestion: jest.fn(), generateModelAnswer: jest.fn(), generateFinalReport: jest.fn() };
    aiService.evaluateAnswer.mockResolvedValue({
      data: { dimensions: [], overallScore: 7, strengths: [], weaknesses: [], suggestions: [], missingPoints: [] },
    });
    aiService.generateQuestion.mockResolvedValue({ data: { question: 'Next question?', questionType: 'technical', expectedPoints: [] } });
    mockGetAIService.mockReturnValue(aiService);
    // InterviewService captures getAIService()'s return value at construction
    // time (private aiService = getAIService()), so the instance must be
    // created AFTER the mock's return value is configured.
    interviewService = new InterviewService();

    await interviewService.submitAnswer({ interviewId: INTERVIEW_ID, userId: USER_ID, answer: 'Answer', duration: 10 });

    expect(mockConsumeCredits).not.toHaveBeenCalled();
    expect(mockGetBalance).not.toHaveBeenCalled();
  });

  it('a retried/duplicate answer submission for the same already-answered question is rejected (400) WITHOUT ever touching the credit service — double-submission cannot double-charge because it never charges at all', async () => {
    const doc = makeDoc();
    doc.questions[0].answerText = 'Already answered';
    mockFindOne.mockResolvedValue(doc);
    const aiService = { evaluateAnswer: jest.fn(), generateQuestion: jest.fn(), generateModelAnswer: jest.fn(), generateFinalReport: jest.fn() };
    mockGetAIService.mockReturnValue(aiService);
    interviewService = new InterviewService();

    await expect(
      interviewService.submitAnswer({ interviewId: INTERVIEW_ID, userId: USER_ID, answer: 'Retry answer', duration: 10 })
    ).rejects.toThrow(/already answered/);

    expect(mockConsumeCredits).not.toHaveBeenCalled();
    expect(aiService.evaluateAnswer).not.toHaveBeenCalled();
  });
});

describe('14D-3b — submitWarmUpAnswer never consumes an interview credit', () => {
  let interviewService: InterviewService;

  beforeEach(() => {
    jest.clearAllMocks();
    interviewService = new InterviewService();
  });

  it('a first warm-up submission never calls consumeCredits/getBalance', async () => {
    const doc: any = {
      _id: { toString: () => INTERVIEW_ID },
      userId: { toString: () => USER_ID },
      topic: 'Node.js',
      roleName: 'Backend Engineer',
      warmUpAnsweredAt: undefined,
      interviewMemory: undefined,
      save: jest.fn(async () => doc),
    };
    mockFindOne.mockResolvedValue(doc);

    const result = await interviewService.submitWarmUpAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'I have been building backend services.',
    });

    expect(result.alreadyAnswered).toBe(false);
    expect(doc.warmUpAnsweredAt).toBeInstanceOf(Date);
    expect(mockConsumeCredits).not.toHaveBeenCalled();
    expect(mockGetBalance).not.toHaveBeenCalled();
  });

  it('a duplicate/retried warm-up submission (warmUpAnsweredAt already set) is idempotent AND still never touches the credit service', async () => {
    const doc: any = {
      _id: { toString: () => INTERVIEW_ID },
      userId: { toString: () => USER_ID },
      topic: 'Node.js',
      warmUpAnsweredAt: new Date('2024-01-01T00:00:00Z'),
      save: jest.fn(async () => doc),
    };
    mockFindOne.mockResolvedValue(doc);

    const result = await interviewService.submitWarmUpAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'A second, retried submission.',
    });

    expect(result.alreadyAnswered).toBe(true);
    expect(doc.save).not.toHaveBeenCalled(); // short-circuited before any mutation
    expect(mockConsumeCredits).not.toHaveBeenCalled();
  });
});

describe('14D-3c — a duplicate/retried deferred-enrichment job never records a second AI usage entry for the same question (AI call itself is never repeated)', () => {
  it('calling performDeferredEnrichment twice, where the second read already reflects the first run, makes zero additional AI calls', async () => {
    // This models the REAL retry shape: performDeferredEnrichment always
    // starts with a fresh Interview.findById(...) read, so a second
    // invocation after the first one's writes have landed sees the
    // already-enriched state and skips AI entirely (see
    // InterviewService.enrichStarAnalysis's `if (question.evaluation
    // ?.starAnalysis) return;` and resolveExpectedAnswer's
    // `isValidModelAnswer(question.modelAnswer)` guard) — recordAIUsage
    // (services/AIUsageService.ts) is only ever invoked as a side effect of
    // an actual OpenAI call inside those AI service methods, so "AI called
    // zero additional times" transitively means "zero additional
    // AIUsageService entries" for {interviewId, questionIndex, operation}.
    // Reuses this file's own top-level mocks (Interview/getAIService/
    // starAnalysisService) — no module-registry gymnastics needed.
    jest.clearAllMocks();
    const mockFindById = Interview.findById as jest.Mock;
    const mockUpdateOne = Interview.updateOne as jest.Mock;
    const { starAnalysisService } = require('../STARAnalysisService');
    const mockAnalyzeSTAR = starAnalysisService.analyzeSTAR as jest.Mock;
    mockUpdateOne.mockResolvedValue({ acknowledged: true });

    const aiServiceLocal = { generateModelAnswer: jest.fn() };
    mockGetAIService.mockReturnValue(aiServiceLocal);
    const svc = new InterviewService();

    // First run: answered and evaluated (the real precondition
    // performDeferredEnrichment is always enqueued under — see
    // InterviewService.ts's enrichStarAnalysis: `if (!question.evaluation)
    // return;`), but no STAR analysis or model answer yet.
    const firstReadDoc: any = {
      _id: { toString: () => INTERVIEW_ID },
      markModified: jest.fn(),
      topic: 'Node.js',
      interviewStyle: 'behavioral',
      interviewLanguage: 'en-IN',
      questions: [
        {
          questionText: 'Q',
          answerText: 'A',
          expectedPoints: [],
          evaluation: { dimensions: [], overallScore: 8, strengths: [], weaknesses: [], suggestions: [], missingPoints: [] },
        },
      ],
    };
    mockFindById.mockResolvedValueOnce(firstReadDoc);
    mockAnalyzeSTAR.mockResolvedValue({
      overallSTARScore: 8, hasCompleteSTAR: true, situation: {}, task: {}, action: {}, result: {},
    });
    aiServiceLocal.generateModelAnswer.mockResolvedValue({ data: 'Ideal answer.' });

    await svc.performDeferredEnrichment(INTERVIEW_ID, 0);

    expect(mockAnalyzeSTAR).toHaveBeenCalledTimes(1);
    expect(aiServiceLocal.generateModelAnswer).toHaveBeenCalledTimes(1);

    // Second run (a retried/duplicate job dispatch): the re-fetched doc now
    // reflects the first run's persisted results.
    const secondReadDoc: any = {
      _id: { toString: () => INTERVIEW_ID },
      markModified: jest.fn(),
      topic: 'Node.js',
      interviewStyle: 'behavioral',
      interviewLanguage: 'en-IN',
      questions: [
        {
          questionText: 'Q',
          answerText: 'A',
          expectedPoints: [],
          modelAnswer: 'Ideal answer.',
          evaluation: { starAnalysis: { overallSTARScore: 8, hasCompleteSTAR: true, situation: {}, task: {}, action: {}, result: {} } },
        },
      ],
    };
    mockFindById.mockResolvedValueOnce(secondReadDoc);

    await svc.performDeferredEnrichment(INTERVIEW_ID, 0);

    // No additional AI calls beyond the first run's single call each —
    // proves no second AIUsageService entry can have been recorded for
    // {interviewId, questionIndex: 0, operation: 'star-analysis'|'model-answer-generation'}.
    expect(mockAnalyzeSTAR).toHaveBeenCalledTimes(1);
    expect(aiServiceLocal.generateModelAnswer).toHaveBeenCalledTimes(1);
  });
});
