/**
 * Phase 6 (6D) — unit tests for InterviewService.performDeferredEnrichment,
 * the handler OperationalJobType.INTERVIEW_DEFERRED_ENRICHMENT dispatches
 * to. Covers: idempotency (never re-calls AI once a result already exists),
 * STAR-failure tolerance (never worth a job retry — matches the pre-Phase-6
 * inline call's own "log and move on" semantics), and model-answer-failure
 * retryability (DOES throw TransientOperationalError so the job system
 * retries it, unlike STAR).
 *
 * Mongoose mocked out entirely — same convention as
 * InterviewAnswerOrchestratorService.test.ts / the sibling
 * InterviewService.submitAnswer.deferral.test.ts.
 */

jest.mock('../../models/interview.model', () => {
  const InterviewMock = {
    findById: jest.fn(),
    updateOne: jest.fn(),
  };
  return { __esModule: true, Interview: InterviewMock, default: InterviewMock };
});

jest.mock('../../ai', () => ({
  __esModule: true,
  getAIService: jest.fn(),
}));

jest.mock('../STARAnalysisService', () => ({
  __esModule: true,
  starAnalysisService: { analyzeSTAR: jest.fn() },
}));

import Interview from '../../models/interview.model';
import { getAIService } from '../../ai';
import { starAnalysisService } from '../STARAnalysisService';
import { InterviewService } from '../InterviewService';
import { TransientOperationalError } from '../../utils/operationalError';

const mockFindById = Interview.findById as jest.Mock;
const mockUpdateOne = Interview.updateOne as jest.Mock;
const mockGetAIService = getAIService as jest.Mock;
const mockAnalyzeSTAR = starAnalysisService.analyzeSTAR as jest.Mock;

const INTERVIEW_ID = '507f1f77bcf86cd799439011';

function makeInterview(overrides: Partial<any> = {}): any {
  return {
    _id: { toString: () => INTERVIEW_ID },
    markModified: jest.fn(),
    topic: 'Node.js',
    interviewStyle: 'behavioral',
    interviewLanguage: 'en-IN',
    questions: [
      {
        questionText: 'Tell me about a time you led a team through a crisis.',
        answerText: 'I led my team through a major outage by...',
        expectedPoints: [],
        evaluation: { dimensions: [], overallScore: 7, strengths: [], weaknesses: [], suggestions: [], missingPoints: [] },
      },
    ],
    ...overrides,
  };
}

describe('InterviewService.performDeferredEnrichment', () => {
  let interviewService: InterviewService;
  let aiService: { generateModelAnswer: jest.Mock };

  beforeEach(() => {
    jest.clearAllMocks();
    aiService = { generateModelAnswer: jest.fn() };
    mockGetAIService.mockReturnValue(aiService);
    mockUpdateOne.mockResolvedValue({ acknowledged: true });
    interviewService = new InterviewService();
  });

  it('is a safe no-op when the interview no longer exists', async () => {
    mockFindById.mockResolvedValue(null);
    await expect(interviewService.performDeferredEnrichment(INTERVIEW_ID, 0)).resolves.toBeUndefined();
    expect(mockAnalyzeSTAR).not.toHaveBeenCalled();
    expect(aiService.generateModelAnswer).not.toHaveBeenCalled();
  });

  it('is a safe no-op when the question has no answer yet', async () => {
    mockFindById.mockResolvedValue(makeInterview({ questions: [{ questionText: 'Q', expectedPoints: [] }] }));
    await expect(interviewService.performDeferredEnrichment(INTERVIEW_ID, 0)).resolves.toBeUndefined();
    expect(mockAnalyzeSTAR).not.toHaveBeenCalled();
  });

  it('computes and persists STAR analysis + model answer when both are missing', async () => {
    mockFindById.mockResolvedValue(makeInterview());
    mockAnalyzeSTAR.mockResolvedValue({ overallSTARScore: 8, hasCompleteSTAR: true, situation: {}, task: {}, action: {}, result: {} });
    aiService.generateModelAnswer.mockResolvedValue({ data: 'A complete ideal answer.' });

    await interviewService.performDeferredEnrichment(INTERVIEW_ID, 0);

    expect(mockAnalyzeSTAR).toHaveBeenCalledTimes(1);
    expect(aiService.generateModelAnswer).toHaveBeenCalledTimes(1);
    // STAR persisted via a $exists:false-guarded targeted update.
    expect(mockUpdateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: expect.anything(),
        'questions.0.evaluation.starAnalysis': { $exists: false },
      }),
      expect.objectContaining({ $set: { 'questions.0.evaluation.starAnalysis': expect.any(Object) } })
    );
    // Model answer persisted via resolveExpectedAnswer's own existing update.
    expect(mockUpdateOne).toHaveBeenCalledWith(
      { _id: expect.anything() },
      expect.objectContaining({
        $set: expect.objectContaining({ 'questions.0.modelAnswer': 'A complete ideal answer.' }),
      })
    );
  });

  it('is idempotent — never re-calls AI once STAR analysis and the model answer already exist', async () => {
    mockFindById.mockResolvedValue(
      makeInterview({
        questions: [
          {
            questionText: 'Q',
            answerText: 'A',
            expectedPoints: [],
            modelAnswer: 'Already generated.',
            evaluation: {
              dimensions: [],
              overallScore: 7,
              strengths: [],
              weaknesses: [],
              suggestions: [],
              missingPoints: [],
              starAnalysis: { overallSTARScore: 9, hasCompleteSTAR: true, situation: {}, task: {}, action: {}, result: {} },
            },
          },
        ],
      })
    );

    await interviewService.performDeferredEnrichment(INTERVIEW_ID, 0);

    expect(mockAnalyzeSTAR).not.toHaveBeenCalled();
    expect(aiService.generateModelAnswer).not.toHaveBeenCalled();
    expect(mockUpdateOne).not.toHaveBeenCalled();
  });

  it('a STAR analysis failure is logged and swallowed — never worth a job retry (matches the pre-Phase-6 inline "log and move on" semantics)', async () => {
    mockFindById.mockResolvedValue(makeInterview());
    mockAnalyzeSTAR.mockRejectedValue(new Error('AI provider timeout'));
    aiService.generateModelAnswer.mockResolvedValue({ data: 'A complete ideal answer.' });
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(interviewService.performDeferredEnrichment(INTERVIEW_ID, 0)).resolves.toBeUndefined();

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('Deferred STAR analysis failed'),
      expect.anything()
    );
    consoleErrorSpy.mockRestore();
  });

  it('a model-answer generation failure throws TransientOperationalError so the job is retried (still missing afterward)', async () => {
    mockFindById.mockResolvedValue(makeInterview({ interviewStyle: 'technical' }));
    mockAnalyzeSTAR.mockResolvedValue(null); // not a behavioral style — legitimately nothing to persist
    aiService.generateModelAnswer.mockRejectedValue(new Error('AI provider 500'));

    await expect(interviewService.performDeferredEnrichment(INTERVIEW_ID, 0)).rejects.toBeInstanceOf(TransientOperationalError);
  });

  /**
   * Phase 14B — race-condition scenario 3: "a background OperationalJob
   * (deferred enrichment) processed twice (simulating a worker restart
   * mid-job or a stalled-job reclaim) — must not double-generate STAR/
   * model-answer content, must not double-charge AI usage."
   *
   * The realistic form of "processed twice" this codebase's job system
   * actually supports (verified by reading OperationalJobService.ts):
   * `claimNext`'s atomic findOneAndUpdate(pending->active) makes genuine
   * CONCURRENT double-dispatch of the SAME job row impossible, and
   * `enqueue`'s idempotencyKey unique index prevents a second row for the
   * same interviewId+questionIndex from ever being created. The only real
   * "processed twice" path left is SEQUENTIAL: a partial failure (STAR
   * succeeds and persists, model-answer fails) sends the job back to
   * `pending` via recordFailure, and a later retry calls
   * performDeferredEnrichment again for the SAME interviewId/questionIndex.
   * This simulates exactly that — a fresh `Interview.findById` on the
   * second call correctly observes the first call's persisted STAR result
   * (mocked here by having the second findById return an interview whose
   * question already carries starAnalysis, mirroring what the first call's
   * `$exists:false`-guarded update actually wrote) and must not re-call
   * analyzeSTAR.
   */
  it('is idempotent across two SEQUENTIAL job executions (simulating a retry after a partial first-attempt success) — STAR is computed once, only the still-missing model answer is retried', async () => {
    const firstAttemptInterview = makeInterview({ interviewStyle: 'behavioral' });
    mockFindById.mockResolvedValueOnce(firstAttemptInterview);
    mockAnalyzeSTAR.mockResolvedValueOnce({ overallSTARScore: 8, hasCompleteSTAR: true, situation: {}, task: {}, action: {}, result: {} });
    aiService.generateModelAnswer.mockRejectedValueOnce(new Error('AI provider 500 (transient)'));

    await expect(interviewService.performDeferredEnrichment(INTERVIEW_ID, 0)).rejects.toBeInstanceOf(TransientOperationalError);
    expect(mockAnalyzeSTAR).toHaveBeenCalledTimes(1);
    // STAR was persisted via the $exists:false-guarded update (first call).
    expect(mockUpdateOne).toHaveBeenCalledWith(
      expect.objectContaining({ 'questions.0.evaluation.starAnalysis': { $exists: false } }),
      expect.objectContaining({ $set: { 'questions.0.evaluation.starAnalysis': expect.any(Object) } })
    );

    // Second (retried) execution: a fresh DB read reflects the first call's
    // persisted STAR result — the job system's own re-fetch-per-attempt
    // behavior (performDeferredEnrichment always re-reads via findById,
    // never reuses stale in-memory state across attempts).
    const secondAttemptInterview = makeInterview({
      interviewStyle: 'behavioral',
      questions: [
        {
          ...firstAttemptInterview.questions[0],
          evaluation: {
            ...firstAttemptInterview.questions[0].evaluation,
            starAnalysis: { overallSTARScore: 8, hasCompleteSTAR: true, situation: {}, task: {}, action: {}, result: {} },
          },
        },
      ],
    });
    mockFindById.mockResolvedValueOnce(secondAttemptInterview);
    aiService.generateModelAnswer.mockResolvedValueOnce({ data: 'A complete ideal answer, generated on retry.' });

    await interviewService.performDeferredEnrichment(INTERVIEW_ID, 0);

    // STAR was NEVER re-computed on the retry — still exactly one total call
    // across both executions, i.e. zero duplicate AI cost for STAR, even
    // though the overall job needed two attempts to fully succeed.
    expect(mockAnalyzeSTAR).toHaveBeenCalledTimes(1);
    // The model answer genuinely WAS retried (it legitimately failed on
    // attempt 1 and had nothing valid persisted yet) — two calls total is
    // correct retry behavior, not a duplicate-cost bug. The bug this test
    // guards against is STAR (the part that DID succeed on attempt 1) ever
    // being recomputed, which is asserted above.
    expect(aiService.generateModelAnswer).toHaveBeenCalledTimes(2);
  });
});
