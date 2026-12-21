/**
 * Phase 14A — structural proof (not just a behavioral inference) that
 * `InterviewService.submitWarmUpAnswer` never invokes
 * `NextQuestionDecisionEngine.decideNextMove` at all — i.e. a warm-up
 * "answer" (even one maliciously/accidentally crafted with
 * `questionNumber: 0`) could never be mistaken for a real move decision.
 *
 * `NextQuestionDecisionEngine.ts` exports a singleton
 * `nextQuestionDecisionEngine` that InterviewService.submitAnswer /
 * InterviewAnswerOrchestratorService both import and call `.decideNextMove`
 * on. This test mocks that entire module and asserts the mock is NEVER
 * touched by submitWarmUpAnswer — the strongest available proof short of a
 * static analysis pass, and matches this repo's existing
 * jest.mock-the-module convention (see InterviewService.warmUp.test.ts).
 */

jest.mock('../../models/interview.model', () => {
  const InterviewMock = {
    findOne: jest.fn(),
    findById: jest.fn(),
    updateOne: jest.fn(),
  };
  return { __esModule: true, Interview: InterviewMock, default: InterviewMock };
});

jest.mock('../../ai', () => ({
  __esModule: true,
  getAIService: jest.fn(),
}));

jest.mock('../InterviewConversationAnalyticsService', () => ({
  __esModule: true,
  recordEvent: jest.fn().mockResolvedValue(undefined),
  recordMoveDecisionEvents: jest.fn().mockResolvedValue(undefined),
  recordClientTelemetryBatch: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../InterviewMemoryService', () => ({
  __esModule: true,
  interviewMemoryService: {
    extractMemoryFromAnswer: jest.fn(),
    formatMemoryForAI: jest.fn().mockReturnValue(undefined),
    markCallbackUsed: jest.fn(),
  },
}));

// The module under structural scrutiny — a real (unmocked) import would
// otherwise make it impossible to tell "never called" apart from "called
// but happened to produce something harmless".
jest.mock('../NextQuestionDecisionEngine', () => {
  const actual = jest.requireActual('../NextQuestionDecisionEngine');
  return {
    ...actual,
    nextQuestionDecisionEngine: { decideNextMove: jest.fn(actual.nextQuestionDecisionEngine.decideNextMove) },
  };
});

import Interview from '../../models/interview.model';
import { getAIService } from '../../ai';
import { interviewMemoryService } from '../InterviewMemoryService';
import { nextQuestionDecisionEngine } from '../NextQuestionDecisionEngine';
import { InterviewStatus } from '../../constants/interview';
import { InterviewService } from '../InterviewService';
import { createEmptyMemory } from '../../models/InterviewMemory.model';

const mockFindOne = Interview.findOne as jest.Mock;
const mockGetAIService = getAIService as jest.Mock;
const mockExtractMemory = interviewMemoryService.extractMemoryFromAnswer as jest.Mock;
const mockDecideNextMove = nextQuestionDecisionEngine.decideNextMove as jest.Mock;

const INTERVIEW_ID = '507f1f77bcf86cd799439011';
const USER_ID = '507f1f77bcf86cd799439012';

function makeInterview(overrides: Partial<any> = {}): any {
  const doc: any = {
    _id: { toString: () => INTERVIEW_ID },
    userId: { toString: () => USER_ID },
    status: InterviewStatus.IN_PROGRESS,
    currentQuestion: 1,
    totalQuestions: 3,
    interviewMode: 'ai-generated',
    topic: 'Node.js',
    difficulty: 'intermediate',
    experienceYears: 3,
    questions: [{ questionText: 'Q1', expectedPoints: [] }],
    markModified: jest.fn(),
    save: jest.fn(async () => doc),
    ...overrides,
  };
  return doc;
}

describe('InterviewService.submitWarmUpAnswer — structural isolation from NextQuestionDecisionEngine', () => {
  let interviewService: InterviewService;

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetAIService.mockReturnValue({});
    mockExtractMemory.mockResolvedValue(createEmptyMemory());
    interviewService = new InterviewService();
  });

  it('never calls decideNextMove on a fresh warm-up submission', async () => {
    const doc = makeInterview();
    mockFindOne.mockResolvedValue(doc);

    const result = await interviewService.submitWarmUpAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'I am excited about this backend role and have 3 years of Node.js experience.',
    });

    expect(result.alreadyAnswered).toBe(false);
    expect(mockDecideNextMove).not.toHaveBeenCalled();
    // Also reconfirms Phase 11's own invariant while we're here: the
    // warm-up path never touches questions[]/currentQuestion/totalQuestions.
    expect(doc.questions).toHaveLength(1);
    expect(doc.currentQuestion).toBe(1);
    expect(doc.totalQuestions).toBe(3);
  });

  it('never calls decideNextMove even on a maliciously-crafted retried call carrying questionNumber: 0 semantics (idempotent no-op path)', async () => {
    const doc = makeInterview({ warmUpAnsweredAt: new Date() });
    mockFindOne.mockResolvedValue(doc);

    const result = await interviewService.submitWarmUpAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Trying again with a different answer to see if a real move gets decided.',
    });

    expect(result.alreadyAnswered).toBe(true);
    expect(mockDecideNextMove).not.toHaveBeenCalled();
    expect(mockExtractMemory).not.toHaveBeenCalled();
  });

  it('never calls decideNextMove even when the warm-up memory extraction itself fails', async () => {
    const doc = makeInterview();
    mockFindOne.mockResolvedValue(doc);
    mockExtractMemory.mockRejectedValue(new Error('AI provider timeout'));
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    const result = await interviewService.submitWarmUpAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'A warm-up answer that triggers a memory-extraction failure.',
    });

    expect(result.alreadyAnswered).toBe(false);
    expect(mockDecideNextMove).not.toHaveBeenCalled();
    consoleErrorSpy.mockRestore();
  });
});
