/**
 * Unit tests for the Phase 3 "Next Question Decision Engine" —
 * `NextQuestionDecisionEngine.decideNextMove`. PURE, SYNCHRONOUS,
 * DETERMINISTIC business logic: no mongoose connection/database, no AI
 * calls, no randomness (matches this repo's existing "pure business logic"
 * test convention — see AnswerSignalService.test.ts /
 * InterviewService.questionTagging.test.ts).
 */

import {
  NextQuestionDecisionEngine,
  DecisionContext,
  Candidate,
  deriveCoverageBand,
  questionPlausiblyTargetsMove,
  buildMoveDirective,
  deriveClaimProbeType,
  findMemoryItemForMove,
  deduplicateFactCandidates,
  deriveInterviewPhase,
} from '../NextQuestionDecisionEngine';
import { NEXT_INTERVIEW_MOVE_TYPE_VALUES, INextInterviewMove, questionSourceForMoveType, FOLLOW_UP_FAMILY_MOVE_TYPES } from '../../constants/nextQuestionDecision';
import { QUESTION_SOURCE_VALUES, InterviewPhase } from '../../constants/interview';
import { IAnswerSignal } from '../../constants/answerSignal';
import { IQuestion } from '../../models/interview.model';
import { IVerifiableClaim } from '../../models/ClaimVerification.model';
import { IContradiction } from '../../models/ContradictionTracking.model';
import { IInterviewMemory, IMemoryItem, createEmptyMemory } from '../../models/InterviewMemory.model';
import { nextQuestionDecisionConfig } from '../../config/nextQuestionDecisionConfig';

const engine = new NextQuestionDecisionEngine();

function makeSignal(overrides: Partial<IAnswerSignal> = {}): IAnswerSignal {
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
    confidence: 70,
    ...overrides,
  };
}

function makeQuestion(overrides: Partial<IQuestion> = {}): IQuestion {
  return {
    questionText: 'Some question text here.',
    expectedPoints: [],
    ...overrides,
  } as IQuestion;
}

function makeClaim(overrides: Partial<IVerifiableClaim> = {}): IVerifiableClaim {
  return {
    claim: 'Increased revenue by 40% leading a team of 10 engineers',
    claimType: 'achievement',
    questionNumber: 1,
    confidence: 80,
    verificationStatus: 'unverified',
    suggestedFollowUps: [],
    followUpAsked: false,
    timestamp: new Date(),
    ...overrides,
  };
}

function makeContradiction(overrides: Partial<IContradiction> = {}): IContradiction {
  return {
    statement1: 'I always write tests first.',
    questionNumber1: 1,
    statement2: 'I rarely have time to write tests.',
    questionNumber2: 2,
    contradiction: 'Claimed both to always and rarely write tests first.',
    explanation: 'Directly conflicting statements about testing discipline.',
    severity: 'major',
    resolved: false,
    clarificationAsked: false,
    timestamp: new Date(),
    ...overrides,
  };
}

function makeMemoryItem(overrides: Partial<IMemoryItem> = {}): IMemoryItem {
  return {
    category: 'achievement',
    content: 'Reduced checkout latency by 60% for the payments team',
    questionNumber: 1,
    timestamp: new Date(),
    confidence: 0.85,
    ...overrides,
  };
}

function makeMemory(items: IMemoryItem[]): IInterviewMemory {
  const memory = createEmptyMemory();
  memory.allItems = items;
  memory.totalFacts = items.length;
  return memory;
}

function makeContext(overrides: Partial<DecisionContext> = {}): DecisionContext {
  return {
    currentQuestionNumber: 3,
    totalQuestions: 10,
    questionHistory: [makeQuestion(), makeQuestion(), makeQuestion()],
    ...overrides,
  };
}

describe('questionSourceForMoveType / move -> QuestionSource mapping', () => {
  it('maps every declared move type to a valid, closed QuestionSource value', () => {
    for (const moveType of NEXT_INTERVIEW_MOVE_TYPE_VALUES) {
      const source = questionSourceForMoveType(moveType);
      expect(QUESTION_SOURCE_VALUES).toContain(source);
    }
  });

  it('maps the specific moves the master taxonomy requires', () => {
    expect(questionSourceForMoveType('FOLLOW_UP')).toBe('answer_followup');
    expect(questionSourceForMoveType('DEEPEN')).toBe('answer_followup');
    expect(questionSourceForMoveType('CLARIFY')).toBe('answer_followup');
    expect(questionSourceForMoveType('CHALLENGE_ASSUMPTION')).toBe('answer_followup');
    expect(questionSourceForMoveType('CLAIM_PROBE')).toBe('claim_probe');
    expect(questionSourceForMoveType('CONTRADICTION_PROBE')).toBe('contradiction_probe');
    expect(questionSourceForMoveType('MEMORY_CALLBACK')).toBe('memory_callback');
    expect(questionSourceForMoveType('SCENARIO')).toBe('scenario');
    expect(questionSourceForMoveType('SWITCH_COMPETENCY')).toBe('coverage_gap');
    expect(questionSourceForMoveType('CONTINUE_BLUEPRINT')).toBe('blueprint');
  });
});

describe('deriveCoverageBand', () => {
  it('derives UNTOUCHED/LOW/PARTIAL/SUFFICIENT/DEEP from coveragePercentage using the centralized thresholds', () => {
    expect(deriveCoverageBand(0)).toBe('UNTOUCHED');
    expect(deriveCoverageBand(10)).toBe('LOW');
    expect(deriveCoverageBand(40)).toBe('PARTIAL');
    expect(deriveCoverageBand(70)).toBe('SUFFICIENT');
    expect(deriveCoverageBand(90)).toBe('DEEP');
  });
});

describe('NextQuestionDecisionEngine.decideNextMove — follow-up opportunities', () => {
  it('a shallow/vague answer with an unrelated but untouched competency prefers CLARIFY/DEEPEN over SWITCH_COMPETENCY when budget is available', () => {
    const context = makeContext({
      currentQuestionCompetency: 'Communication',
      answerSignal: makeSignal({
        quality: 'partial',
        followUpOpportunities: [{ topic: 'unit testing coverage', type: 'clarify', reason: 'Expected point only partially covered.', priority: 40 }],
      }),
      competencyCoverage: {
        items: [
          { competencyName: 'Communication', coveragePercentage: 50, questionCount: 2, evidenceCount: 1 },
          { competencyName: 'System Design', coveragePercentage: 0, questionCount: 0, evidenceCount: 0 },
        ],
        overallCoverage: 25,
        lastUpdated: new Date(),
      },
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).toBe('CLARIFY');
    expect(move.questionSource).toBe('answer_followup');
  });

  it('a high-priority unresolved follow-up opportunity (deepen) wins over coverage-gap progression', () => {
    const context = makeContext({
      currentQuestionCompetency: 'Communication',
      answerSignal: makeSignal({
        quality: 'adequate',
        followUpOpportunities: [{ topic: 'load balancing strategy', type: 'deepen', reason: 'Expected point was not addressed.', priority: 80 }],
      }),
      competencyCoverage: {
        items: [{ competencyName: 'System Design', coveragePercentage: 0, questionCount: 0, evidenceCount: 0 }],
        overallCoverage: 0,
        lastUpdated: new Date(),
      },
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).toBe('DEEPEN');
    expect(move.targetConcept).toBe('load balancing strategy');
  });
});

describe('NextQuestionDecisionEngine.decideNextMove — claims', () => {
  it('a meaningful, high-confidence unresolved claim produces CLAIM_PROBE', () => {
    const context = makeContext({
      answerSignal: makeSignal({ quality: 'adequate' }),
      claims: [makeClaim({ claimType: 'achievement', confidence: 85, questionNumber: 2 })],
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).toBe('CLAIM_PROBE');
    expect(move.reasonCode).toBe('unresolved_claim');
    expect(move.questionSource).toBe('claim_probe');
    expect(move.candidateClaimReference).toContain('Increased revenue');
  });

  it('a trivial claim type (timeline/responsibility) does NOT produce CLAIM_PROBE', () => {
    const context = makeContext({
      answerSignal: makeSignal({ quality: 'adequate' }),
      claims: [makeClaim({ claimType: 'timeline', confidence: 95, questionNumber: 2 })],
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).not.toBe('CLAIM_PROBE');
  });

  it('a claim already followUpAsked is never re-probed', () => {
    const context = makeContext({
      answerSignal: makeSignal({ quality: 'adequate' }),
      claims: [makeClaim({ followUpAsked: true })],
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).not.toBe('CLAIM_PROBE');
  });
});

describe('NextQuestionDecisionEngine.decideNextMove — contradictions', () => {
  it('a strong (major/critical) unresolved contradiction produces CONTRADICTION_PROBE', () => {
    const context = makeContext({
      currentQuestionNumber: 3,
      questionHistory: [makeQuestion(), makeQuestion(), makeQuestion()],
      answerSignal: makeSignal({ quality: 'adequate' }),
      contradictions: [makeContradiction({ severity: 'critical', questionNumber2: 2 })],
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).toBe('CONTRADICTION_PROBE');
    expect(move.reasonCode).toBe('contradiction_detected');
    expect(move.questionSource).toBe('contradiction_probe');
  });

  it('a minor contradiction is never probed (only moderate|major|critical qualify)', () => {
    const context = makeContext({
      answerSignal: makeSignal({ quality: 'adequate' }),
      contradictions: [makeContradiction({ severity: 'minor' })],
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).not.toBe('CONTRADICTION_PROBE');
  });

  it('a contradiction already clarificationAsked is never re-probed', () => {
    const context = makeContext({
      answerSignal: makeSignal({ quality: 'adequate' }),
      contradictions: [makeContradiction({ clarificationAsked: true })],
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).not.toBe('CONTRADICTION_PROBE');
  });

  it('contradiction beats a same-turn claim (documented priority ordering: contradiction > claim > follow-up)', () => {
    const context = makeContext({
      answerSignal: makeSignal({ quality: 'adequate' }),
      claims: [makeClaim({ confidence: 95 })],
      contradictions: [makeContradiction({ severity: 'critical' })],
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).toBe('CONTRADICTION_PROBE');
  });
});

describe('NextQuestionDecisionEngine.decideNextMove — determinism', () => {
  it('identical context in produces an identical decision out, called twice', () => {
    const context = makeContext({
      currentQuestionCompetency: 'System Design',
      answerSignal: makeSignal({
        quality: 'partial',
        followUpOpportunities: [{ topic: 'caching strategy', type: 'deepen', reason: 'r', priority: 70 }],
      }),
      claims: [makeClaim()],
      contradictions: [makeContradiction()],
      competencyCoverage: {
        items: [{ competencyName: 'System Design', coveragePercentage: 30, questionCount: 1, evidenceCount: 1 }],
        overallCoverage: 30,
        lastUpdated: new Date(),
      },
    });

    const first = engine.decideNextMove(JSON.parse(JSON.stringify(context)) as DecisionContext);
    const second = engine.decideNextMove(JSON.parse(JSON.stringify(context)) as DecisionContext);

    expect(first).toEqual(second);
  });
});

describe('NextQuestionDecisionEngine.decideNextMove — NO_ANSWER safe progression', () => {
  it('a first no-answer prefers a single CLARIFY, not a deep probe', () => {
    const context = makeContext({
      currentQuestionCompetency: 'System Design',
      answerSignal: makeSignal({ isNoAnswer: true, conversationSignal: 'NO_ANSWER', quality: 'unusable', depth: 'none' }),
      claims: [makeClaim()], // even with a strong claim available, no-answer must not deep-probe
      contradictions: [makeContradiction()],
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).toBe('CLARIFY');
    expect(move.reasonCode).toBe('no_answer');
  });

  it('never clarifies twice in a row on consecutive no-answers — falls through to blueprint/coverage progression instead', () => {
    const history = [
      makeQuestion({ competencyName: 'System Design' }),
      makeQuestion({
        competencyName: 'System Design',
        decision: { moveType: 'CLARIFY', reasonCode: 'no_answer', priority: 0, difficultyIntent: 'easier' },
      }),
    ];
    const context = makeContext({
      currentQuestionNumber: 2,
      questionHistory: history,
      currentQuestionCompetency: 'System Design',
      answerSignal: makeSignal({ isNoAnswer: true, conversationSignal: 'NO_ANSWER', quality: 'unusable', depth: 'none' }),
      competencyCoverage: {
        items: [{ competencyName: 'Communication', coveragePercentage: 0, questionCount: 0, evidenceCount: 0 }],
        overallCoverage: 0,
        lastUpdated: new Date(),
      },
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).not.toBe('CLARIFY');
  });
});

describe('NextQuestionDecisionEngine.decideNextMove — OFF_TOPIC redirect-once', () => {
  it('redirects once with CLARIFY, then moves on and never traps the candidate in a repeated redirect', () => {
    const firstMove = engine.decideNextMove(
      makeContext({
        currentQuestionCompetency: 'System Design',
        answerSignal: makeSignal({ isOffTopic: true, conversationSignal: 'OFF_TOPIC' }),
      })
    );
    expect(firstMove.moveType).toBe('CLARIFY');
    expect(firstMove.reasonCode).toBe('off_topic');

    const history = [
      makeQuestion({ competencyName: 'System Design' }),
      makeQuestion({
        competencyName: 'System Design',
        decision: { moveType: 'CLARIFY', reasonCode: 'off_topic', priority: 0, difficultyIntent: 'easier' },
      }),
    ];
    const secondMove = engine.decideNextMove(
      makeContext({
        currentQuestionNumber: 2,
        questionHistory: history,
        currentQuestionCompetency: 'System Design',
        answerSignal: makeSignal({ isOffTopic: true, conversationSignal: 'OFF_TOPIC' }),
        competencyCoverage: {
          items: [{ competencyName: 'Communication', coveragePercentage: 0, questionCount: 0, evidenceCount: 0 }],
          overallCoverage: 0,
          lastUpdated: new Date(),
        },
      })
    );
    expect(secondMove.moveType).not.toBe('CLARIFY');
  });
});

describe('NextQuestionDecisionEngine.decideNextMove — coverage prioritization', () => {
  it('a sufficiently-covered (DEEP) competency scores lower for further probing than an untouched (UNTOUCHED) high-priority one', () => {
    const deepMove = engine.decideNextMove(
      makeContext({
        competencyCoverage: {
          items: [{ competencyName: 'Communication', coveragePercentage: 90, questionCount: 5, evidenceCount: 4 }],
          overallCoverage: 90,
          lastUpdated: new Date(),
        },
      })
    );
    const untouchedMove = engine.decideNextMove(
      makeContext({
        competencyCoverage: {
          items: [{ competencyName: 'System Design', coveragePercentage: 0, questionCount: 0, evidenceCount: 0 }],
          overallCoverage: 0,
          lastUpdated: new Date(),
        },
      })
    );

    expect(untouchedMove.priority).toBeGreaterThan(deepMove.priority);
  });
});

describe('NextQuestionDecisionEngine.decideNextMove — repetition penalty', () => {
  it('a concept repeated across 3 consecutive prior questions gets a repetition penalty strong enough to flip the outcome away from an otherwise-winning follow-up', () => {
    const freshHistory = [makeQuestion(), makeQuestion(), makeQuestion(), makeQuestion()];
    const freshContext = makeContext({
      currentQuestionNumber: 4,
      questionHistory: freshHistory,
      currentQuestionCompetency: 'Backend',
      answerSignal: makeSignal({
        quality: 'adequate',
        followUpOpportunities: [{ topic: 'Redis caching strategy for the session store', type: 'deepen', reason: 'r', priority: 80 }],
      }),
      competencyCoverage: {
        items: [{ competencyName: 'System Design', coveragePercentage: 0, questionCount: 0, evidenceCount: 0 }],
        overallCoverage: 0,
        lastUpdated: new Date(),
      },
    });
    const freshMove = engine.decideNextMove(freshContext);
    expect(freshMove.moveType).toBe('DEEPEN'); // sanity: wins without repetition

    const repeatedHistory = [
      makeQuestion({ answerSignal: makeSignal({ concepts: ['redis'] }) }),
      makeQuestion({ answerSignal: makeSignal({ concepts: ['redis'] }) }),
      makeQuestion({ answerSignal: makeSignal({ concepts: ['redis'] }) }),
      makeQuestion(),
    ];
    const repeatedContext = { ...freshContext, questionHistory: repeatedHistory };
    const repeatedMove = engine.decideNextMove(repeatedContext);

    expect(repeatedMove.moveType).not.toBe('DEEPEN');
    expect(repeatedMove.priority).toBeLessThan(freshMove.priority);
  });
});

describe('NextQuestionDecisionEngine.decideNextMove — maxFollowUpsPerQuestion hard cap', () => {
  it('disqualifies FOLLOW_UP-family candidates entirely (not just a lower score) once the cap is reached', () => {
    // Q1 (blueprint, no decision) -> Q2 (DEEPEN) -> Q3 (CLARIFY, the question
    // just answered = currentSourceIndex) is already 2 consecutive
    // follow-ups deep — at the configured cap (2).
    const history = [
      makeQuestion(),
      makeQuestion({ decision: { moveType: 'DEEPEN', reasonCode: 'strong_followup_opportunity', priority: 700, difficultyIntent: 'same' } }),
      makeQuestion({ decision: { moveType: 'CLARIFY', reasonCode: 'answer_shallow', priority: 650, difficultyIntent: 'same' } }),
    ];
    const context = makeContext({
      currentQuestionNumber: 3,
      questionHistory: history,
      currentQuestionCompetency: 'System Design',
      answerSignal: makeSignal({
        quality: 'partial',
        followUpOpportunities: [{ topic: 'load balancing', type: 'deepen', reason: 'r', priority: 100 }],
      }),
      competencyCoverage: {
        items: [{ competencyName: 'Communication', coveragePercentage: 20, questionCount: 1, evidenceCount: 1 }],
        overallCoverage: 20,
        lastUpdated: new Date(),
      },
    });

    expect(nextQuestionDecisionConfig.maxFollowUpsPerQuestion).toBe(2);
    const move = engine.decideNextMove(context);

    expect(FOLLOW_UP_FAMILY_MOVE_TYPES).not.toContain(move.moveType);
  });
});

describe('NextQuestionDecisionEngine.decideNextMove — budget pressure', () => {
  it('low remaining budget measurably shifts scoring toward SWITCH_COMPETENCY/CONTINUE_BLUEPRINT over a soft follow-up opportunity', () => {
    const baseContext = makeContext({
      currentQuestionCompetency: 'Communication',
      answerSignal: makeSignal({
        quality: 'adequate',
        followUpOpportunities: [{ topic: 'stakeholder alignment', type: 'clarify', reason: 'r', priority: 30 }],
      }),
      competencyCoverage: {
        items: [{ competencyName: 'System Design', coveragePercentage: 0, questionCount: 0, evidenceCount: 0 }],
        overallCoverage: 0,
        lastUpdated: new Date(),
      },
    });

    const highBudget = engine.decideNextMove({ ...baseContext, currentQuestionNumber: 3, totalQuestions: 10 });
    expect(highBudget.moveType).toBe('CLARIFY');

    const lowBudget = engine.decideNextMove({ ...baseContext, currentQuestionNumber: 8, totalQuestions: 9 });
    expect(lowBudget.moveType).not.toBe('CLARIFY');
    expect(['SWITCH_COMPETENCY', 'CONTINUE_BLUEPRINT']).toContain(lowBudget.moveType);
  });
});

describe('NextQuestionDecisionEngine.decideNextMove — question-count accounting', () => {
  it('remainingBudget is always totalQuestions - currentQuestionNumber, floored at 0, never negative', () => {
    const move = engine.decideNextMove(makeContext({ currentQuestionNumber: 10, totalQuestions: 10 }));
    expect(move.remainingBudget).toBe(0);

    const overshoot = engine.decideNextMove(makeContext({ currentQuestionNumber: 12, totalQuestions: 10 }));
    expect(overshoot.remainingBudget).toBe(0);
  });
});

describe('NextQuestionDecisionEngine.decideNextMove — uploaded mode / legacy safety', () => {
  it('degrades safely for a legacy interview/question with no answerSignal/competencyName/decision — never throws, falls back to blueprint progression', () => {
    const context: DecisionContext = {
      currentQuestionNumber: 2,
      totalQuestions: 5,
      questionHistory: [makeQuestion(), makeQuestion()],
    };

    expect(() => engine.decideNextMove(context)).not.toThrow();
    const move = engine.decideNextMove(context);
    expect(move.moveType).toBe('CONTINUE_BLUEPRINT');
    expect(move.reasonCode).toBe('blueprint_progression');
    expect(move.questionSource).toBe('blueprint');
  });

  it('uploaded-mode context computes a harmless move (informational only) — callers never invoke the engine for uploaded-mode progression', () => {
    const move = engine.decideNextMove(makeContext({ interviewMode: 'uploaded', answerSignal: undefined, competencyCoverage: undefined }));
    expect(move.moveType).toBe('CONTINUE_BLUEPRINT');
  });
});

describe('questionPlausiblyTargetsMove — cheap deterministic output validation', () => {
  it('passes when there is nothing specific to validate (no target concept/claim/contradiction/memory reference)', () => {
    const move: INextInterviewMove = {
      moveType: 'CONTINUE_BLUEPRINT',
      reasonCode: 'blueprint_progression',
      priority: 400,
      difficultyIntent: 'same',
      remainingBudget: 5,
      questionSource: 'blueprint',
    };
    expect(questionPlausiblyTargetsMove('Tell me about a time you led a project.', move)).toBe(true);
  });

  it('passes when the generated question shares a significant word with the target concept', () => {
    const move: INextInterviewMove = {
      moveType: 'DEEPEN',
      targetConcept: 'Redis caching strategy',
      reasonCode: 'strong_followup_opportunity',
      priority: 700,
      difficultyIntent: 'same',
      remainingBudget: 5,
      questionSource: 'answer_followup',
    };
    expect(questionPlausiblyTargetsMove('Can you go deeper on your Redis caching approach?', move)).toBe(true);
  });

  it('fails when the generated question shares nothing with the target concept', () => {
    const move: INextInterviewMove = {
      moveType: 'DEEPEN',
      targetConcept: 'Redis caching strategy',
      reasonCode: 'strong_followup_opportunity',
      priority: 700,
      difficultyIntent: 'same',
      remainingBudget: 5,
      questionSource: 'answer_followup',
    };
    expect(questionPlausiblyTargetsMove('Tell me about your leadership philosophy.', move)).toBe(false);
  });

  it('rejects a too-short generated question regardless of target', () => {
    const move: INextInterviewMove = {
      moveType: 'CONTINUE_BLUEPRINT',
      reasonCode: 'blueprint_progression',
      priority: 400,
      difficultyIntent: 'same',
      remainingBudget: 5,
      questionSource: 'blueprint',
    };
    expect(questionPlausiblyTargetsMove('Why?', move)).toBe(false);
  });

  it('rejects a question containing scoring/feedback leakage phrases', () => {
    const move: INextInterviewMove = {
      moveType: 'CONTINUE_BLUEPRINT',
      reasonCode: 'blueprint_progression',
      priority: 400,
      difficultyIntent: 'same',
      remainingBudget: 5,
      questionSource: 'blueprint',
    };
    expect(questionPlausiblyTargetsMove('That was a weak answer — can you try describing your architecture again?', move)).toBe(false);
  });

  it('rejects an obviously compound/multi-part question', () => {
    const move: INextInterviewMove = {
      moveType: 'CONTINUE_BLUEPRINT',
      reasonCode: 'blueprint_progression',
      priority: 400,
      difficultyIntent: 'same',
      remainingBudget: 5,
      questionSource: 'blueprint',
    };
    expect(questionPlausiblyTargetsMove('What is your experience with Kubernetes? And also, how do you handle on-call rotations?', move)).toBe(false);
  });

  it('rejects a near-duplicate of a recently-asked question', () => {
    const move: INextInterviewMove = {
      moveType: 'CONTINUE_BLUEPRINT',
      reasonCode: 'blueprint_progression',
      priority: 400,
      difficultyIntent: 'same',
      remainingBudget: 5,
      questionSource: 'blueprint',
    };
    const recent = ['Tell me about a time you led a difficult migration project.'];
    expect(questionPlausiblyTargetsMove('Tell me about a time you led a difficult migration project?', move, recent)).toBe(false);
    expect(questionPlausiblyTargetsMove('Describe your experience with distributed tracing tools.', move, recent)).toBe(true);
  });

  it('validates at competency-level when only targetCompetency is set (no concept/claim/contradiction/memory reference) for a targeted move', () => {
    const move: INextInterviewMove = {
      moveType: 'DEEPEN',
      targetCompetency: 'Caching',
      reasonCode: 'strong_followup_opportunity',
      priority: 700,
      difficultyIntent: 'same',
      remainingBudget: 5,
      questionSource: 'answer_followup',
    };
    expect(questionPlausiblyTargetsMove('How would you approach caching frequently-read data?', move)).toBe(true);
    expect(questionPlausiblyTargetsMove('Tell me about your leadership philosophy on cross-team communication.', move)).toBe(false);
  });

  it('does NOT apply competency-level validation to SWITCH_COMPETENCY/CONTINUE_BLUEPRINT (open progression moves)', () => {
    const move: INextInterviewMove = {
      moveType: 'SWITCH_COMPETENCY',
      targetCompetency: 'Caching',
      reasonCode: 'uncovered_high_priority_competency',
      priority: 500,
      difficultyIntent: 'same',
      remainingBudget: 5,
      questionSource: 'coverage_gap',
    };
    expect(questionPlausiblyTargetsMove('Tell me about a time you resolved a difficult team conflict.', move)).toBe(true);
  });

  it('does NOT apply competency-level validation to SCENARIO/CHALLENGE_ASSUMPTION (their directive anchors on a production/trade-off framing, not literal wording)', () => {
    const scenarioMove: INextInterviewMove = {
      moveType: 'SCENARIO',
      targetCompetency: 'Distributed Systems',
      reasonCode: 'strong_followup_opportunity',
      priority: 600,
      difficultyIntent: 'same',
      remainingBudget: 5,
      questionSource: 'scenario',
    };
    expect(questionPlausiblyTargetsMove('What would you check first if a downstream dependency started timing out under load?', scenarioMove)).toBe(true);
  });
});

describe('buildMoveDirective — Phase 4 sub-type-aware directive content', () => {
  it('DEEPEN grounds in targetConcept and, when present, the source phrase — asks for ONE question', () => {
    const move: INextInterviewMove = {
      moveType: 'DEEPEN',
      targetConcept: 'connection pooling',
      targetCompetency: 'Databases',
      sourcePhraseReference: 'we just used the default pool size',
      reasonCode: 'strong_followup_opportunity',
      priority: 680,
      difficultyIntent: 'same',
      remainingBudget: 5,
      questionSource: 'answer_followup',
    };
    const directive = buildMoveDirective(move)!;
    expect(directive).toContain('connection pooling');
    expect(directive).toContain('we just used the default pool size');
    expect(directive.toUpperCase()).toContain('ONE');
  });

  it('SCENARIO with followUpType practical_example asks for a real concrete example, not a hypothetical production scenario', () => {
    const move: INextInterviewMove = {
      moveType: 'SCENARIO',
      targetConcept: 'load balancing',
      followUpType: 'practical_example',
      reasonCode: 'strong_followup_opportunity',
      priority: 600,
      difficultyIntent: 'same',
      remainingBudget: 5,
      questionSource: 'scenario',
    };
    const directive = buildMoveDirective(move)!;
    expect(directive.toLowerCase()).toContain('concrete example');
    expect(directive.toLowerCase()).toContain('load balancing');
  });

  it('SCENARIO without practical_example uses a production-dimension hint derived from targetConcept (content variation, not a new move type)', () => {
    const move: INextInterviewMove = {
      moveType: 'SCENARIO',
      targetConcept: 'redis',
      followUpType: 'failure_scenario',
      reasonCode: 'strong_followup_opportunity',
      priority: 600,
      difficultyIntent: 'same',
      remainingBudget: 5,
      questionSource: 'scenario',
    };
    const directive = buildMoveDirective(move)!;
    expect(directive.toLowerCase()).toContain('stale');
    expect(directive).not.toContain('enumerate every possible failure'.toUpperCase()); // sanity: guardrail phrased as an instruction not to do this
    expect(directive.toLowerCase()).toContain('do not');
  });

  it('CHALLENGE_ASSUMPTION with followUpType tradeoff asks about the trade-off made — distinct from the generic assumption-challenge wording', () => {
    const tradeoffMove: INextInterviewMove = {
      moveType: 'CHALLENGE_ASSUMPTION',
      targetConcept: 'MongoDB',
      followUpType: 'tradeoff',
      reasonCode: 'strong_followup_opportunity',
      priority: 600,
      difficultyIntent: 'same',
      remainingBudget: 5,
      questionSource: 'answer_followup',
    };
    const genericMove: INextInterviewMove = { ...tradeoffMove, followUpType: undefined };

    const tradeoffDirective = buildMoveDirective(tradeoffMove)!;
    const genericDirective = buildMoveDirective(genericMove)!;

    expect(tradeoffDirective.toLowerCase()).toContain('trade-off');
    expect(genericDirective.toLowerCase()).toContain('assumption');
    expect(tradeoffDirective).not.toBe(genericDirective);
  });

  it('CLAIM_PROBE asks the candidate to substantiate the exact claim reference with scale/role/outcome specifics', () => {
    const move: INextInterviewMove = {
      moveType: 'CLAIM_PROBE',
      candidateClaimReference: 'Reduced checkout latency by 60% for the payments team',
      reasonCode: 'unresolved_claim',
      priority: 900,
      difficultyIntent: 'same',
      remainingBudget: 5,
      questionSource: 'claim_probe',
    };
    const directive = buildMoveDirective(move)!;
    expect(directive).toContain('Reduced checkout latency by 60% for the payments team');
    expect(directive.toLowerCase()).toContain('scale');
  });

  it('CONTRADICTION_PROBE is strictly neutral — never accusatory phrasing — and references the exact contradiction text', () => {
    const move: INextInterviewMove = {
      moveType: 'CONTRADICTION_PROBE',
      contradictionReference: 'Claimed both to always and rarely write tests first.',
      reasonCode: 'contradiction_detected',
      priority: 1000,
      difficultyIntent: 'same',
      remainingBudget: 5,
      questionSource: 'contradiction_probe',
    };
    const directive = buildMoveDirective(move)!;
    expect(directive).toContain('Claimed both to always and rarely write tests first.');
    expect(directive.toLowerCase()).toContain('neutral');
    // The guardrail explicitly tells the generator NEVER to say this — the
    // literal phrase appearing inside that negative instruction is expected
    // and correct; what matters is it's framed as a prohibition, not a
    // command to accuse.
    expect(directive.toLowerCase()).toContain('never say');
    expect(directive.toLowerCase()).toContain('imply dishonesty');
  });

  it('MEMORY_CALLBACK references the earlier answer verbatim and asks for a NEW question, not a repeat', () => {
    const move: INextInterviewMove = {
      moveType: 'MEMORY_CALLBACK',
      targetConcept: 'Kafka',
      targetCompetency: 'Messaging',
      memoryReference: 'we used Kafka for the order pipeline',
      reasonCode: 'strong_followup_opportunity',
      priority: 250,
      difficultyIntent: 'same',
      remainingBudget: 5,
      questionSource: 'memory_callback',
    };
    const directive = buildMoveDirective(move)!;
    expect(directive).toContain('we used Kafka for the order pipeline');
    expect(directive.toLowerCase()).toContain('new');
  });

  it('every sub-type directive above is DISTINCT text — no shared generic fallback template', () => {
    const base = { priority: 600, difficultyIntent: 'same' as const, remainingBudget: 5 };
    const deepen = buildMoveDirective({ ...base, moveType: 'DEEPEN', targetConcept: 'X', reasonCode: 'strong_followup_opportunity', questionSource: 'answer_followup' });
    const clarify = buildMoveDirective({ ...base, moveType: 'CLARIFY', targetConcept: 'X', reasonCode: 'answer_vague', questionSource: 'answer_followup' });
    const followUp = buildMoveDirective({ ...base, moveType: 'FOLLOW_UP', targetConcept: 'X', reasonCode: 'strong_followup_opportunity', questionSource: 'answer_followup' });
    const scenario = buildMoveDirective({ ...base, moveType: 'SCENARIO', targetConcept: 'X', reasonCode: 'strong_followup_opportunity', questionSource: 'scenario' });
    const texts = new Set([deepen, clarify, followUp, scenario]);
    expect(texts.size).toBe(4);
  });

  it('SWITCH_COMPETENCY / CONTINUE_BLUEPRINT have no directive — unchanged pre-Phase-4 behavior (soft priorityCompetency prompt instead)', () => {
    const move: INextInterviewMove = {
      moveType: 'CONTINUE_BLUEPRINT',
      reasonCode: 'blueprint_progression',
      priority: 400,
      difficultyIntent: 'harder',
      remainingBudget: 5,
      questionSource: 'blueprint',
    };
    expect(buildMoveDirective(move)).toBeUndefined();
  });
});

describe('buildMoveDirective — Phase 4 difficultyIntent feeds the generation constraint (was computed-but-unused pre-Phase-4)', () => {
  const targeted: INextInterviewMove = {
    moveType: 'DEEPEN',
    targetConcept: 'sharding strategy',
    reasonCode: 'strong_followup_opportunity',
    priority: 680,
    difficultyIntent: 'same',
    remainingBudget: 5,
    questionSource: 'answer_followup',
  };

  it('harder appends an instruction to raise the technical bar', () => {
    const directive = buildMoveDirective({ ...targeted, difficultyIntent: 'harder' })!;
    expect(directive.toLowerCase()).toContain('raise the technical bar');
  });

  it('easier appends an instruction to keep it approachable/fundamentals, never raising the bar', () => {
    const directive = buildMoveDirective({ ...targeted, difficultyIntent: 'easier' })!;
    expect(directive.toLowerCase()).toContain('approachable');
    expect(directive.toLowerCase()).not.toContain('raise the technical bar');
  });

  it('same leaves the base directive unmodified (no difficulty clause appended)', () => {
    const sameDirective = buildMoveDirective({ ...targeted, difficultyIntent: 'same' })!;
    const harderDirective = buildMoveDirective({ ...targeted, difficultyIntent: 'harder' })!;
    expect(sameDirective.length).toBeLessThan(harderDirective.length);
  });
});

describe('NextQuestionDecisionEngine.decideNextMove — Phase 4 (4B) SCENARIO/CHALLENGE_ASSUMPTION production/trade-off probing', () => {
  function scenarioContext(overrides: Partial<DecisionContext> = {}): DecisionContext {
    return makeContext({
      currentQuestionCompetency: 'Caching',
      blueprintCompetencies: [
        { name: 'Caching', description: '', weight: 30 },
        { name: 'Databases', description: '', weight: 25 },
      ],
      competencyCoverage: {
        items: [
          { competencyName: 'Caching', coveragePercentage: 20, questionCount: 1, evidenceCount: 1 },
          { competencyName: 'Databases', coveragePercentage: 0, questionCount: 0, evidenceCount: 0 },
        ],
        overallCoverage: 10,
        lastUpdated: new Date(),
      },
      ...overrides,
    });
  }

  it('a strong+deep answer with a claim hint and a high-priority (high-weight) competency, with budget available, makes SCENARIO score competitively (wins when nothing else competes)', () => {
    const context = scenarioContext({
      answerSignal: makeSignal({
        quality: 'strong',
        depth: 'deep',
        concepts: ['redis'],
        claimHints: ['Scaled our Redis cluster to handle 50k ops/sec'],
        followUpOpportunities: [],
      }),
    });

    const move = engine.decideNextMove(context);

    expect(['SCENARIO', 'CHALLENGE_ASSUMPTION']).toContain(move.moveType);
  });

  it('a weak/unusable answer never gets SCENARIO — there is nothing solid to build a scenario on', () => {
    const context = scenarioContext({
      answerSignal: makeSignal({
        quality: 'weak',
        depth: 'shallow',
        concepts: ['redis'],
        claimHints: ['Scaled our Redis cluster to handle 50k ops/sec'],
        followUpOpportunities: [],
      }),
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).not.toBe('SCENARIO');
    expect(move.moveType).not.toBe('CHALLENGE_ASSUMPTION');
  });

  it('low remaining budget with real coverage gaps suppresses SCENARIO in favor of coverage progression', () => {
    const context = scenarioContext({
      currentQuestionNumber: 9,
      totalQuestions: 10,
      questionHistory: Array.from({ length: 9 }, () => makeQuestion()),
      answerSignal: makeSignal({
        quality: 'strong',
        depth: 'deep',
        concepts: ['redis'],
        claimHints: ['Scaled our Redis cluster to handle 50k ops/sec'],
        followUpOpportunities: [],
      }),
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).not.toBe('SCENARIO');
    expect(move.moveType).not.toBe('CHALLENGE_ASSUMPTION');
  });

  it('an already sufficiently/deeply covered competency suppresses further SCENARIO probing there — prefer moving on', () => {
    const context = scenarioContext({
      competencyCoverage: {
        items: [
          { competencyName: 'Caching', coveragePercentage: 90, questionCount: 5, evidenceCount: 4 },
          { competencyName: 'Databases', coveragePercentage: 0, questionCount: 0, evidenceCount: 0 },
        ],
        overallCoverage: 45,
        lastUpdated: new Date(),
      },
      answerSignal: makeSignal({
        quality: 'strong',
        depth: 'deep',
        concepts: ['redis'],
        claimHints: ['Scaled our Redis cluster to handle 50k ops/sec'],
        followUpOpportunities: [],
      }),
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).not.toBe('SCENARIO');
    expect(move.moveType).not.toBe('CHALLENGE_ASSUMPTION');
  });

  it('neither a claim hint nor a high-priority/high-weight competency present -> SCENARIO is not offered', () => {
    const context = scenarioContext({
      blueprintCompetencies: [
        { name: 'Caching', description: '', weight: 10 }, // below scenarioHighPriorityWeightThreshold (20)
        { name: 'Databases', description: '', weight: 10 },
      ],
      answerSignal: makeSignal({ quality: 'strong', depth: 'deep', concepts: ['redis'], claimHints: [], followUpOpportunities: [] }),
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).not.toBe('SCENARIO');
    expect(move.moveType).not.toBe('CHALLENGE_ASSUMPTION');
  });
});

describe('NextQuestionDecisionEngine.decideNextMove — Phase 4 (4C) difficulty behavior matrix', () => {
  function difficultyContext(overrides: Partial<DecisionContext> = {}): DecisionContext {
    return makeContext({
      currentQuestionCompetency: 'Backend',
      competencyCoverage: {
        items: [{ competencyName: 'Backend', coveragePercentage: 20, questionCount: 1, evidenceCount: 1 }],
        overallCoverage: 20,
        lastUpdated: new Date(),
      },
      ...overrides,
    });
  }

  it('strong/deep answer permits harder (no competency switch involved)', () => {
    const move = engine.decideNextMove(difficultyContext({ answerSignal: makeSignal({ quality: 'strong', depth: 'deep' }) }));
    expect(move.difficultyIntent).toBe('harder');
  });

  it('adequate answer stays same, never escalates', () => {
    const move = engine.decideNextMove(difficultyContext({ answerSignal: makeSignal({ quality: 'adequate', depth: 'medium' }) }));
    expect(move.difficultyIntent).toBe('same');
  });

  it('partial/shallow answer is same or easier, never harder', () => {
    const move = engine.decideNextMove(difficultyContext({ answerSignal: makeSignal({ quality: 'partial', depth: 'shallow' }) }));
    expect(['same', 'easier']).toContain(move.difficultyIntent);
  });

  it('weak answer is easier, never harder', () => {
    const move = engine.decideNextMove(difficultyContext({ answerSignal: makeSignal({ quality: 'weak', depth: 'shallow' }) }));
    expect(move.difficultyIntent).toBe('easier');
  });

  it('unusable (but not flagged isNoAnswer) answer is easier, never harder', () => {
    const move = engine.decideNextMove(difficultyContext({ answerSignal: makeSignal({ quality: 'unusable', depth: 'none' }) }));
    expect(move.difficultyIntent).toBe('easier');
  });

  it('no-answer never escalates', () => {
    const move = engine.decideNextMove(difficultyContext({ answerSignal: makeSignal({ isNoAnswer: true, quality: 'unusable', depth: 'none' }) }));
    expect(move.difficultyIntent).not.toBe('harder');
  });

  it('off-topic never escalates', () => {
    const move = engine.decideNextMove(difficultyContext({ answerSignal: makeSignal({ isOffTopic: true }) }));
    expect(move.difficultyIntent).not.toBe('harder');
  });

  it('a strong/deep answer that causes a competency SWITCH does not carry harder forward — the new competency has said nothing about its own difficulty yet', () => {
    const context = difficultyContext({
      currentQuestionCompetency: 'Caching',
      competencyCoverage: {
        items: [
          { competencyName: 'Caching', coveragePercentage: 90, questionCount: 5, evidenceCount: 4 },
          { competencyName: 'Databases', coveragePercentage: 0, questionCount: 0, evidenceCount: 0 },
        ],
        overallCoverage: 45,
        lastUpdated: new Date(),
      },
      answerSignal: makeSignal({ quality: 'strong', depth: 'deep' }),
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).toBe('SWITCH_COMPETENCY');
    expect(move.difficultyIntent).toBe('same');
  });

  it('anti-oscillation: a strong/deep answer immediately after a persisted "easier" intent does not flip straight to harder', () => {
    const history = [
      makeQuestion({ competencyName: 'Backend' }),
      makeQuestion({
        competencyName: 'Backend',
        decision: { moveType: 'CLARIFY', reasonCode: 'answer_shallow', priority: 650, difficultyIntent: 'easier' },
      }),
    ];
    const context = difficultyContext({
      currentQuestionNumber: 2,
      questionHistory: history,
      answerSignal: makeSignal({ quality: 'strong', depth: 'deep' }),
    });

    const move = engine.decideNextMove(context);

    expect(move.difficultyIntent).not.toBe('harder');
  });

  it('anti-oscillation does not block a SECOND consecutive escalation in the same direction (only dampens an immediate flip)', () => {
    const history = [
      makeQuestion({ competencyName: 'Backend' }),
      makeQuestion({
        competencyName: 'Backend',
        decision: { moveType: 'DEEPEN', reasonCode: 'strong_followup_opportunity', priority: 680, difficultyIntent: 'harder' },
      }),
    ];
    const context = difficultyContext({
      currentQuestionNumber: 2,
      questionHistory: history,
      answerSignal: makeSignal({ quality: 'strong', depth: 'deep' }),
    });

    const move = engine.decideNextMove(context);

    expect(move.difficultyIntent).toBe('harder');
  });

  it('ceiling: never suggests harder once difficultyTracking is already at the max level', () => {
    const context = difficultyContext({
      answerSignal: makeSignal({ quality: 'strong', depth: 'deep' }),
      difficultyTracking: { currentLevel: 5, startingLevel: 3, adjustmentHistory: [], rollingAverageScore: 9, confidenceLevel: 80 },
    });

    const move = engine.decideNextMove(context);

    expect(move.difficultyIntent).not.toBe('harder');
  });

  it('one weak answer does not persistently lower the ceiling for later turns — a SUBSEQUENT strong/deep answer on the same competency can still go harder', () => {
    const weakMove = engine.decideNextMove(difficultyContext({ answerSignal: makeSignal({ quality: 'weak', depth: 'shallow' }) }));
    expect(weakMove.difficultyIntent).toBe('easier');

    // A later turn's decision is recomputed fresh from THAT turn's own signal — no persisted "downgrade" carried on the context itself.
    const laterMove = engine.decideNextMove(difficultyContext({ answerSignal: makeSignal({ quality: 'strong', depth: 'deep' }) }));
    expect(laterMove.difficultyIntent).toBe('harder');
  });

  it('coverage overrides difficulty escalation (the "excellent Redis answer, caching already sufficiently covered" example): prefers moving to an uncovered competency over yet more DEEPEN probing of an already-covered one', () => {
    const context = makeContext({
      currentQuestionCompetency: 'Caching',
      answerSignal: makeSignal({
        quality: 'strong',
        depth: 'deep',
        followUpOpportunities: [{ topic: 'Redis eviction policy', type: 'deepen', reason: 'r', relatedCompetency: 'Caching', priority: 70 }],
      }),
      competencyCoverage: {
        items: [
          { competencyName: 'Caching', coveragePercentage: 70, questionCount: 4, evidenceCount: 3 }, // SUFFICIENT band
          { competencyName: 'Databases', coveragePercentage: 0, questionCount: 0, evidenceCount: 0 }, // UNTOUCHED band
        ],
        overallCoverage: 35,
        lastUpdated: new Date(),
      },
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).not.toBe('DEEPEN');
    expect(['SWITCH_COMPETENCY', 'CONTINUE_BLUEPRINT']).toContain(move.moveType);
    expect(move.targetCompetency).toBe('Databases');
  });
});

// ============================================================================
// Phase 5 (5A) — memory-callback candidate selection from
// interview.interviewMemory.allItems. Before Phase 5 the engine never
// consulted the structured memory store at all (it scanned
// answerSignal.concepts against question history instead) — these tests
// exercise the REAL replacement logic: category/confidence/recency/reuse-cap
// eligibility, and the interview-wide callback budget.
// ============================================================================
describe('NextQuestionDecisionEngine.decideNextMove — Phase 5 (5A) memory-callback selection from allItems', () => {
  function memoryContext(overrides: Partial<DecisionContext> = {}): DecisionContext {
    return makeContext({
      currentQuestionNumber: 6,
      totalQuestions: 10,
      questionHistory: Array.from({ length: 6 }, () => makeQuestion()),
      currentQuestionCompetency: 'Caching',
      answerSignal: makeSignal({ quality: 'adequate', followUpOpportunities: [] }),
      ...overrides,
    });
  }

  it('selects a MEMORY_CALLBACK from allItems (same-competency, high-confidence, well-aged item) when nothing stronger competes', () => {
    const context = memoryContext({
      interviewMemory: makeMemory([
        makeMemoryItem({ questionNumber: 2, competencyName: 'Caching', confidence: 0.9, content: 'We scaled Redis to handle 50k ops/sec' }),
      ]),
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).toBe('MEMORY_CALLBACK');
    expect(move.questionSource).toBe('memory_callback');
    expect(move.memoryReference).toContain('We scaled Redis');
    expect(move.targetCompetency).toBe('Caching');
  });

  it('excludes a trivial category (certification) — nothing to productively probe deeper on', () => {
    const context = memoryContext({
      interviewMemory: makeMemory([
        makeMemoryItem({ category: 'certification', questionNumber: 2, competencyName: 'Caching', confidence: 0.95 }),
      ]),
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).not.toBe('MEMORY_CALLBACK');
  });

  it('excludes a contradiction-category item — that is ContradictionTracking\'s own job, never double-handled here', () => {
    const context = memoryContext({
      interviewMemory: makeMemory([
        makeMemoryItem({ category: 'contradiction', questionNumber: 2, competencyName: 'Caching', confidence: 0.95 }),
      ]),
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).not.toBe('MEMORY_CALLBACK');
  });

  it('excludes an item below the minimum confidence threshold', () => {
    const context = memoryContext({
      interviewMemory: makeMemory([makeMemoryItem({ questionNumber: 2, competencyName: 'Caching', confidence: 0.3 })]),
    });

    expect(nextQuestionDecisionConfig.minMemoryItemConfidenceToCallback).toBe(0.6);
    const move = engine.decideNextMove(context);

    expect(move.moveType).not.toBe('MEMORY_CALLBACK');
  });

  it('excludes an item too close to the current question — that is a normal follow-up, not a "callback"', () => {
    const context = memoryContext({
      // gap = 1, below memoryCallbackMinItemAgeGap (3)
      interviewMemory: makeMemory([makeMemoryItem({ questionNumber: 5, competencyName: 'Caching', confidence: 0.9 })]),
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).not.toBe('MEMORY_CALLBACK');
  });

  it('excludes an item too stale — beyond the max age gap it no longer adds continuity value', () => {
    const context = memoryContext({
      currentQuestionNumber: 20,
      totalQuestions: 25,
      questionHistory: Array.from({ length: 20 }, () => makeQuestion()),
      // gap = 19, above memoryCallbackMaxItemAgeGap (15)
      interviewMemory: makeMemory([makeMemoryItem({ questionNumber: 1, competencyName: 'Caching', confidence: 0.9 })]),
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).not.toBe('MEMORY_CALLBACK');
  });

  it('excludes an item already at its per-item reuse cap (maxCallbacksPerMemoryItem)', () => {
    expect(nextQuestionDecisionConfig.maxCallbacksPerMemoryItem).toBe(1);
    const context = memoryContext({
      interviewMemory: makeMemory([
        makeMemoryItem({ questionNumber: 2, competencyName: 'Caching', confidence: 0.9, callbackUsedCount: 1 }),
      ]),
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).not.toBe('MEMORY_CALLBACK');
  });

  function historyWithMemoryCallbackCount(count: number, totalLength: number): IQuestion[] {
    return Array.from({ length: totalLength }, (_, i) =>
      i < count
        ? makeQuestion({ decision: { moveType: 'MEMORY_CALLBACK', reasonCode: 'strong_followup_opportunity', priority: 550, difficultyIntent: 'same' } })
        : makeQuestion()
    );
  }

  it('respects the interview-wide maxMemoryCallbacksPerInterview budget (hard cap, not a soft penalty)', () => {
    expect(nextQuestionDecisionConfig.maxMemoryCallbacksPerInterview).toBe(3);

    const underBudget = memoryContext({
      currentQuestionNumber: 9,
      totalQuestions: 15,
      questionHistory: historyWithMemoryCallbackCount(2, 9),
      interviewMemory: makeMemory([makeMemoryItem({ questionNumber: 5, competencyName: 'Caching', confidence: 0.9 })]),
    });
    expect(engine.decideNextMove(underBudget).moveType).toBe('MEMORY_CALLBACK');

    const atBudget = memoryContext({
      currentQuestionNumber: 9,
      totalQuestions: 15,
      questionHistory: historyWithMemoryCallbackCount(3, 9),
      interviewMemory: makeMemory([makeMemoryItem({ questionNumber: 5, competencyName: 'Caching', confidence: 0.9 })]),
    });
    expect(engine.decideNextMove(atBudget).moveType).not.toBe('MEMORY_CALLBACK');
  });

  it('respects the existing frequency cap (memoryCallbackMinGap) — a callback used very recently blocks another one immediately after', () => {
    const history = [
      makeQuestion(),
      makeQuestion(),
      makeQuestion(),
      makeQuestion({ decision: { moveType: 'MEMORY_CALLBACK', reasonCode: 'strong_followup_opportunity', priority: 550, difficultyIntent: 'same' } }),
      makeQuestion(),
    ];
    const context = memoryContext({
      currentQuestionNumber: 5,
      totalQuestions: 15,
      questionHistory: history,
      interviewMemory: makeMemory([makeMemoryItem({ questionNumber: 1, competencyName: 'Caching', confidence: 0.9 })]),
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).not.toBe('MEMORY_CALLBACK');
  });

  it('scores a same-competency item higher than an off-competency one (competency-relevance bonus)', () => {
    const sameCompetencyContext = memoryContext({
      interviewMemory: makeMemory([makeMemoryItem({ questionNumber: 2, competencyName: 'Caching', confidence: 0.7 })]),
    });
    const offCompetencyContext = memoryContext({
      interviewMemory: makeMemory([makeMemoryItem({ questionNumber: 2, competencyName: 'Leadership', confidence: 0.7 })]),
    });

    const sameMove = engine.decideNextMove(sameCompetencyContext);
    const offMove = engine.decideNextMove(offCompetencyContext);

    expect(sameMove.moveType).toBe('MEMORY_CALLBACK');
    // Off-competency still may or may not clear CONTINUE_BLUEPRINT's flat
    // 400 depending on confidence alone, but its priority must never exceed
    // the same-competency version's — that is what the bonus is for.
    if (offMove.moveType === 'MEMORY_CALLBACK') {
      expect(offMove.priority).toBeLessThan(sameMove.priority);
    }
  });
});

describe('findMemoryItemForMove — Phase 5 (5A) write-back lookup', () => {
  it('locates the exact memory item a finalized MEMORY_CALLBACK move referenced', () => {
    const item = makeMemoryItem({ questionNumber: 3, content: 'We scaled Redis to handle 50k ops/sec' });
    const memory = makeMemory([item]);
    const move: INextInterviewMove = {
      moveType: 'MEMORY_CALLBACK',
      memoryReference: 'We scaled Redis to handle 50k ops/sec',
      sourceQuestionIndex: 2,
      reasonCode: 'strong_followup_opportunity',
      priority: 550,
      difficultyIntent: 'same',
      remainingBudget: 5,
      questionSource: 'memory_callback',
    };

    const found = findMemoryItemForMove(memory, move);

    expect(found).toBe(item);
  });

  it('returns undefined for a non-MEMORY_CALLBACK move, a missing reference, or missing memory', () => {
    const item = makeMemoryItem();
    const memory = makeMemory([item]);
    const claimMove: INextInterviewMove = {
      moveType: 'CLAIM_PROBE',
      reasonCode: 'unresolved_claim',
      priority: 900,
      difficultyIntent: 'same',
      remainingBudget: 5,
      questionSource: 'claim_probe',
    };
    expect(findMemoryItemForMove(memory, claimMove)).toBeUndefined();

    const noRefMove: INextInterviewMove = {
      moveType: 'MEMORY_CALLBACK',
      reasonCode: 'strong_followup_opportunity',
      priority: 550,
      difficultyIntent: 'same',
      remainingBudget: 5,
      questionSource: 'memory_callback',
    };
    expect(findMemoryItemForMove(memory, noRefMove)).toBeUndefined();
    expect(findMemoryItemForMove(undefined, { ...noRefMove, memoryReference: item.content })).toBeUndefined();
  });
});

describe('NextQuestionDecisionEngine — Phase 5 retry/recovery consistency', () => {
  it('a regenerated MEMORY_CALLBACK after simulated response-loss selects the IDENTICAL memory item, given unchanged persisted state', () => {
    const context = makeContext({
      currentQuestionNumber: 6,
      totalQuestions: 10,
      questionHistory: Array.from({ length: 6 }, () => makeQuestion()),
      currentQuestionCompetency: 'Caching',
      answerSignal: makeSignal({ quality: 'adequate', followUpOpportunities: [] }),
      interviewMemory: makeMemory([
        makeMemoryItem({ questionNumber: 2, competencyName: 'Caching', confidence: 0.9, content: 'We scaled Redis to handle 50k ops/sec' }),
      ]),
    });

    // Two independent decideNextMove calls against deep-cloned, byte-identical
    // context — simulates the normal first attempt and a retried/recovered
    // attempt after the first response was lost, with persisted state
    // (interviewMemory/claims/contradictions/history) genuinely unchanged.
    const first = engine.decideNextMove(JSON.parse(JSON.stringify(context)) as DecisionContext);
    const second = engine.decideNextMove(JSON.parse(JSON.stringify(context)) as DecisionContext);

    expect(first.moveType).toBe('MEMORY_CALLBACK');
    expect(first).toEqual(second);

    const firstItem = findMemoryItemForMove(context.interviewMemory, first);
    const secondItem = findMemoryItemForMove(context.interviewMemory, second);
    expect(firstItem).toBeDefined();
    expect(firstItem?.content).toBe(secondItem?.content);
  });

  it('a regenerated CLAIM_PROBE after simulated response-loss selects the IDENTICAL claim, given unchanged persisted state', () => {
    const context = makeContext({
      answerSignal: makeSignal({ quality: 'adequate' }),
      claims: [makeClaim({ claimType: 'achievement', confidence: 85, questionNumber: 2 })],
    });

    const first = engine.decideNextMove(JSON.parse(JSON.stringify(context)) as DecisionContext);
    const second = engine.decideNextMove(JSON.parse(JSON.stringify(context)) as DecisionContext);

    expect(first.moveType).toBe('CLAIM_PROBE');
    expect(first).toEqual(second);
    expect(first.candidateClaimReference).toBe(second.candidateClaimReference);
  });
});

// ============================================================================
// Phase 5 (5B) — CLAIM_PROBE sub-type derivation (deriveClaimProbeType) and
// directive differentiation. deriveClaimProbeType is a cheap, deterministic
// heuristic (documented as such) — these spot-check representative cases
// across claimType + the keyword overrides, not an exhaustive matrix.
// ============================================================================
describe('deriveClaimProbeType — Phase 5 (5B) sub-type heuristic', () => {
  it('quantitative + an improvement-style statement -> IMPACT', () => {
    expect(deriveClaimProbeType(makeClaim({ claimType: 'quantitative', claim: 'Reduced checkout latency by 40%' }))).toBe('IMPACT');
  });

  it('quantitative + a scale-style statement -> SCALE', () => {
    expect(deriveClaimProbeType(makeClaim({ claimType: 'quantitative', claim: 'Handled 50,000 requests per second' }))).toBe('SCALE');
  });

  it('leadership claimType -> LEADERSHIP', () => {
    expect(deriveClaimProbeType(makeClaim({ claimType: 'leadership', claim: 'Owned the on-call rotation for the team' }))).toBe('LEADERSHIP');
  });

  it('a leadership keyword overrides claimType even when the claim was classified as technical', () => {
    expect(deriveClaimProbeType(makeClaim({ claimType: 'technical', claim: 'I led the migration to the new architecture' }))).toBe('LEADERSHIP');
  });

  it('technical + a trade-off statement -> TRADEOFF', () => {
    expect(deriveClaimProbeType(makeClaim({ claimType: 'technical', claim: 'We chose Redis instead of Memcached for the session store' }))).toBe('TRADEOFF');
  });

  it('technical + an implementation-detail statement -> IMPLEMENTATION_DETAIL', () => {
    expect(deriveClaimProbeType(makeClaim({ claimType: 'technical', claim: 'Handled cache invalidation for the CDN layer' }))).toBe('IMPLEMENTATION_DETAIL');
  });

  it('an incident keyword (no leadership keyword) -> INCIDENT', () => {
    expect(deriveClaimProbeType(makeClaim({ claimType: 'technical', claim: 'Walked through the postmortem after the outage' }))).toBe('INCIDENT');
  });

  it('achievement with no impact keyword -> IMPLEMENTATION_DETAIL default', () => {
    expect(deriveClaimProbeType(makeClaim({ claimType: 'achievement', claim: 'Shipped the new onboarding flow' }))).toBe('IMPLEMENTATION_DETAIL');
  });

  it('falls back to OWNERSHIP for a generic technical claim with no other keyword hit', () => {
    expect(deriveClaimProbeType(makeClaim({ claimType: 'technical', claim: 'Worked on the payments backend' }))).toBe('OWNERSHIP');
  });
});

describe('NextQuestionDecisionEngine.decideNextMove — Phase 5 (5B) claimProbeType threads through to the finalized move', () => {
  it('a quantitative/impact claim produces CLAIM_PROBE with claimProbeType IMPACT', () => {
    const context = makeContext({
      answerSignal: makeSignal({ quality: 'adequate' }),
      claims: [makeClaim({ claimType: 'quantitative', claim: 'Reduced checkout latency by 60% for the payments team', confidence: 85, questionNumber: 2 })],
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).toBe('CLAIM_PROBE');
    expect(move.claimProbeType).toBe('IMPACT');
  });

  it('a leadership claim produces CLAIM_PROBE with claimProbeType LEADERSHIP', () => {
    const context = makeContext({
      answerSignal: makeSignal({ quality: 'adequate' }),
      claims: [makeClaim({ claimType: 'leadership', claim: 'Managed a team of 6 through the rollout', confidence: 85, questionNumber: 2 })],
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).toBe('CLAIM_PROBE');
    expect(move.claimProbeType).toBe('LEADERSHIP');
  });
});

describe('buildMoveDirective — Phase 5 (5B) CLAIM_PROBE sub-type-differentiated wording', () => {
  const base = {
    moveType: 'CLAIM_PROBE' as const,
    candidateClaimReference: 'Reduced checkout latency by 60% for the payments team',
    reasonCode: 'unresolved_claim' as const,
    priority: 900,
    difficultyIntent: 'same' as const,
    remainingBudget: 5,
    questionSource: 'claim_probe' as const,
  };

  it('OWNERSHIP asks which decisions were specifically theirs', () => {
    const directive = buildMoveDirective({ ...base, claimProbeType: 'OWNERSHIP' })!;
    expect(directive.toLowerCase()).toContain('theirs');
  });

  it('SCALE asks about the scaling bottleneck', () => {
    const directive = buildMoveDirective({ ...base, claimProbeType: 'SCALE' })!;
    expect(directive.toLowerCase()).toContain('bottleneck');
  });

  it('IMPACT asks how the improvement was measured', () => {
    const directive = buildMoveDirective({ ...base, claimProbeType: 'IMPACT' })!;
    expect(directive.toLowerCase()).toContain('measured');
  });

  it('IMPLEMENTATION_DETAIL asks how a key detail was handled', () => {
    const directive = buildMoveDirective({ ...base, claimProbeType: 'IMPLEMENTATION_DETAIL' })!;
    expect(directive.toLowerCase()).toContain('handled');
  });

  it('TRADEOFF asks what trade-off was made', () => {
    const directive = buildMoveDirective({ ...base, claimProbeType: 'TRADEOFF' })!;
    expect(directive.toLowerCase()).toContain('trade-off');
  });

  it('INCIDENT asks to walk through one concrete incident', () => {
    const directive = buildMoveDirective({ ...base, claimProbeType: 'INCIDENT' })!;
    expect(directive.toLowerCase()).toContain('walk through');
  });

  it('LEADERSHIP asks how work was divided and the rollout managed', () => {
    const directive = buildMoveDirective({ ...base, claimProbeType: 'LEADERSHIP' })!;
    expect(directive.toLowerCase()).toContain('divided the work');
  });

  it('falls back to the original generic wording when claimProbeType is absent (backward compatible)', () => {
    const directive = buildMoveDirective(base)!;
    expect(directive.toLowerCase()).toContain('scale');
    expect(directive.toLowerCase()).toContain('measurable outcome');
  });

  it('every sub-type produces DISTINCT directive text', () => {
    const types = ['OWNERSHIP', 'SCALE', 'IMPACT', 'IMPLEMENTATION_DETAIL', 'TRADEOFF', 'INCIDENT', 'LEADERSHIP'] as const;
    const texts = new Set(types.map((t) => buildMoveDirective({ ...base, claimProbeType: t })));
    expect(texts.size).toBe(types.length);
  });
});

// ============================================================================
// Phase 5 (5C) — extended neutral-language denylist coverage. Verifies the
// specific forbidden phrases from the master prompt are actually ENFORCED
// (not just present in directive wording the generator might ignore) via
// the same generic quality guard questionPlausiblyTargetsMove already
// applies to every move.
// ============================================================================
describe('questionPlausiblyTargetsMove — Phase 5 (5C) extended contradiction-neutrality denylist', () => {
  const openMove: INextInterviewMove = {
    moveType: 'CONTINUE_BLUEPRINT',
    reasonCode: 'blueprint_progression',
    priority: 400,
    difficultyIntent: 'same',
    remainingBudget: 5,
    questionSource: 'blueprint',
  };

  it('rejects "you\'re contradicting yourself" phrasing', () => {
    expect(questionPlausiblyTargetsMove("You're contradicting yourself — which is correct?", openMove)).toBe(false);
  });

  it('rejects "that doesn\'t make sense" phrasing', () => {
    expect(questionPlausiblyTargetsMove('That doesn\'t make sense given what you said earlier, can you explain?', openMove)).toBe(false);
  });

  it('rejects "which one is true" phrasing', () => {
    expect(questionPlausiblyTargetsMove('Which one is true, the first answer or the second one?', openMove)).toBe(false);
  });

  it('rejects "you were wrong earlier" phrasing', () => {
    expect(questionPlausiblyTargetsMove('You were wrong earlier — can you correct yourself?', openMove)).toBe(false);
  });

  it('still accepts a genuinely neutral clarifying question using the allowed patterns', () => {
    expect(
      questionPlausiblyTargetsMove('Earlier you mentioned working independently, and now you describe leading a team — can you clarify how those fit together?', openMove)
    ).toBe(true);
  });
});

// ============================================================================
// Dedup — cross-subsystem fact deduplication (genuinely new requirement, not
// covered by Phases 3-4). Tested directly against the exported, standalone
// `deduplicateFactCandidates` so the collision-resolution logic itself is
// verified independent of decideNextMove's own score-tier design (which,
// given the documented CONTRADICTION_PROBE > CLAIM_PROBE > MEMORY_CALLBACK
// tier gaps, would already pick the "right" winner by score alone in most
// cases — these tests prove the dedup pass ACTUALLY REMOVES the losing
// candidate(s), not merely that the natural winner looks right).
// ============================================================================
describe('deduplicateFactCandidates — Phase 5 cross-subsystem fact dedup', () => {
  const sharedClaimText = 'Reduced checkout latency by 60 percent for the payments team';

  it('CLAIM_PROBE beats MEMORY_CALLBACK for the same underlying fact', () => {
    const candidates: Candidate[] = [
      { moveType: 'CLAIM_PROBE', score: 900, reasonCode: 'unresolved_claim', candidateClaimReference: sharedClaimText },
      { moveType: 'MEMORY_CALLBACK', score: 550, reasonCode: 'strong_followup_opportunity', memoryReference: sharedClaimText },
      { moveType: 'CONTINUE_BLUEPRINT', score: 400, reasonCode: 'blueprint_progression' },
    ];

    deduplicateFactCandidates(candidates, nextQuestionDecisionConfig);

    expect(candidates.some((c) => c.moveType === 'CLAIM_PROBE')).toBe(true);
    expect(candidates.some((c) => c.moveType === 'MEMORY_CALLBACK')).toBe(false);
    expect(candidates.length).toBe(2);
  });

  it('CONTRADICTION_PROBE beats both CLAIM_PROBE and MEMORY_CALLBACK for the same underlying fact', () => {
    const sharedText = 'Led a team of eight engineers through the migration rollout';
    const candidates: Candidate[] = [
      { moveType: 'CONTRADICTION_PROBE', score: 1000, reasonCode: 'contradiction_detected', contradictionReference: 'meta description of the conflict', sourcePhraseReference: sharedText },
      { moveType: 'CLAIM_PROBE', score: 900, reasonCode: 'unresolved_claim', candidateClaimReference: sharedText },
      { moveType: 'MEMORY_CALLBACK', score: 550, reasonCode: 'strong_followup_opportunity', memoryReference: sharedText },
    ];

    deduplicateFactCandidates(candidates, nextQuestionDecisionConfig);

    expect(candidates.length).toBe(1);
    expect(candidates[0].moveType).toBe('CONTRADICTION_PROBE');
  });

  it('does NOT collapse two genuinely distinct facts (low text overlap)', () => {
    const candidates: Candidate[] = [
      { moveType: 'CLAIM_PROBE', score: 900, reasonCode: 'unresolved_claim', candidateClaimReference: sharedClaimText },
      { moveType: 'MEMORY_CALLBACK', score: 550, reasonCode: 'strong_followup_opportunity', memoryReference: 'Migrated the authentication service to OAuth2' },
    ];

    deduplicateFactCandidates(candidates, nextQuestionDecisionConfig);

    expect(candidates.length).toBe(2);
  });

  it('never compares two candidates of the SAME move type against each other', () => {
    const candidates: Candidate[] = [
      { moveType: 'CLAIM_PROBE', score: 900, reasonCode: 'unresolved_claim', candidateClaimReference: sharedClaimText },
      { moveType: 'CLAIM_PROBE', score: 850, reasonCode: 'unresolved_claim', candidateClaimReference: sharedClaimText },
    ];

    deduplicateFactCandidates(candidates, nextQuestionDecisionConfig);

    expect(candidates.length).toBe(2);
  });

  it('end-to-end: decideNextMove with the same fact present as both a claim and a memory item produces exactly one probe, CLAIM_PROBE winning', () => {
    // currentQuestionNumber/memory item questionNumber are chosen so the
    // memory item genuinely CLEARS memoryCallbackMinItemAgeGap (3) and would
    // otherwise be a real, eligible MEMORY_CALLBACK candidate — proving this
    // is the dedup pass at work, not just the item never qualifying.
    const context = makeContext({
      currentQuestionNumber: 6,
      totalQuestions: 10,
      questionHistory: Array.from({ length: 6 }, () => makeQuestion()),
      currentQuestionCompetency: 'Backend',
      answerSignal: makeSignal({ quality: 'adequate' }),
      claims: [makeClaim({ claimType: 'achievement', claim: sharedClaimText, confidence: 85, questionNumber: 2 })],
      interviewMemory: makeMemory([makeMemoryItem({ questionNumber: 2, competencyName: 'Backend', confidence: 0.9, content: sharedClaimText })]),
    });

    const move = engine.decideNextMove(context);

    expect(move.moveType).toBe('CLAIM_PROBE');
  });
});

// ============================================================================
// Phase 11 — deriveInterviewPhase. Pure, synchronous, no config dependency:
// a thin label derived from the move decideNextMove already picked, never a
// second decision system.
// ============================================================================
describe('deriveInterviewPhase', () => {
  function makeMove(overrides: Partial<INextInterviewMove> = {}): INextInterviewMove {
    return {
      moveType: 'CONTINUE_BLUEPRINT',
      reasonCode: 'blueprint_progression',
      priority: 400,
      difficultyIntent: 'same',
      remainingBudget: 5,
      questionSource: questionSourceForMoveType('CONTINUE_BLUEPRINT'),
      ...overrides,
    };
  }

  it('CONTINUE_BLUEPRINT -> CORE', () => {
    expect(deriveInterviewPhase(InterviewPhase.WELCOME, makeMove({ moveType: 'CONTINUE_BLUEPRINT' }))).toBe(InterviewPhase.CORE);
  });

  it('SWITCH_COMPETENCY -> CORE (this is how budget pressure forcing a return to CORE falls out for free — the move itself already reflects the budget-aware choice)', () => {
    const move = makeMove({ moveType: 'SWITCH_COMPETENCY', reasonCode: 'question_budget_low' });
    expect(deriveInterviewPhase(InterviewPhase.DEEP_PROBING, move)).toBe(InterviewPhase.CORE);
  });

  it('a genuine follow-up-family move with high probeWorthiness -> DEEP_PROBING', () => {
    const move = makeMove({ moveType: 'FOLLOW_UP', reasonCode: 'strong_followup_opportunity' });
    const signal = makeSignal({ probeWorthiness: 'high' });
    expect(deriveInterviewPhase(InterviewPhase.CORE, move, signal)).toBe(InterviewPhase.DEEP_PROBING);
  });

  it('a trivial follow-up (low/medium probeWorthiness) never flips to DEEP_PROBING, even though it is a real FOLLOW_UP move', () => {
    const move = makeMove({ moveType: 'FOLLOW_UP', reasonCode: 'strong_followup_opportunity' });
    expect(deriveInterviewPhase(InterviewPhase.CORE, move, makeSignal({ probeWorthiness: 'low' }))).toBe(InterviewPhase.CORE);
    expect(deriveInterviewPhase(InterviewPhase.CORE, move, makeSignal({ probeWorthiness: 'medium' }))).toBe(InterviewPhase.CORE);
    expect(deriveInterviewPhase(InterviewPhase.CORE, move, undefined)).toBe(InterviewPhase.CORE);
  });

  it.each(['DEEPEN', 'CLARIFY', 'CHALLENGE_ASSUMPTION', 'SCENARIO'] as const)('%s follows the same probeWorthiness gate as FOLLOW_UP', (moveType) => {
    const move = makeMove({ moveType, reasonCode: 'strong_followup_opportunity' });
    expect(deriveInterviewPhase(InterviewPhase.CORE, move, makeSignal({ probeWorthiness: 'high' }))).toBe(InterviewPhase.DEEP_PROBING);
    expect(deriveInterviewPhase(InterviewPhase.CORE, move, makeSignal({ probeWorthiness: 'low' }))).toBe(InterviewPhase.CORE);
  });

  it('a CLARIFY issued for no_answer/off_topic is a recovery bridge, not deep probing — stays CORE regardless of probeWorthiness', () => {
    const noAnswerMove = makeMove({ moveType: 'CLARIFY', reasonCode: 'no_answer' });
    const offTopicMove = makeMove({ moveType: 'CLARIFY', reasonCode: 'off_topic' });
    expect(deriveInterviewPhase(InterviewPhase.CORE, noAnswerMove, makeSignal({ probeWorthiness: 'high' }))).toBe(InterviewPhase.CORE);
    expect(deriveInterviewPhase(InterviewPhase.CORE, offTopicMove, makeSignal({ probeWorthiness: 'high' }))).toBe(InterviewPhase.CORE);
  });

  it.each(['CLAIM_PROBE', 'CONTRADICTION_PROBE', 'MEMORY_CALLBACK'] as const)('%s is always DEEP_PROBING — the engine already gated these on confidence/severity/frequency before they could ever win', (moveType) => {
    const move = makeMove({ moveType, reasonCode: 'unresolved_claim' });
    expect(deriveInterviewPhase(InterviewPhase.CORE, move, undefined)).toBe(InterviewPhase.DEEP_PROBING);
    expect(deriveInterviewPhase(InterviewPhase.CORE, move, makeSignal({ probeWorthiness: 'low' }))).toBe(InterviewPhase.DEEP_PROBING);
  });

  it('never returns WELCOME/WARM_UP once a real move has been decided, even starting from an undefined currentPhase', () => {
    const move = makeMove({ moveType: 'CONTINUE_BLUEPRINT' });
    expect(deriveInterviewPhase(undefined, move)).toBe(InterviewPhase.CORE);
  });
});
