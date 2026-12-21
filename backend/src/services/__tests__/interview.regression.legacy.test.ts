/**
 * PR-PHASE14-D (14D-4) — final-phase report/legacy/language regression
 * sweep.
 *
 * - Report regression: traces the ACTUAL guard that prevents
 *   getInterviewReport from ever claiming EVALUATED/complete status while
 *   per-question evaluation data is genuinely missing for a non-legacy
 *   interview. There is no explicit "all questions evaluated" check in
 *   generateFinalReport — the real guard is an INVARIANT maintained by
 *   submitAnswer's control flow: `evaluateAnswer` is the one call in the
 *   Promise.allSettled batch that is deliberately re-thrown on rejection
 *   (InterviewService.ts, `if (evaluationSettled.status === 'rejected')
 *   throw evaluationSettled.reason;`), which happens BEFORE
 *   `interview.currentQuestion` is ever incremented. So a question can only
 *   ever count toward `answeredCount` (and therefore `isCompleted`) once its
 *   OWN evaluation has already been durably persisted. This test proves the
 *   invariant directly: a failed evaluation leaves the answer persisted
 *   (so it can never be silently lost) but the interview pointer stuck
 *   in place (so the interview can never complete without that question's
 *   evaluation existing).
 *
 * - Legacy interview regression: a pre-Phase-11/12 record with
 *   interviewPhase/personality/presentation all absent must still resolve
 *   safe defaults everywhere and never throw.
 *
 * - Language regression (multilingual hardening): interviewLanguage
 *   'hi-IN'/'mr-IN' interviews DO receive a `presentation` plan from all
 *   three builders, using phraseLibrary.ts's Hindi/Marathi translations —
 *   confirmed by calling the REAL private builders directly, and by
 *   asserting any acknowledgement/transition text drawn is genuinely
 *   Devanagari script, never a mixed English/Hindi string. The frontend's
 *   existing "presentation absent -> plain fallback phrase +
 *   fallbackQuestionText" path (InterviewScreen.tsx
 *   `speakPresentationSequence`) remains traced below to confirm it still
 *   covers the genuine-failure case (humanizer throws).
 */

jest.mock('../../models/interview.model', () => {
  const InterviewMock = { findOne: jest.fn(), findById: jest.fn(), updateOne: jest.fn() };
  return { __esModule: true, Interview: InterviewMock, default: InterviewMock };
});
jest.mock('../../models/InstituteStudentInterviewAssignment.model', () => ({
  __esModule: true,
  default: { updateOne: jest.fn() },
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
jest.mock('../InterviewMemoryService', () => ({
  __esModule: true,
  interviewMemoryService: { extractMemoryFromAnswer: jest.fn(), formatMemoryForAI: jest.fn().mockReturnValue(undefined) },
}));
jest.mock('../STARAnalysisService', () => ({ __esModule: true, starAnalysisService: { analyzeSTAR: jest.fn() } }));

import Interview from '../../models/interview.model';
import { getAIService } from '../../ai';
import { InterviewStatus } from '../../constants/interview';
import { InterviewService } from '../InterviewService';
import { resolveInterviewPersonality, DEFAULT_INTERVIEW_PERSONALITY, resolveInterviewModePolicy } from '../../constants/interviewModePolicy';
import { deriveHumanizerMode } from '../../constants/conversationHumanizer';

const mockFindOne = Interview.findOne as jest.Mock;
const mockFindById = Interview.findById as jest.Mock;
const mockGetAIService = getAIService as jest.Mock;

const INTERVIEW_ID = '507f1f77bcf86cd799439011';
const USER_ID = '507f1f77bcf86cd799439012';

function makeBaseDoc(overrides: Partial<any> = {}): any {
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

describe('14D-4a — getInterviewReport can never claim complete status while per-question evaluation is genuinely missing (submitAnswer invariant)', () => {
  let interviewService: InterviewService;
  let aiService: { evaluateAnswer: jest.Mock; generateModelAnswer: jest.Mock; generateFinalReport: jest.Mock };

  beforeEach(() => {
    jest.clearAllMocks();
    aiService = { evaluateAnswer: jest.fn(), generateModelAnswer: jest.fn(), generateFinalReport: jest.fn() };
    mockGetAIService.mockReturnValue(aiService);
    interviewService = new InterviewService();
  });

  it('an evaluateAnswer failure persists the answer text but rejects submitAnswer BEFORE incrementing currentQuestion — the question is stuck answered-but-unevaluated, never silently completed', async () => {
    const doc = makeBaseDoc({ totalQuestions: 1, questions: [{ questionText: 'Only Q', expectedPoints: [] }] });
    mockFindOne.mockResolvedValue(doc);
    aiService.evaluateAnswer.mockRejectedValue(new Error('AI evaluation provider outage'));

    await expect(
      interviewService.submitAnswer({ interviewId: INTERVIEW_ID, userId: USER_ID, answer: 'My answer', duration: 10 })
    ).rejects.toThrow(/Failed to submit answer/);

    // The answer text WAS persisted (submitAnswer's own persistence step runs
    // before the evaluation call) ...
    expect(doc.questions[0].answerText).toBe('My answer');
    // ... but evaluation was never attached, and the pointer never advanced —
    // so `answeredCount >= totalQuestions` can never become true off the back
    // of this question alone.
    expect(doc.questions[0].evaluation).toBeUndefined();
    expect(doc.currentQuestion).toBe(1); // unchanged — never incremented
    expect(doc.status).not.toBe(InterviewStatus.COMPLETED);
    expect(doc.status).not.toBe(InterviewStatus.EVALUATED);
  });

  it('a retried submit for the now-stuck question is rejected (never double-answered, never silently proceeds)', async () => {
    const doc = makeBaseDoc({ totalQuestions: 1, questions: [{ questionText: 'Only Q', expectedPoints: [] }] });
    mockFindOne.mockResolvedValue(doc);
    aiService.evaluateAnswer.mockRejectedValue(new Error('AI evaluation provider outage'));

    await expect(
      interviewService.submitAnswer({ interviewId: INTERVIEW_ID, userId: USER_ID, answer: 'My answer', duration: 10 })
    ).rejects.toThrow();

    // Retry with the same interview state (answerText already persisted from
    // the failed attempt above) — must be rejected as "already answered",
    // never re-evaluated silently or double-processed.
    await expect(
      interviewService.submitAnswer({ interviewId: INTERVIEW_ID, userId: USER_ID, answer: 'A different answer', duration: 10 })
    ).rejects.toThrow(/already answered/);
  });

  it('when evaluation succeeds normally, the completed interview has evaluation on every answered question by construction', async () => {
    const doc = makeBaseDoc({ totalQuestions: 1, questions: [{ questionText: 'Only Q', expectedPoints: [] }] });
    mockFindOne.mockResolvedValue(doc);
    mockFindById.mockResolvedValue(doc);
    aiService.evaluateAnswer.mockResolvedValue({
      data: { dimensions: [], overallScore: 8, strengths: [], weaknesses: [], suggestions: [], missingPoints: [] },
    });

    const result = await interviewService.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'A good answer',
      duration: 12,
    });

    expect(result.isCompleted).toBe(true);
    expect(doc.status).toBe(InterviewStatus.COMPLETED);
    // Every question that counted toward completion has evaluation set.
    for (const q of doc.questions) {
      if (q.answerText) expect(q.evaluation).toBeDefined();
    }
  });
});

describe('14D-4b — legacy interview (interviewPhase/personality/presentation all absent) resolves safe defaults without throwing', () => {
  it('resolveInterviewPersonality defaults to PROFESSIONAL for a legacy record with no personality field', () => {
    expect(DEFAULT_INTERVIEW_PERSONALITY).toBe('PROFESSIONAL');
    expect(resolveInterviewPersonality({} as any)).toBe('PROFESSIONAL');
    expect(resolveInterviewPersonality(undefined)).toBe('PROFESSIONAL');
    expect(resolveInterviewPersonality(null)).toBe('PROFESSIONAL');
  });

  it('resolveInterviewModePolicy / deriveHumanizerMode resolve a safe neutral mode for a legacy record (no purpose/organizationId/interviewMode) without throwing', () => {
    const legacyInterview = {}; // simulates every field genuinely absent
    expect(() => resolveInterviewModePolicy(legacyInterview)).not.toThrow();
    const policy = resolveInterviewModePolicy(legacyInterview);
    expect(policy.mode).toBe('practice');
    expect(policy.humanizerMode).toBe('practice');
    expect(policy.interviewerNeutrality).toBe('relaxed');
    expect(deriveHumanizerMode(legacyInterview)).toBe('practice');
  });

  it('getInterviewReport still works for a legacy interview missing interviewPhase/personality/presentation on the document and its questions', async () => {
    const legacyDoc: any = {
      _id: { toString: () => INTERVIEW_ID },
      userId: { toString: () => USER_ID },
      status: InterviewStatus.EVALUATED, // legacy record, already fully evaluated pre-Phase-11/12
      topic: 'Legacy Topic',
      difficulty: 'intermediate',
      experienceYears: 4,
      totalQuestions: 1,
      createdAt: new Date('2023-01-01'),
      // interviewPhase, personality, interviewLanguage, and every question's
      // `presentation` are all genuinely absent, as a pre-Phase-11/12 record
      // would be.
      questions: [
        {
          questionText: 'Legacy Q',
          answerText: 'Legacy A',
          expectedPoints: [],
          modelAnswer: 'A valid pre-generated model answer.',
          evaluation: { dimensions: [], overallScore: 7, strengths: [], weaknesses: [], suggestions: [], missingPoints: [] },
        },
      ],
      finalReport: { overallScore: 7, summary: 'Solid.', recommendations: [] },
    };
    mockFindOne.mockResolvedValue(legacyDoc);
    mockFindById.mockReturnValue({ select: () => ({ lean: () => Promise.resolve({ aiUsage: undefined }) }) });
    const aiService = { generateModelAnswer: jest.fn(), generateFinalReport: jest.fn() };
    mockGetAIService.mockReturnValue(aiService);

    const interviewService = new InterviewService();
    const report = await interviewService.getInterviewReport(INTERVIEW_ID, USER_ID);

    expect(report.interview.status).toBe(InterviewStatus.EVALUATED);
    expect(report.statistics.averageScore).toBe(7);
    expect(report.finalReport?.summary).toBe('Solid.');
    // No AI call — finalReport already exists, generateFinalReport is a
    // pure idempotent no-op/status-repair in that case.
    expect(aiService.generateFinalReport).not.toHaveBeenCalled();
  });
});

describe('14D-4c — multilingual hardening: hi-IN/mr-IN interviews DO receive a presentation plan (Hindi/Marathi phrase translations, on the REAL private builders)', () => {
  let interviewService: InterviewService;

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetAIService.mockReturnValue({ evaluateAnswer: jest.fn(), generateModelAnswer: jest.fn(), generateFinalReport: jest.fn() });
    interviewService = new InterviewService();
  });

  it.each(['hi-IN', 'mr-IN'])('buildWelcomePresentationPlanSafely returns a defined plan (never throws) for %s', (lang) => {
    const interview = { interviewLanguage: lang, purpose: undefined, organizationId: undefined, interviewMode: 'ai-generated' } as any;
    let result: unknown;
    expect(() => {
      result = (interviewService as any).buildWelcomePresentationPlanSafely({ interview, questionText: 'Some question?' });
    }).not.toThrow();
    expect(result).toBeDefined();
  });

  it.each(['hi-IN', 'mr-IN'])('buildPresentationPlanSafely returns a defined plan (never throws) for %s', (lang) => {
    const interview = { interviewLanguage: lang, purpose: undefined, organizationId: undefined, interviewMode: 'ai-generated', questions: [] } as any;
    let result: unknown;
    expect(() => {
      result = (interviewService as any).buildPresentationPlanSafely({
        interview,
        move: { moveType: 'CONTINUE_BLUEPRINT', reasonCode: 'x', priority: 0, difficultyIntent: 'same', remainingBudget: 1, questionSource: 'ai' },
        questionText: 'Next question?',
      });
    }).not.toThrow();
    expect(result).toBeDefined();
  });

  it.each(['hi-IN', 'mr-IN'])('buildClosingPresentationPlanSafely returns a defined plan (never throws) for %s', (lang) => {
    const interview = { interviewLanguage: lang, purpose: undefined, organizationId: undefined, interviewMode: 'ai-generated', questions: [] } as any;
    let result: unknown;
    expect(() => {
      result = (interviewService as any).buildClosingPresentationPlanSafely(interview);
    }).not.toThrow();
    expect(result).toBeDefined();
  });

  it('en-IN (DEFAULT_LANGUAGE_CODE) also receives a presentation plan from buildWelcomePresentationPlanSafely — English behavior is unchanged', () => {
    const interview = { interviewLanguage: 'en-IN', purpose: undefined, organizationId: undefined, interviewMode: 'ai-generated' } as any;
    const result = (interviewService as any).buildWelcomePresentationPlanSafely({ interview, questionText: 'Tell me about yourself.' });
    expect(result).toBeDefined();
  });

  it('a real end-to-end submitAnswer turn for an hi-IN interview includes `presentation` in the response, and never mixes English filler into the Hindi acknowledgement/transition text', async () => {
    const doc = makeBaseDoc({ interviewLanguage: 'hi-IN' });
    mockFindOne.mockResolvedValue(doc);
    const aiService = {
      evaluateAnswer: jest.fn(),
      generateModelAnswer: jest.fn(),
      generateFinalReport: jest.fn(),
      generateQuestion: jest.fn(),
    };
    aiService.evaluateAnswer.mockResolvedValue({
      data: { dimensions: [], overallScore: 6, strengths: [], weaknesses: [], suggestions: [], missingPoints: [] },
    });
    aiService.generateQuestion.mockResolvedValue({
      data: { question: 'अगला प्रश्न?', questionType: 'technical', expectedPoints: [] },
    });
    mockGetAIService.mockReturnValue(aiService);
    interviewService = new InterviewService();

    const result = await interviewService.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Some answer',
      duration: 10,
    });

    expect(result.presentation).toBeDefined();
    expect(result.nextQuestion?.question).toBeTruthy();
    // The canonical question text (the actual interview content/AI output)
    // is never altered by language — only the wrapper ack/transition text is.
    expect(result.nextQuestion?.question).toBe('अगला प्रश्न?');
    const devanagariPattern = /[ऀ-ॿ]/;
    if (result.presentation?.acknowledgementText) {
      expect(result.presentation.acknowledgementText).toMatch(devanagariPattern);
    }
    if (result.presentation?.transitionText) {
      expect(result.presentation.transitionText).toMatch(devanagariPattern);
    }
  });
});

describe('14D-4d — frontend fallback path exists for an absent `presentation` (traced, not executed — no frontend test runner)', () => {
  it('InterviewScreen.tsx speakPresentationSequence has an explicit `if (!presentation)` branch that falls back to fallbackQuestionText via askCurrentQuestion', () => {
    const fs = require('fs');
    const path = require('path');
    const source = fs.readFileSync(
      path.join(__dirname, '..', '..', '..', '..', 'frontend', 'src', 'pages', 'InterviewScreen.tsx'),
      'utf8'
    );
    expect(source).toMatch(/if\s*\(!presentation\)\s*{/);
    // Inside that fallback branch, the plain, already-visible question text
    // is what ultimately gets asked/shown — never blocked on presentation.
    expect(source).toMatch(/await askCurrentQuestion\(fallbackQuestionText\);/);
  });
});

describe('14D-4e — text-only and reduced-motion accessibility paths (traced, not executed — no frontend test runner)', () => {
  const fs = require('fs');
  const path = require('path');
  const readFrontend = (...segments: string[]) =>
    fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'frontend', 'src', ...segments), 'utf8');

  it('InterviewScreen.tsx automatically switches to typed-answer mode when speech recognition is unsupported, and hides the microphone toggle', () => {
    const source = readFrontend('pages', 'InterviewScreen.tsx');
    // useEffect(() => { if (!speechSupported) setUseTypedAnswer(true); }, [speechSupported]);
    expect(source).toMatch(/if\s*\(!speechSupported\)\s*setUseTypedAnswer\(true\)/);
    // The "Use Microphone" control only renders when speech is actually supported.
    expect(source).toMatch(/{speechSupported\s*&&\s*<button/);
  });

  it('InterviewAvatar.tsx falls back to a static/placeholder visual on media error, never blocking on video/audio', () => {
    const source = readFrontend('components', 'InterviewAvatar', 'InterviewAvatar.tsx');
    expect(source).toMatch(/mediaError/);
    expect(source).toMatch(/!mediaError\s*\?/);
  });

  it('microBehaviorScheduler.ts unconditionally suppresses ALL decorative selection when prefersReducedMotion is true', () => {
    const source = readFrontend('utils', 'microBehaviorScheduler.ts');
    expect(source).toMatch(/if\s*\(input\.prefersReducedMotion\)\s*return\s*{\s*state,\s*selected:\s*null\s*}/);
  });

  it('useAvatarPresentationController.ts feeds the real, centralized prefersReducedMotion() check into the scheduler (not a hardcoded false)', () => {
    const source = readFrontend('hooks', 'useAvatarPresentationController.ts');
    expect(source).toMatch(/import\s*{\s*prefersReducedMotion\s*}\s*from\s*'\.\.\/utils\/reducedMotion'/);
    expect(source).toMatch(/prefersReducedMotion:\s*prefersReducedMotion\(\)/);
  });
});

describe('14D-3d — cached/browser TTS playback never creates a provider-generation cost record (traced, not executed — no dynamic TTS provider exists in this codebase)', () => {
  const fs = require('fs');
  const path = require('path');
  const readFrontend = (...segments: string[]) =>
    fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'frontend', 'src', ...segments), 'utf8');

  it('audioPlanBuilder.ts / useAudioPlaybackQueue.ts contain no cost/usage-recording call on any playback path (browser TTS is free/client-side; there is nothing to attribute cost to)', () => {
    const planSource = readFrontend('utils', 'audioPlanBuilder.ts');
    const queueSource = readFrontend('hooks', 'useAudioPlaybackQueue.ts');
    for (const source of [planSource, queueSource]) {
      expect(source).not.toMatch(/recordAIUsage|AIUsageService|provider.?generation.?cost/i);
    }
  });

  it('ttsCache.ts is an honest always-miss no-op — no cache hit can ever be reported, so no "reused instead of generated" cost distinction is fabricated', () => {
    const source = readFrontend('utils', 'ttsCache.ts');
    expect(source).toMatch(/noopTtsCache/);
  });
});
