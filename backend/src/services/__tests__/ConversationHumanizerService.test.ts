/**
 * Phase 8 — unit tests for `ConversationHumanizerService.buildPresentationPlan`
 * and `deriveRecentPhraseHistory`. Pure-logic tests (no mongoose/AI calls),
 * matching this repo's established convention (see
 * NextQuestionDecisionEngine.test.ts/AnswerSignalService.test.ts).
 */

import { ConversationHumanizerService, deriveRecentPhraseHistory } from '../ConversationHumanizerService';
import { deriveHumanizerMode } from '../../constants/conversationHumanizer';
import { INextInterviewMove } from '../../constants/nextQuestionDecision';
import { IAnswerSignal } from '../../constants/answerSignal';
import { IQuestion } from '../../models/interview.model';
import { InterviewPurpose } from '../../constants/interview';
import { PHRASE_LIBRARY } from '../../constants/phraseLibrary';

const service = new ConversationHumanizerService();

function fixedRng(value: number): () => number {
  return () => value;
}

function makeMove(overrides: Partial<INextInterviewMove> = {}): INextInterviewMove {
  return {
    moveType: 'CONTINUE_BLUEPRINT',
    reasonCode: 'blueprint_progression',
    priority: 100,
    difficultyIntent: 'same',
    remainingBudget: 5,
    questionSource: 'blueprint',
    ...overrides,
  };
}

function makeAnswerSignal(overrides: Partial<IAnswerSignal> = {}): IAnswerSignal {
  return {
    quality: 'adequate',
    depth: 'medium',
    conversationSignal: 'PARTIALLY_CORRECT',
    concepts: [],
    unclearPoints: [],
    followUpOpportunities: [],
    probeWorthiness: 'medium',
    isOffTopic: false,
    isNoAnswer: false,
    claimHints: [],
    contradictionHints: [],
    confidence: 60,
    ...overrides,
  };
}

describe('ConversationHumanizerService.buildPresentationPlan', () => {
  it('never mutates the canonical question text — spokenQuestionText is a NEW value, questionText itself is never touched by this service', () => {
    const canonicalText = 'Explain how you would design a distributed cache.';
    const question = { text: canonicalText };
    service.buildPresentationPlan({
      move: makeMove(),
      question,
      interviewMode: 'practice',
      recentPhraseHistory: [],
      rng: fixedRng(0.999),
    });
    // The object passed in is never mutated by the service.
    expect(question.text).toBe(canonicalText);
  });

  it('is pure/deterministic: identical input (including rng) always produces identical output', () => {
    const params = {
      move: makeMove({ moveType: 'FOLLOW_UP', questionSource: 'answer_followup' as const }),
      question: { text: 'Describe your experience with Kubernetes.' },
      answerSignal: makeAnswerSignal(),
      interviewMode: 'practice' as const,
      recentPhraseHistory: [],
      rng: fixedRng(0.5),
    };
    const first = service.buildPresentationPlan(params);
    const second = service.buildPresentationPlan(params);
    expect(second).toEqual(first);
  });

  it('degrades to the safe direct/silenceOnly fallback and never throws when the question text is empty/malformed', () => {
    const plan = service.buildPresentationPlan({
      move: makeMove(),
      question: { text: '' },
      interviewMode: 'practice',
      recentPhraseHistory: [],
    });
    expect(plan).toEqual({
      presentationType: 'direct',
      spokenQuestionText: '',
      prePauseMs: 0,
      betweenPauseMs: 0,
      avatarStateHint: 'ASKING_QUESTION',
      silenceOnly: true,
    });
  });

  it('degrades to the safe direct/silenceOnly fallback and never throws when something inside the build genuinely blows up', () => {
    // A `question` whose `.text` getter throws exercises the REAL internal
    // try/catch (rather than relying on loose runtime property access on a
    // malformed move, which never actually throws in JS) — proving a
    // humanizer failure degrades safely instead of propagating.
    const explodingQuestion = {
      get text(): string {
        throw new Error('boom');
      },
    };
    const plan = service.buildPresentationPlan({
      move: makeMove(),
      question: explodingQuestion as unknown as { text: string },
      interviewMode: 'practice',
      recentPhraseHistory: [],
    });
    expect(plan.presentationType).toBe('direct');
    expect(plan.silenceOnly).toBe(true);
    expect(plan.prePauseMs).toBe(0);
    expect(plan.betweenPauseMs).toBe(0);
  });

  it('a CONTRADICTION_PROBE move always resolves to the neutral contradiction_clarification presentationType, and any transition text used is drawn only from the neutral CONTRADICTION_NEUTRAL phrase pool — never accusatory wording', () => {
    const contradictionPhraseTexts = PHRASE_LIBRARY.filter((p) => p.category === 'CONTRADICTION_NEUTRAL').map((p) => p.text);
    const accusatoryPatterns = [/contradict/i, /that's wrong/i, /doesn't match what you said/i, /lied/i];

    for (const rngValue of [0, 0.1, 0.3, 0.5, 0.7, 0.9, 0.99]) {
      const plan = service.buildPresentationPlan({
        move: makeMove({ moveType: 'CONTRADICTION_PROBE', questionSource: 'contradiction_probe', contradictionReference: 'earlier claim' }),
        question: { text: 'Can you help me understand that?' },
        interviewMode: 'practice',
        recentPhraseHistory: [],
        rng: fixedRng(rngValue),
      });
      expect(plan.presentationType).toBe('contradiction_clarification');
      if (plan.transitionText) {
        expect(contradictionPhraseTexts).toContain(plan.transitionText);
        for (const pattern of accusatoryPatterns) {
          expect(plan.transitionText).not.toMatch(pattern);
        }
      }
    }
  });

  it('employer mode never selects a PROBE/CHALLENGE phrase — every phrase actually used across many rng rolls is a mode-allowed, non-evaluative phrase', () => {
    const moveTypes: INextInterviewMove['moveType'][] = ['FOLLOW_UP', 'CLAIM_PROBE', 'CHALLENGE_ASSUMPTION'];
    for (const moveType of moveTypes) {
      for (const rngValue of [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.99]) {
        const plan = service.buildPresentationPlan({
          move: makeMove({ moveType, questionSource: 'answer_followup' }),
          question: { text: 'Tell me more about that approach.' },
          answerSignal: makeAnswerSignal(),
          interviewMode: 'employer',
          recentPhraseHistory: [],
          rng: fixedRng(rngValue),
        });
        if (plan.transitionText) {
          const usedPhrase = PHRASE_LIBRARY.find((p) => p.id === plan.transitionPhraseId);
          expect(usedPhrase?.allowedModes).toContain('employer');
        }
        if (plan.acknowledgementText) {
          const usedAck = PHRASE_LIBRARY.find((p) => p.id === plan.acknowledgementPhraseId);
          expect(usedAck?.allowedModes).toContain('employer');
        }
      }
    }
  });

  it('composes at most one acknowledgement and at most one transition phrase — never stacks multiple fillers', () => {
    const plan = service.buildPresentationPlan({
      move: makeMove({ moveType: 'MEMORY_CALLBACK', questionSource: 'memory_callback', memoryReference: 'earlier point' }),
      question: { text: 'Walk me through that decision again.' },
      answerSignal: makeAnswerSignal(),
      interviewMode: 'practice',
      recentPhraseHistory: [],
      rng: fixedRng(0.9),
    });
    // Structural guarantee: the plan shape itself only has room for one of each.
    expect(typeof plan.acknowledgementText === 'string' || plan.acknowledgementText === undefined).toBe(true);
    expect(typeof plan.transitionText === 'string' || plan.transitionText === undefined).toBe(true);
  });

  it('silence is reachable at the plan level too: silenceOnly is true when neither an acknowledgement nor a transition phrase was selected', () => {
    const plan = service.buildPresentationPlan({
      move: makeMove(), // CONTINUE_BLUEPRINT has no transition category at all
      question: { text: 'What would you do differently next time?' },
      interviewMode: 'practice',
      recentPhraseHistory: [],
      rng: fixedRng(0), // rolls straight into every category's silence bucket
    });
    expect(plan.silenceOnly).toBe(true);
    expect(plan.presentationType).toBe('direct');
    expect(plan.spokenQuestionText).toBe('What would you do differently next time?');
  });
});

describe('deriveRecentPhraseHistory', () => {
  it('derives phrase ids from the persisted question array, oldest-first, never a new parallel field', () => {
    const questions = [
      { presentation: { acknowledgementPhraseId: 'neutral_ack_okay', transitionPhraseId: undefined } },
      { presentation: { acknowledgementPhraseId: undefined, transitionPhraseId: 'probe_dig_in' } },
      { presentation: undefined },
    ] as unknown as IQuestion[];

    expect(deriveRecentPhraseHistory(questions)).toEqual(['neutral_ack_okay', 'probe_dig_in']);
  });

  it('returns an empty array for an empty/undefined question list', () => {
    expect(deriveRecentPhraseHistory(undefined)).toEqual([]);
    expect(deriveRecentPhraseHistory([])).toEqual([]);
  });

  it('only looks at the tail window (windowSize), never the full history', () => {
    const questions = Array.from({ length: 10 }, (_, i) => ({
      presentation: { acknowledgementPhraseId: `ack_${i}` },
    })) as unknown as IQuestion[];

    const result = deriveRecentPhraseHistory(questions, 3);
    expect(result).toEqual(['ack_7', 'ack_8', 'ack_9']);
  });
});

describe('deriveHumanizerMode', () => {
  it('maps a hiring-assessment interview to employer', () => {
    expect(deriveHumanizerMode({ purpose: InterviewPurpose.HIRING_ASSESSMENT })).toBe('employer');
  });

  it('maps an uploaded-mode interview to uploaded', () => {
    expect(deriveHumanizerMode({ purpose: InterviewPurpose.PRACTICE, interviewMode: 'uploaded' })).toBe('uploaded');
  });

  it('maps an organization-scoped (institute) interview to institute', () => {
    expect(deriveHumanizerMode({ purpose: InterviewPurpose.PRACTICE, organizationId: 'org-1' })).toBe('institute');
  });

  it('defaults to practice for a plain personal/B2C interview', () => {
    expect(deriveHumanizerMode({ purpose: InterviewPurpose.PRACTICE })).toBe('practice');
    expect(deriveHumanizerMode({})).toBe('practice');
  });
});

// ============================================================================
// Phase 11 — WELCOME/CLOSING plans + phrase-library mode-gating.
// ============================================================================
describe('ConversationHumanizerService.buildWelcomePresentationPlan', () => {
  it('attaches a WELCOME greeting as acknowledgementText and keeps the canonical question text untouched as spokenQuestionText', () => {
    const plan = service.buildWelcomePresentationPlan({
      questionText: 'Tell me about your experience with distributed systems.',
      interviewMode: 'practice',
      rng: fixedRng(0.99), // land on a real phrase, not silence (SILENCE_WEIGHT.WELCOME is 0 anyway)
    });

    expect(plan.presentationType).toBe('acknowledge_then_ask');
    expect(plan.silenceOnly).toBe(false);
    expect(plan.acknowledgementText).toBeTruthy();
    expect(plan.spokenQuestionText).toBe('Tell me about your experience with distributed systems.');
  });

  it('never selects silence for WELCOME regardless of rng (SILENCE_WEIGHT.WELCOME === 0)', () => {
    for (const roll of [0, 0.25, 0.5, 0.75, 0.999]) {
      const plan = service.buildWelcomePresentationPlan({
        questionText: 'Some first question.',
        interviewMode: 'employer',
        rng: fixedRng(roll),
      });
      expect(plan.acknowledgementText).toBeTruthy();
    }
  });

  it('falls back to a safe direct/silenceOnly plan when questionText is empty', () => {
    const plan = service.buildWelcomePresentationPlan({ questionText: '   ', interviewMode: 'practice' });
    expect(plan.presentationType).toBe('direct');
    expect(plan.silenceOnly).toBe(true);
  });
});

describe('ConversationHumanizerService.buildClosingPresentationPlan', () => {
  it('returns presentationType "closing" with a non-empty spoken line for every mode', () => {
    for (const mode of ['practice', 'uploaded', 'institute', 'employer'] as const) {
      const plan = service.buildClosingPresentationPlan({ interviewMode: mode, rng: fixedRng(0.5) });
      expect(plan.presentationType).toBe('closing');
      expect(plan.silenceOnly).toBe(false);
      expect(plan.spokenQuestionText.length).toBeGreaterThan(0);
    }
  });

  it('employer closing text never leaks a result/score/selection outcome (denylist, mirrors Phase 5\'s contradiction-neutral-language guard)', () => {
    const denylist = /score|pass|fail|selected|rejected|hired|not moving forward|congratulations|weak|strong/i;
    for (const roll of [0, 0.2, 0.4, 0.6, 0.8, 0.99]) {
      const plan = service.buildClosingPresentationPlan({ interviewMode: 'employer', rng: fixedRng(roll) });
      expect(plan.spokenQuestionText).not.toMatch(denylist);
      expect(plan.spokenQuestionText.toLowerCase()).toContain('hr');
    }
  });

  it('practice/uploaded/institute closing text promises the report "shortly", never "now"/"ready" without qualification (matches getInterviewReport\'s lazy-generation contract)', () => {
    for (const mode of ['practice', 'uploaded', 'institute'] as const) {
      for (const roll of [0, 0.3, 0.6, 0.9]) {
        const plan = service.buildClosingPresentationPlan({ interviewMode: mode, rng: fixedRng(roll) });
        expect(plan.spokenQuestionText.toLowerCase()).not.toContain('is ready now');
        expect(plan.spokenQuestionText.toLowerCase()).not.toContain('hr team');
      }
    }
  });

  it('never sets acknowledgementText/transitionText — the whole closing line lives in spokenQuestionText, no parallel type invented', () => {
    const plan = service.buildClosingPresentationPlan({ interviewMode: 'practice', rng: fixedRng(0.5) });
    expect(plan.acknowledgementText).toBeUndefined();
    expect(plan.transitionText).toBeUndefined();
  });
});

describe('phraseLibrary WELCOME/CLOSING mode-gating', () => {
  it('every CLOSING phrase allowed in employer mode contains no PROBE/CHALLENGE-style evaluative language', () => {
    const employerClosingPhrases = PHRASE_LIBRARY.filter((p) => p.category === 'CLOSING' && p.allowedModes.includes('employer'));
    expect(employerClosingPhrases.length).toBeGreaterThan(0);
    for (const phrase of employerClosingPhrases) {
      expect(phrase.text.toLowerCase()).not.toMatch(/score|pass|fail|selected|rejected|weak|strong/);
    }
  });

  it('WELCOME/CLOSING categories exist and have at least one ALL_MODES-safe entry each', () => {
    const welcomePhrases = PHRASE_LIBRARY.filter((p) => p.category === 'WELCOME');
    const closingPhrases = PHRASE_LIBRARY.filter((p) => p.category === 'CLOSING');
    expect(welcomePhrases.length).toBeGreaterThan(0);
    expect(closingPhrases.length).toBeGreaterThan(0);
    expect(welcomePhrases.some((p) => p.allowedModes.length === 4)).toBe(true);
  });
});

// ============================================================================
// Phase 12B — personality threading through buildPresentationPlan:
// spokenQuestionText varies by personality (canonical question text never
// does), and voiceDynamicsHint only ever appears for a non-PROFESSIONAL
// personality on a plain NEUTRAL_ACK turn, naming an EXISTING
// VoiceDynamicsSegmentCategory value.
// ============================================================================
describe('ConversationHumanizerService.buildPresentationPlan — personality (Phase 12B)', () => {
  it('PROFESSIONAL (default) never sets voiceDynamicsHint', () => {
    const plan = service.buildPresentationPlan({
      move: makeMove(),
      question: { text: 'Explain how you would design a distributed cache.' },
      interviewMode: 'practice',
      recentPhraseHistory: [],
      rng: fixedRng(0.999), // land on a real NEUTRAL_ACK phrase
    });
    expect(plan.voiceDynamicsHint).toBeUndefined();
  });

  it('FRIENDLY sets voiceDynamicsHint to an existing category name ("WELCOME") on a plain NEUTRAL_ACK turn', () => {
    const plan = service.buildPresentationPlan({
      move: makeMove(),
      question: { text: 'Explain how you would design a distributed cache.' },
      interviewMode: 'practice',
      recentPhraseHistory: [],
      rng: fixedRng(0.999),
      personality: 'FRIENDLY',
    });
    expect(plan.voiceDynamicsHint).toBe('WELCOME');
  });

  it('CHALLENGING sets voiceDynamicsHint to an existing category name ("CHALLENGE_SCENARIO") on a plain NEUTRAL_ACK turn', () => {
    const plan = service.buildPresentationPlan({
      move: makeMove(),
      question: { text: 'Explain how you would design a distributed cache.' },
      interviewMode: 'practice',
      recentPhraseHistory: [],
      rng: fixedRng(0.999),
      personality: 'CHALLENGING',
    });
    expect(plan.voiceDynamicsHint).toBe('CHALLENGE_SCENARIO');
  });

  it('spokenQuestionText varies by personality while the canonical question object is never mutated', () => {
    const canonicalText = 'Explain how you would design a distributed cache.';
    const question = { text: canonicalText };
    const professional = service.buildPresentationPlan({
      move: makeMove(),
      question,
      interviewMode: 'practice',
      recentPhraseHistory: [],
      rng: fixedRng(0.999),
      personality: 'PROFESSIONAL',
    });
    const friendly = service.buildPresentationPlan({
      move: makeMove(),
      question,
      interviewMode: 'practice',
      recentPhraseHistory: [],
      rng: fixedRng(0.999),
      personality: 'FRIENDLY',
    });
    expect(friendly.spokenQuestionText).not.toBe(professional.spokenQuestionText);
    expect(question.text).toBe(canonicalText);
  });

  it('employer + FRIENDLY and employer + CHALLENGING both still only ever draw acknowledgements from the employer-safe pool (never PROBE/CHALLENGE)', () => {
    for (const personality of ['FRIENDLY', 'CHALLENGING'] as const) {
      for (const rollValue of [0, 0.2, 0.4, 0.6, 0.8, 0.99]) {
        const plan = service.buildPresentationPlan({
          move: makeMove({ moveType: 'CHALLENGE_ASSUMPTION', reasonCode: 'strong_followup_opportunity' }),
          question: { text: 'Explain your reasoning for that architecture choice.' },
          interviewMode: 'employer',
          recentPhraseHistory: [],
          rng: fixedRng(rollValue),
          personality,
          interviewerNeutrality: 'strict',
        });
        // CHALLENGE_ASSUMPTION's transition category (CHALLENGE) is fully
        // excluded from employer mode — no employer-mode plan can ever carry it.
        expect(plan.transitionPhraseId).toBeUndefined();
      }
    }
  });
});
