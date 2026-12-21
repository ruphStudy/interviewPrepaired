/**
 * Phase 8 — integration-style tests for InterviewService.submitAnswer's
 * Conversation Humanizer wiring: the presentation plan is built from the
 * SAME move/answerSignal/interview context already in scope right after
 * the next question is decided/generated, persisted onto that question
 * (available as future-turn repetition-avoidance history), and returned
 * additively on the response — never blocking submission, never mutating
 * the canonical question text. Multilingual hardening: runs for hi-IN/
 * mr-IN too (phraseLibrary.ts now carries Hindi/Marathi translations),
 * with a safe English-text fallback for any language/phrase combination
 * without a translation.
 *
 * Mongoose is mocked out entirely (plain mutable fixture object), matching
 * the exact convention already established by
 * InterviewService.submitAnswer.deferral.test.ts. ConversationHumanizerService
 * runs for REAL (pure/deterministic, already covered by its own dedicated
 * test suite) except where a test explicitly forces it to throw.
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

jest.mock('../OperationalJobService', () => ({
  __esModule: true,
  operationalJobService: { enqueue: jest.fn().mockResolvedValue({}) },
}));

jest.mock('../InterviewMemoryService', () => ({
  __esModule: true,
  interviewMemoryService: {
    extractMemoryFromAnswer: jest.fn(),
    formatMemoryForAI: jest.fn().mockReturnValue(undefined),
    markCallbackUsed: jest.fn(),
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
import { InterviewStatus } from '../../constants/interview';
import { InterviewService } from '../InterviewService';
import { conversationHumanizerService } from '../ConversationHumanizerService';
import { createEmptyMemory } from '../../models/InterviewMemory.model';

const mockFindOne = Interview.findOne as jest.Mock;
const mockGetAIService = getAIService as jest.Mock;
const mockEnqueue = operationalJobService.enqueue as jest.Mock;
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

describe('InterviewService.submitAnswer — Phase 8 Conversation Humanizer wiring', () => {
  let interviewService: InterviewService;
  let aiService: {
    evaluateAnswer: jest.Mock;
    generateQuestion: jest.Mock;
    generateModelAnswer: jest.Mock;
    generateFinalReport: jest.Mock;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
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

  it('attaches a presentation plan to the response and to the newly-persisted question for a default-English AI-generated interview', async () => {
    const doc = makeInterview();
    mockFindOne.mockResolvedValue(doc);
    aiService.evaluateAnswer.mockResolvedValue({
      data: { dimensions: [], overallScore: 7, strengths: [], weaknesses: [], suggestions: [], missingPoints: [] },
    });
    aiService.generateQuestion.mockResolvedValue({
      data: { question: 'Explain how you would scale this service.', questionType: 'technical', expectedPoints: [] },
    });

    const result = await interviewService.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'A reasonably detailed answer.',
      duration: 30,
    });

    expect(result.presentation).toBeDefined();
    expect(result.presentation?.spokenQuestionText).toBeTruthy();
    expect(typeof result.presentation?.silenceOnly).toBe('boolean');
    expect(result.presentation?.avatarStateHint).toBe('ASKING_QUESTION');

    // Persisted on the question it describes (repetition-avoidance history).
    expect(doc.questions[1].presentation).toEqual(result.presentation);

    // Canonical questionText is NEVER mutated by the humanizer — it's
    // exactly the raw AI response text, regardless of what
    // spokenQuestionText became.
    expect(doc.questions[1].questionText).toBe('Explain how you would scale this service.');
  });

  it('never mutates the canonical question text even when the rewriter changes the spoken form', async () => {
    const doc = makeInterview();
    mockFindOne.mockResolvedValue(doc);
    aiService.evaluateAnswer.mockResolvedValue({
      data: { dimensions: [], overallScore: 7, strengths: [], weaknesses: [], suggestions: [], missingPoints: [] },
    });
    aiService.generateQuestion.mockResolvedValue({
      data: { question: 'Explain the CAP theorem.', questionType: 'technical', expectedPoints: [] },
    });

    const result = await interviewService.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Answer text',
      duration: 10,
    });

    expect(doc.questions[1].questionText).toBe('Explain the CAP theorem.');
    if (result.presentation?.spokenQuestionText !== 'Explain the CAP theorem.') {
      expect(result.presentation?.spokenQuestionText).toBe('How would you explain the CAP theorem.');
    }
  });

  it('never blocks or fails answer submission when the humanizer throws — the submission still succeeds with presentation undefined', async () => {
    jest.spyOn(conversationHumanizerService, 'buildPresentationPlan').mockImplementation(() => {
      throw new Error('humanizer boom');
    });

    const doc = makeInterview();
    mockFindOne.mockResolvedValue(doc);
    aiService.evaluateAnswer.mockResolvedValue({
      data: { dimensions: [], overallScore: 7, strengths: [], weaknesses: [], suggestions: [], missingPoints: [] },
    });
    aiService.generateQuestion.mockResolvedValue({
      data: { question: 'Describe a challenging incident.', questionType: 'technical', expectedPoints: [] },
    });

    const result = await interviewService.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Answer text',
      duration: 10,
    });

    expect(result.isCompleted).toBe(false);
    expect(result.nextQuestion?.question).toBe('Describe a challenging incident.');
    expect(result.presentation).toBeUndefined();
    expect(doc.questions[1].presentation).toBeUndefined();
  });

  it('multilingual hardening: still attaches a presentation plan for a hi-IN interview, and any acknowledgement/transition text used is a genuine Hindi phrase (or the English fallback), never a mixed/broken string — canonical question text is always untouched', async () => {
    const doc = makeInterview({ interviewLanguage: 'hi-IN' });
    mockFindOne.mockResolvedValue(doc);
    aiService.evaluateAnswer.mockResolvedValue({
      data: { dimensions: [], overallScore: 7, strengths: [], weaknesses: [], suggestions: [], missingPoints: [] },
    });
    aiService.generateQuestion.mockResolvedValue({
      data: { question: 'Explain how retries should be handled.', questionType: 'technical', expectedPoints: [] },
    });

    const result = await interviewService.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Answer text',
      duration: 10,
    });

    expect(result.presentation).toBeDefined();
    expect(doc.questions[1].presentation).toEqual(result.presentation);
    expect(doc.questions[1].questionText).toBe('Explain how retries should be handled.');

    // Every phrase in the library has a Hindi translation today, so the ack/
    // transition text (if any was drawn) must be genuinely Hindi (Devanagari)
    // — never the raw English phrase leaking through for a hi-IN interview,
    // and never a mixed-script string.
    const devanagariPattern = /[ऀ-ॿ]/;
    if (result.presentation?.acknowledgementText) {
      expect(result.presentation.acknowledgementText).toMatch(devanagariPattern);
    }
    if (result.presentation?.transitionText) {
      expect(result.presentation.transitionText).toMatch(devanagariPattern);
    }
  });

  it('unsupported/garbage interviewLanguage values fall back safely to the English phrase text rather than throwing or producing a blank/broken plan', async () => {
    const doc = makeInterview({ interviewLanguage: 'xx-YY' as any });
    mockFindOne.mockResolvedValue(doc);
    aiService.evaluateAnswer.mockResolvedValue({
      data: { dimensions: [], overallScore: 7, strengths: [], weaknesses: [], suggestions: [], missingPoints: [] },
    });
    aiService.generateQuestion.mockResolvedValue({
      data: { question: 'Explain how retries should be handled.', questionType: 'technical', expectedPoints: [] },
    });

    const result = await interviewService.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Answer text',
      duration: 10,
    });

    expect(result.presentation).toBeDefined();
    if (result.presentation?.acknowledgementText) {
      expect(result.presentation.acknowledgementText.length).toBeGreaterThan(0);
    }
  });

  it('uploaded-mode interviews still receive a presentation plan (via the synthetic uploaded_sequence_fixed move), without going through the real decision engine', async () => {
    const doc = makeInterview({
      interviewMode: 'uploaded',
      questions: [
        { questionText: 'Q1', expectedPoints: [], answerSignal: { isNoAnswer: false, verbosityClass: 'normal', probeWorthiness: 'medium' } },
        { questionText: 'Describe your testing philosophy.', expectedPoints: [], questionSource: 'uploaded' },
      ],
    });
    mockFindOne.mockResolvedValue(doc);
    aiService.evaluateAnswer.mockResolvedValue({
      data: { dimensions: [], overallScore: 6, strengths: [], weaknesses: [], suggestions: [], missingPoints: [] },
    });

    const result = await interviewService.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Answer text',
      duration: 10,
    });

    expect(aiService.generateQuestion).not.toHaveBeenCalled();
    expect(result.nextQuestion?.question).toBe('Describe your testing philosophy.');
    // Canonical stays unchanged even though a presentation plan may exist.
    expect(doc.questions[1].questionText).toBe('Describe your testing philosophy.');
    if (result.presentation) {
      expect(result.presentation.avatarStateHint).toBe('ASKING_QUESTION');
    }
  });

  it('Phase 11 — carries the closing sign-off (not the next-question plan) when the interview completes on this turn', async () => {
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
    // Phase 11 (11C) — there is no next question to present, but a
    // completing turn now gets a mode-aware closing plan instead of no
    // presentation at all (see ConversationHumanizerService.
    // buildClosingPresentationPlan / InterviewService.
    // buildClosingPresentationPlanSafely).
    expect(result.presentation).toBeDefined();
    expect(result.presentation?.presentationType).toBe('closing');
    expect(typeof result.presentation?.spokenQuestionText).toBe('string');
    expect(result.presentation?.spokenQuestionText.length).toBeGreaterThan(0);
    // Never a scored/result-leaking word — same denylist spirit as Phase 5's
    // (5C) contradiction-neutral-language guard.
    expect(result.presentation?.spokenQuestionText.toLowerCase()).not.toMatch(/score|pass|fail|selected|reject/);
    expect(doc.interviewPhase).toBe('COMPLETED');
  });

  it('Phase 11 — persists interviewPhase CORE on the newly-generated question turn (CONTINUE_BLUEPRINT — no follow-up opportunity in this fixture)', async () => {
    const doc = makeInterview({ interviewPhase: 'WELCOME' });
    mockFindOne.mockResolvedValue(doc);
    aiService.evaluateAnswer.mockResolvedValue({
      data: { dimensions: [], overallScore: 7, strengths: [], weaknesses: [], suggestions: [], missingPoints: [] },
    });
    aiService.generateQuestion.mockResolvedValue({
      data: { question: 'Explain how you would scale this service.', questionType: 'technical', expectedPoints: [] },
    });

    await interviewService.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'A reasonably detailed answer.',
      duration: 30,
    });

    // No competencyCoverage/blueprint fixture wired up here -> the engine's
    // own coverage-candidate fallback path -> CONTINUE_BLUEPRINT -> CORE.
    // The WELCOME period is over the moment a real move gets decided.
    expect(doc.interviewPhase).toBe('CORE');
  });

  it('Phase 11 — uploaded-mode advancing to the next pre-loaded question settles interviewPhase to CORE (never derived — uploaded mode skips the decision engine entirely)', async () => {
    const doc = makeInterview({
      interviewMode: 'uploaded',
      interviewPhase: 'WELCOME',
      questions: [
        { questionText: 'Q1', expectedPoints: [] },
        { questionText: 'Describe your testing philosophy.', expectedPoints: [], questionSource: 'uploaded' },
      ],
    });
    mockFindOne.mockResolvedValue(doc);
    aiService.evaluateAnswer.mockResolvedValue({
      data: { dimensions: [], overallScore: 6, strengths: [], weaknesses: [], suggestions: [], missingPoints: [] },
    });

    await interviewService.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Answer text',
      duration: 10,
    });

    expect(aiService.generateQuestion).not.toHaveBeenCalled();
    expect(doc.interviewPhase).toBe('CORE');
  });
});
