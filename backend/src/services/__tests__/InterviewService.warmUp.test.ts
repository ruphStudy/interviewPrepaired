/**
 * Phase 11 (11A) — unit tests for the optional warm-up exchange:
 * `buildWarmUpPrompt` (pure, deterministic template — no AI call) and
 * `InterviewService.submitWarmUpAnswer` (idempotent, best-effort memory
 * extraction, and — the single highest-risk invariant for this feature —
 * NEVER touches `questions[]`/`currentQuestion`/`totalQuestions`).
 *
 * Mongoose is mocked out entirely (plain mutable fixture object), matching
 * the exact convention already established by
 * InterviewService.presentation.test.ts / InterviewService.submitAnswer
 * .deferral.test.ts.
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

// Phase 13 (13A) — see the identical mock/comment in
// InterviewService.submitAnswer.deferral.test.ts.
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

import Interview from '../../models/interview.model';
import { getAIService } from '../../ai';
import { interviewMemoryService } from '../InterviewMemoryService';
import { InterviewStatus } from '../../constants/interview';
import { InterviewService, buildWarmUpPrompt, shouldOfferWarmUp } from '../InterviewService';
import { createEmptyMemory } from '../../models/InterviewMemory.model';

const mockFindOne = Interview.findOne as jest.Mock;
const mockGetAIService = getAIService as jest.Mock;
const mockExtractMemory = interviewMemoryService.extractMemoryFromAnswer as jest.Mock;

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

describe('buildWarmUpPrompt — deterministic template, never an AI call', () => {
  it('produces a plain string that mentions the role/topic, synchronously (no AI round-trip)', () => {
    const callsBefore = mockGetAIService.mock.calls.length;
    const prompt = buildWarmUpPrompt({ topic: 'Node.js', roleName: 'Backend Engineer' });
    expect(typeof prompt).toBe('string');
    expect(prompt).toContain('Backend Engineer');
    // buildWarmUpPrompt itself never calls getAIService — any prior calls
    // are from this module's own unrelated default-singleton export
    // (`export default new InterviewService()`), not from this function.
    expect(mockGetAIService.mock.calls.length).toBe(callsBefore);
  });

  it('is deterministic — identical input always produces identical output', () => {
    const a = buildWarmUpPrompt({ topic: 'React', experienceLevel: 'senior' });
    const b = buildWarmUpPrompt({ topic: 'React', experienceLevel: 'senior' });
    expect(a).toBe(b);
  });

  it('falls back to `topic` when roleName is absent', () => {
    const prompt = buildWarmUpPrompt({ topic: 'System Design' });
    expect(prompt).toContain('System Design');
  });
});

describe('shouldOfferWarmUp — uploaded-mode skip', () => {
  it('is true for an ai-generated interview', () => {
    expect(shouldOfferWarmUp({ interviewMode: 'ai-generated' })).toBe(true);
  });

  it('is true when interviewMode is absent (defaults to ai-generated behavior)', () => {
    expect(shouldOfferWarmUp({})).toBe(true);
  });

  it('is false for an uploaded-mode interview (personal or institute-assigned — both set interviewMode: "uploaded")', () => {
    expect(shouldOfferWarmUp({ interviewMode: 'uploaded' })).toBe(false);
  });
});

describe('InterviewService.submitWarmUpAnswer', () => {
  let interviewService: InterviewService;
  let aiService: { evaluateAnswer: jest.Mock; generateQuestion: jest.Mock };

  beforeEach(() => {
    jest.clearAllMocks();
    aiService = { evaluateAnswer: jest.fn(), generateQuestion: jest.fn() };
    mockGetAIService.mockReturnValue(aiService);
    mockExtractMemory.mockResolvedValue(createEmptyMemory());
    interviewService = new InterviewService();
  });

  it('never calls evaluateAnswer/generateQuestion, never touches questions[]/currentQuestion/totalQuestions', async () => {
    const doc = makeInterview();
    mockFindOne.mockResolvedValue(doc);
    const originalQuestions = doc.questions;
    const originalCurrentQuestion = doc.currentQuestion;
    const originalTotalQuestions = doc.totalQuestions;

    const result = await interviewService.submitWarmUpAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'I have been building Node.js services for a fintech startup.',
      duration: 12,
    });

    expect(result.alreadyAnswered).toBe(false);
    expect(aiService.evaluateAnswer).not.toHaveBeenCalled();
    expect(aiService.generateQuestion).not.toHaveBeenCalled();
    // Direct identity/length checks — nothing appended, nothing advanced.
    expect(doc.questions).toBe(originalQuestions);
    expect(doc.questions.length).toBe(1);
    expect(doc.currentQuestion).toBe(originalCurrentQuestion);
    expect(doc.totalQuestions).toBe(originalTotalQuestions);
    expect(doc.warmUpAnsweredAt).toBeInstanceOf(Date);
    expect(doc.interviewPhase).toBe('WARM_UP');
  });

  it('calls interviewMemoryService.extractMemoryFromAnswer with the SAME deterministic prompt buildWarmUpPrompt would produce', async () => {
    const doc = makeInterview({ topic: 'Node.js', roleName: 'Backend Engineer' });
    mockFindOne.mockResolvedValue(doc);

    await interviewService.submitWarmUpAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Mostly building backend APIs.',
    });

    expect(mockExtractMemory).toHaveBeenCalledTimes(1);
    const callArg = mockExtractMemory.mock.calls[0][0];
    expect(callArg.question).toBe(buildWarmUpPrompt(doc));
    expect(callArg.answer).toBe('Mostly building backend APIs.');
  });

  it('is idempotent — a second call after warmUpAnsweredAt is already set is a safe no-op (no second memory extraction)', async () => {
    const doc = makeInterview({ warmUpAnsweredAt: new Date('2024-01-01T00:00:00Z') });
    mockFindOne.mockResolvedValue(doc);

    const result = await interviewService.submitWarmUpAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Some answer',
    });

    expect(result.alreadyAnswered).toBe(true);
    expect(mockExtractMemory).not.toHaveBeenCalled();
    expect(doc.save).not.toHaveBeenCalled();
  });

  it('is best-effort — a memory-extraction failure never fails the endpoint (still records warmUpAnsweredAt)', async () => {
    const doc = makeInterview();
    mockFindOne.mockResolvedValue(doc);
    mockExtractMemory.mockRejectedValue(new Error('AI provider unavailable'));

    const result = await interviewService.submitWarmUpAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'An answer despite the AI outage.',
    });

    expect(result.alreadyAnswered).toBe(false);
    expect(doc.warmUpAnsweredAt).toBeInstanceOf(Date);
    expect(doc.save).toHaveBeenCalled();
  });

  it('throws 404 for an interview that does not exist / does not belong to this user', async () => {
    mockFindOne.mockResolvedValue(null);
    await expect(
      interviewService.submitWarmUpAnswer({ interviewId: INTERVIEW_ID, userId: USER_ID, answer: 'x' })
    ).rejects.toMatchObject({ statusCode: 404 });
  });
});
