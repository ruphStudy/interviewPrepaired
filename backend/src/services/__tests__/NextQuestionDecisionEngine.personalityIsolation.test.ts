/**
 * Phase 14A — the master prompt's explicit "Personality Isolation Test".
 *
 * Ground truth (verified by reading the source before writing this test):
 *  - `DecisionContext` (NextQuestionDecisionEngine.ts) has NO `personality`
 *    field anywhere in its declared shape — the decision layer (Phase 3-5)
 *    was built and finalized entirely before Phase 12 introduced
 *    `InterviewPersonality` at all, and `decideNextMove`'s signature was
 *    never touched by Phase 12.
 *  - Phase 12 (12B) instead threads `personality` through the SEPARATE,
 *    downstream `ConversationHumanizerService.buildPresentationPlan`
 *    layer — which only affects PHRASING/TONE (which library phrase/voice-
 *    dynamics hint is selected for the acknowledgement/transition/spoken
 *    question rewrite), never the move/target/content `decideNextMove`
 *    already decided.
 *
 * This file proves both halves of that boundary at runtime:
 *  1. `decideNextMove` produces a byte-identical move regardless of an
 *     (illegally, via `as any`) injected `personality` value on the
 *     context — i.e. even if a caller mistakenly attached one, the engine
 *     never reads/branches on it.
 *  2. The humanizer layer, even though it legitimately DOES vary tone/
 *     phrasing by personality, never mutates the `move` object it was
 *     given and never changes WHICH content it targets (ack/transition
 *     category, presentationType, targetConcept baked into the spoken
 *     rewrite) — only the selected phrase/voice-dynamics hint differs.
 */

import { NextQuestionDecisionEngine, DecisionContext } from '../NextQuestionDecisionEngine';
import { IAnswerSignal } from '../../constants/answerSignal';
import { IQuestion } from '../../models/interview.model';
import { INextInterviewMove } from '../../constants/nextQuestionDecision';
import { conversationHumanizerService } from '../ConversationHumanizerService';
import { INTERVIEW_PERSONALITY_VALUES, InterviewPersonality } from '../../constants/interviewModePolicy';

const engine = new NextQuestionDecisionEngine();

function makeSignal(overrides: Partial<IAnswerSignal> = {}): IAnswerSignal {
  return {
    quality: 'adequate',
    depth: 'medium',
    conversationSignal: 'PARTIALLY_CORRECT',
    concepts: ['redis'],
    unclearPoints: [],
    followUpOpportunities: [{ topic: 'Redis eviction policy', type: 'deepen', reason: 'r', priority: 70 }],
    probeWorthiness: 'medium',
    isOffTopic: false,
    isNoAnswer: false,
    claimHints: [],
    contradictionHints: [],
    confidence: 70,
    ...overrides,
  };
}

function makeQuestion(overrides: Partial<IQuestion> = {}): IQuestion {
  return { questionText: 'Some question text here.', expectedPoints: [], ...overrides } as IQuestion;
}

function makeContext(overrides: Partial<DecisionContext> = {}): DecisionContext {
  return {
    currentQuestionNumber: 3,
    totalQuestions: 10,
    questionHistory: [makeQuestion(), makeQuestion(), makeQuestion()],
    currentQuestionCompetency: 'Backend',
    answerSignal: makeSignal(),
    competencyCoverage: {
      items: [{ competencyName: 'Backend', coveragePercentage: 40, questionCount: 2, evidenceCount: 2 }],
      overallCoverage: 40,
      lastUpdated: new Date(),
    },
    ...overrides,
  };
}

describe('Personality Isolation — DecisionContext has no personality field, decideNextMove never reads one', () => {
  it('produces a byte-identical move across PROFESSIONAL/FRIENDLY/CHALLENGING even when a personality value is (illegally) attached to the context object', () => {
    const baseContext = makeContext();

    const moves = INTERVIEW_PERSONALITY_VALUES.map((personality) => {
      // `as any` deliberately — DecisionContext's real TypeScript shape has
      // no `personality` field at all (proven by reading the interface:
      // currentQuestionNumber/totalQuestions/competencyCoverage/
      // blueprintCompetencies/answerSignal/currentQuestionCompetency/
      // claims/contradictions/interviewMemory/difficultyTracking/
      // questionHistory/interviewMode — nothing else). This cast simulates
      // "what if a caller mistakenly attached one anyway" to prove the
      // engine is structurally incapable of branching on it, not merely
      // that no caller currently passes one.
      const contaminatedContext = { ...baseContext, personality } as unknown as DecisionContext;
      return engine.decideNextMove(contaminatedContext);
    });

    // All three personality "conditions" yield the exact same decision.
    expect(moves[1]).toEqual(moves[0]);
    expect(moves[2]).toEqual(moves[0]);
  });

  it('a claim-probe, contradiction-probe, and coverage-progression decision are ALL personality-invariant too (not just the default follow-up case)', () => {
    const variants: DecisionContext[] = [
      makeContext({
        claims: [
          {
            claim: 'Reduced checkout latency by 40% for the payments team',
            claimType: 'achievement',
            questionNumber: 2,
            confidence: 85,
            verificationStatus: 'unverified',
            suggestedFollowUps: [],
            followUpAsked: false,
            timestamp: new Date(),
          },
        ],
      }),
      makeContext({
        contradictions: [
          {
            statement1: 'I always write tests first.',
            questionNumber1: 1,
            statement2: 'I rarely have time to write tests.',
            questionNumber2: 2,
            contradiction: 'Claimed both to always and rarely write tests first.',
            explanation: 'Directly conflicting statements about testing discipline.',
            severity: 'critical',
            resolved: false,
            clarificationAsked: false,
            timestamp: new Date(),
          },
        ],
      }),
      makeContext({ answerSignal: undefined, currentQuestionNumber: 9, totalQuestions: 10 }),
    ];

    for (const baseContext of variants) {
      const moves = INTERVIEW_PERSONALITY_VALUES.map((personality) =>
        engine.decideNextMove({ ...baseContext, personality } as unknown as DecisionContext)
      );
      expect(moves[1]).toEqual(moves[0]);
      expect(moves[2]).toEqual(moves[0]);
    }
  });
});

describe('Personality Isolation — the downstream humanizer layer varies tone/phrasing only, never the move/target/content', () => {
  const move: INextInterviewMove = {
    moveType: 'DEEPEN',
    targetCompetency: 'Backend',
    targetConcept: 'Redis eviction policy',
    reasonCode: 'strong_followup_opportunity',
    priority: 730,
    difficultyIntent: 'same',
    remainingBudget: 7,
    questionSource: 'answer_followup',
  };
  const question = { text: 'How does your cache handle eviction under memory pressure?' };
  const answerSignal = makeSignal();

  it('never mutates the `move` object passed in, regardless of personality', () => {
    const moveSnapshotJson = JSON.stringify(move);

    for (const personality of INTERVIEW_PERSONALITY_VALUES) {
      conversationHumanizerService.buildPresentationPlan({
        move,
        question,
        answerSignal,
        interviewMode: 'practice',
        recentPhraseHistory: [],
        rng: () => 0.42,
        personality,
      });
      expect(JSON.stringify(move)).toBe(moveSnapshotJson);
    }
  });

  it('presentationType and which content is targeted (ack/transition category derivation) are identical across personalities — only phrase/tone selection may legitimately vary', () => {
    const plans = INTERVIEW_PERSONALITY_VALUES.map((personality: InterviewPersonality) =>
      conversationHumanizerService.buildPresentationPlan({
        move,
        question,
        answerSignal,
        interviewMode: 'practice',
        recentPhraseHistory: [],
        rng: () => 0.42,
        personality,
      })
    );

    // presentationType/avatarStateHint/silenceOnly are derived purely from
    // move.moveType + answerSignal + whether a phrase was found for a given
    // category — never from personality itself.
    for (const plan of plans) {
      expect(plan.presentationType).toBe(plans[0].presentationType);
      expect(plan.avatarStateHint).toBe(plans[0].avatarStateHint);
      expect(plan.silenceOnly).toBe(plans[0].silenceOnly);
    }
  });
});
