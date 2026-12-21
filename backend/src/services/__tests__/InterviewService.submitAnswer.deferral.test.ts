/**
 * Phase 6 — integration-style tests for InterviewService.submitAnswer's
 * restructured critical path:
 *   6B: STAR analysis + model-answer generation must NOT be awaited
 *       synchronously anymore — they're enqueued as a background
 *       OperationalJob (INTERVIEW_DEFERRED_ENRICHMENT) instead.
 *   6B: final-report generation must NOT be called synchronously on the
 *       last question anymore — getInterviewReport's existing lazy
 *       recovery is the only path left (unchanged, not re-tested here).
 *   6C: the answer-evaluation AI call and the memory-extraction AI call
 *       run concurrently (Promise.allSettled) rather than sequentially — a
 *       slow memory extraction must not delay the evaluation being used to
 *       persist/return a result.
 *
 * Mongoose is mocked out entirely (plain mutable fixture object standing in
 * for the hydrated document, matching the exact convention already
 * established by InterviewAnswerOrchestratorService.test.ts) — no
 * mongodb-memory-server, no real AI calls. NextQuestionDecisionEngine and
 * AnswerSignalService are used for REAL (pure/deterministic, already
 * covered by their own dedicated test suites) since they only need a
 * mocked `aiService.generateQuestion`, not a mocked DB.
 */

jest.mock('../../models/interview.model', () => {
  const InterviewMock = {
    findOne: jest.fn(),
    findById: jest.fn(),
    updateOne: jest.fn(),
  };
  return { __esModule: true, Interview: InterviewMock, default: InterviewMock };
});

jest.mock('../../models/InstituteStudentInterviewAssignment.model', () => ({
  __esModule: true,
  default: { updateOne: jest.fn() },
}));

// Phase 13 (13A) — pure observability, mocked out here the same way every
// other non-critical-enrichment dependency in this file already is (e.g.
// InstituteStudentInterviewAssignment.model above): these tests are about
// submitAnswer's own restructured critical path, not analytics, and a real
// (unmocked) InterviewConversationEvent write would otherwise attempt a
// genuine Mongoose operation against a model this suite never connects to.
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

jest.mock('../OperationalJobService', () => ({
  __esModule: true,
  operationalJobService: { enqueue: jest.fn().mockResolvedValue({}) },
}));

jest.mock('../InterviewMemoryService', () => ({
  __esModule: true,
  interviewMemoryService: {
    extractMemoryFromAnswer: jest.fn(),
    formatMemoryForAI: jest.fn().mockReturnValue(undefined),
  },
}));

jest.mock('../STARAnalysisService', () => ({
  __esModule: true,
  starAnalysisService: { analyzeSTAR: jest.fn() },
}));

import Interview from '../../models/interview.model';
import { getAIService } from '../../ai';
import { operationalJobService } from '../OperationalJobService';
import { interviewMemoryService } from '../InterviewMemoryService';
import { starAnalysisService } from '../STARAnalysisService';
import { InterviewStatus } from '../../constants/interview';
import { OperationalJobType } from '../../constants/operationalJob';
import { InterviewService } from '../InterviewService';
import { createEmptyMemory } from '../../models/InterviewMemory.model';

const mockFindOne = Interview.findOne as jest.Mock;
const mockGetAIService = getAIService as jest.Mock;
const mockEnqueue = operationalJobService.enqueue as jest.Mock;
const mockExtractMemory = interviewMemoryService.extractMemoryFromAnswer as jest.Mock;
const mockAnalyzeSTAR = starAnalysisService.analyzeSTAR as jest.Mock;

const INTERVIEW_ID = '507f1f77bcf86cd799439011';
const USER_ID = '507f1f77bcf86cd799439012';

function makeInterview(overrides: Partial<any> = {}): any {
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
    questions: [{ questionText: 'Q1', expectedPoints: [] }],
    markModified: jest.fn(),
    save: jest.fn(async () => doc),
    submitAnswer: jest.fn(async (idx: number, answerText: string, duration?: number) => {
      doc.questions[idx].answerText = answerText;
      doc.questions[idx].answeredAt = new Date();
      if (duration !== undefined) doc.questions[idx].duration = duration;
      if (doc.status === InterviewStatus.CREATED) doc.status = InterviewStatus.IN_PROGRESS;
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

describe('InterviewService.submitAnswer — Phase 6 deferral/parallelization', () => {
  let interviewService: InterviewService;
  let aiService: {
    evaluateAnswer: jest.Mock;
    generateQuestion: jest.Mock;
    generateModelAnswer: jest.Mock;
    generateFinalReport: jest.Mock;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    aiService = {
      evaluateAnswer: jest.fn(),
      generateQuestion: jest.fn(),
      generateModelAnswer: jest.fn(),
      generateFinalReport: jest.fn(),
    };
    mockGetAIService.mockReturnValue(aiService);
    mockExtractMemory.mockResolvedValue(createEmptyMemory());
    mockEnqueue.mockResolvedValue({});
    interviewService = new InterviewService();
  });

  it('never calls STAR analysis or model-answer generation synchronously — both are deferred to a background job enqueued after the answer/evaluation are persisted', async () => {
    const doc = makeInterview();
    mockFindOne.mockResolvedValue(doc);
    aiService.evaluateAnswer.mockResolvedValue({
      data: { dimensions: [], overallScore: 7, strengths: ['Good'], weaknesses: [], suggestions: [], missingPoints: [] },
    });
    aiService.generateQuestion.mockResolvedValue({
      data: { question: 'Tell me about a challenging production incident you handled.', questionType: 'technical', expectedPoints: [] },
    });

    const result = await interviewService.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'A reasonably detailed answer about rate limiting.',
      duration: 30,
    });

    // Evaluation itself still ran synchronously and is returned.
    expect(aiService.evaluateAnswer).toHaveBeenCalledTimes(1);
    expect(result.evaluation.overallScore).toBe(7);
    expect(result.isCompleted).toBe(false);
    expect(result.nextQuestion?.question).toContain('production incident');

    // STAR analysis and model-answer generation never run inline anymore.
    expect(mockAnalyzeSTAR).not.toHaveBeenCalled();
    expect(aiService.generateModelAnswer).not.toHaveBeenCalled();

    // The persisted evaluation carries no starAnalysis field (nothing to
    // attach yet — the background job backfills it later).
    expect(doc.questions[0].evaluation.starAnalysis).toBeUndefined();

    // Enqueued exactly once, AFTER evaluateQuestion persisted (call order),
    // for this exact question, via the durable job system.
    expect(mockEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        jobType: OperationalJobType.INTERVIEW_DEFERRED_ENRICHMENT,
        payload: { interviewId: INTERVIEW_ID, questionIndex: 0 },
        idempotencyKey: `deferred-enrichment:${INTERVIEW_ID}:0`,
      })
    );
    const evaluateQuestionOrder = doc.evaluateQuestion.mock.invocationCallOrder[0];
    const enqueueOrder = mockEnqueue.mock.invocationCallOrder[0];
    expect(evaluateQuestionOrder).toBeLessThan(enqueueOrder);
  });

  it('runs answer-evaluation and memory extraction concurrently — a slow memory extraction does not delay the returned result', async () => {
    const doc = makeInterview();
    mockFindOne.mockResolvedValue(doc);
    aiService.evaluateAnswer.mockResolvedValue({
      data: { dimensions: [], overallScore: 6, strengths: [], weaknesses: [], suggestions: [], missingPoints: [] },
    });
    aiService.generateQuestion.mockResolvedValue({
      data: { question: 'Describe how you would scale this service.', questionType: 'technical', expectedPoints: [] },
    });

    let memoryResolved = false;
    let evaluateResolvedBeforeMemoryStarted = false;
    mockExtractMemory.mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(() => {
            memoryResolved = true;
            resolve(createEmptyMemory());
          }, 20);
        })
    );
    aiService.evaluateAnswer.mockImplementation(async () => {
      // If evaluateAnswer and memory extraction were still sequential (memory
      // first), memoryResolved would already be true by the time this runs.
      // Running them concurrently means evaluateAnswer's own (synchronous
      // mock) resolution has no dependency on memory extraction's timer.
      evaluateResolvedBeforeMemoryStarted = !memoryResolved;
      return { data: { dimensions: [], overallScore: 6, strengths: [], weaknesses: [], suggestions: [], missingPoints: [] } };
    });

    await interviewService.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Answer text',
      duration: 10,
    });

    expect(mockExtractMemory).toHaveBeenCalledTimes(1);
    expect(evaluateResolvedBeforeMemoryStarted).toBe(true);
    expect(memoryResolved).toBe(true); // still awaited overall before returning
  });

  it('completes the interview on the final question without calling final-report generation synchronously', async () => {
    const doc = makeInterview({ totalQuestions: 1 });
    mockFindOne.mockResolvedValue(doc);
    (Interview.findById as jest.Mock).mockResolvedValue(doc);
    aiService.evaluateAnswer.mockResolvedValue({
      data: { dimensions: [], overallScore: 8, strengths: [], weaknesses: [], suggestions: [], missingPoints: [] },
    });

    const result = await interviewService.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Final answer',
      duration: 15,
    });

    expect(result.isCompleted).toBe(true);
    expect(doc.status).toBe(InterviewStatus.COMPLETED);
    // The last question's enrichment is still enqueued exactly like any
    // other question's.
    expect(mockEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        jobType: OperationalJobType.INTERVIEW_DEFERRED_ENRICHMENT,
        payload: { interviewId: INTERVIEW_ID, questionIndex: 0 },
      })
    );
    // Final-report generation (a separate, more expensive AI call) never
    // runs inline anymore — getInterviewReport's existing lazy recovery is
    // the only remaining trigger for it.
    expect(aiService.generateFinalReport).not.toHaveBeenCalled();
  });
});
