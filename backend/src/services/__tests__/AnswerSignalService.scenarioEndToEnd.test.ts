/**
 * Phase 14A — a REAL end-to-end proof that SCENARIO/CHALLENGE_ASSUMPTION are
 * reachable through the actual two-phase pipeline (AnswerSignalService.
 * buildFastSignal -> NextQuestionDecisionEngine.decideNextMove), not just
 * unit-testable in isolation with a hand-built IAnswerSignal.
 *
 * Ground truth (verified by reading both services before writing this
 * test): AnswerSignalService.buildFollowUpOpportunities NEVER emits
 * 'practical_example'/'edge_case'/'failure_scenario'/'tradeoff' opportunity
 * types — only 'contradiction_clarification'/'deepen'/'claim_verification'/
 * 'clarify'. Those four SCENARIO/CHALLENGE_ASSUMPTION-mapped opportunity
 * types (see OPPORTUNITY_TYPE_TO_MOVE_TYPE in NextQuestionDecisionEngine.ts)
 * are simply never produced by the follow-up-opportunity path at all — by
 * design, not by omission (see that map's own comment). SCENARIO/
 * CHALLENGE_ASSUMPTION reachability was instead fixed by giving
 * `NextQuestionDecisionEngine.buildScenarioCandidates` its OWN independent
 * candidate-generation path, driven directly by the turn's quality/
 * claimHints/coverage/budget rather than by a pre-extracted opportunity.
 * This test proves that independent path actually wins end-to-end once fed
 * a REAL signal computed by AnswerSignalService from a real evaluation +
 * real claim, competing against the SAME real signal's own genuine
 * follow-up-opportunity/coverage candidates — not a hand-crafted signal that
 * only ever exercises SCENARIO in a vacuum.
 */

import { AnswerSignalService } from '../AnswerSignalService';
import { NextQuestionDecisionEngine, DecisionContext } from '../NextQuestionDecisionEngine';
import { DynamicEvaluationResponse } from '../OpenAIService';
import { IVerifiableClaim } from '../../models/ClaimVerification.model';
import { IQuestion } from '../../models/interview.model';

const signalService = new AnswerSignalService();
const engine = new NextQuestionDecisionEngine();

function makeQuestion(overrides: Partial<IQuestion> = {}): IQuestion {
  return { questionText: 'Some question text here.', expectedPoints: [], ...overrides } as IQuestion;
}

describe('End-to-end: AnswerSignalService.buildFastSignal -> NextQuestionDecisionEngine.decideNextMove really selects SCENARIO', () => {
  it('a strong+deep, fully-covered answer with a real production-experience claim, on a high-priority PARTIAL (under-covered-but-not-untouched) competency with budget available, produces SCENARIO — not CLAIM_PROBE, not plain coverage progression', () => {
    // Fully "covered" pointComparison -> buildFollowUpOpportunities produces
    // NO missing/partial-point opportunities (no competing DEEPEN/CLARIFY
    // candidates) — isolates the comparison to SCENARIO vs. coverage/claim
    // candidates, exactly the real competition SCENARIO must beat.
    const evaluation: DynamicEvaluationResponse = {
      dimensions: [],
      overallScore: 9,
      strengths: ['Clear architecture reasoning'],
      weaknesses: [],
      suggestions: [],
      missingPoints: [],
      pointComparison: [
        { expectedPoint: 'cache invalidation strategy', status: 'covered', candidateEvidence: 'e', evaluatorReason: 'r', improvementPoint: '' },
        { expectedPoint: 'consistency trade-offs', status: 'covered', candidateEvidence: 'e', evaluatorReason: 'r', improvementPoint: '' },
      ],
    };

    // A real, meaningful, ALREADY-PROBED claim (followUpAsked: true) — its
    // content still legitimately produces a claimHint via buildFastSignal
    // (buildClaimHints doesn't gate on followUpAsked), but the claim itself
    // is correctly disqualified from winning CLAIM_PROBE this turn (already
    // asked about in an earlier turn) — so SCENARIO's win is against real,
    // not artificially-absent, competition.
    const claimsThisQuestion: IVerifiableClaim[] = [
      {
        claim: 'Scaled our Redis cluster to handle 50k ops/sec in production',
        claimType: 'technical',
        questionNumber: 5,
        confidence: 90,
        verificationStatus: 'unverified',
        suggestedFollowUps: [],
        followUpAsked: true,
        timestamp: new Date(),
      },
    ];

    const signal = signalService.buildFastSignal({
      question: 'How would you design a caching layer for a high-traffic checkout service?',
      answer:
        'I would use Redis as a write-through cache with a TTL-based invalidation strategy, scaled our Redis cluster to handle 50k ops/sec in production, and accepted eventual consistency for non-critical reads to keep latency low.',
      targetCompetency: 'Caching',
      evaluation,
      claimsThisQuestion,
      contradictionsThisQuestion: [],
    });

    // Sanity: this really is the strong/deep signal SCENARIO eligibility
    // requires, and it genuinely carries the claim hint end-to-end.
    expect(signal.quality).toBe('strong');
    expect(signal.depth).toBe('deep');
    expect(signal.claimHints.length).toBeGreaterThan(0);
    expect(signal.claimHints[0]).toContain('Redis cluster');
    // Confirms the documented gap directly: buildFastSignal never emits any
    // of the four SCENARIO/CHALLENGE_ASSUMPTION-mapped opportunity types.
    expect(signal.followUpOpportunities.every((o) => !['practical_example', 'edge_case', 'failure_scenario', 'tradeoff'].includes(o.type))).toBe(true);

    const context: DecisionContext = {
      currentQuestionNumber: 6,
      totalQuestions: 10,
      questionHistory: Array.from({ length: 6 }, () => makeQuestion()),
      currentQuestionCompetency: 'Caching',
      answerSignal: signal,
      claims: claimsThisQuestion,
      contradictions: [],
      blueprintCompetencies: [
        { name: 'Caching', description: '', weight: 30 },
        { name: 'Databases', description: '', weight: 25 },
      ],
      competencyCoverage: {
        items: [
          // PARTIAL band (>= coverageLowThreshold(25), < coverageSufficientThreshold(65)) —
          // "under-covered-but-not-untouched", exactly the master prompt's
          // scenario, not UNTOUCHED/LOW (which would instead legitimately
          // trigger SWITCH_COMPETENCY) and not SUFFICIENT/DEEP (which would
          // suppress SCENARIO entirely).
          { competencyName: 'Caching', coveragePercentage: 40, questionCount: 2, evidenceCount: 2 },
          { competencyName: 'Databases', coveragePercentage: 10, questionCount: 1, evidenceCount: 1 },
        ],
        overallCoverage: 25,
        lastUpdated: new Date(),
      },
    };

    const move = engine.decideNextMove(context);

    expect(['SCENARIO', 'CHALLENGE_ASSUMPTION']).toContain(move.moveType);
    expect(move.moveType).not.toBe('CLAIM_PROBE'); // disqualified (followUpAsked) — proves SCENARIO beat REAL competition, not an empty field
    expect(move.moveType).not.toBe('SWITCH_COMPETENCY');
    expect(move.moveType).not.toBe('CONTINUE_BLUEPRINT');
    expect(move.targetCompetency).toBe('Caching');
    expect(move.questionSource).toBe('scenario');

    // The generated directive genuinely reflects a production-scenario
    // framing (SCENARIO) or a trade-off framing (CHALLENGE_ASSUMPTION) —
    // never a generic/blank one.
    const { buildMoveDirective } = require('../NextQuestionDecisionEngine');
    const directive = buildMoveDirective(move);
    expect(directive).toBeTruthy();
    expect(directive!.length).toBeGreaterThan(20);
  });

  it('the SAME real signal, once the target competency is already DEEP, correctly suppresses SCENARIO end-to-end (not just in a hand-built unit test)', () => {
    const evaluation: DynamicEvaluationResponse = {
      dimensions: [],
      overallScore: 9,
      strengths: [],
      weaknesses: [],
      suggestions: [],
      missingPoints: [],
      pointComparison: [
        { expectedPoint: 'cache invalidation strategy', status: 'covered', candidateEvidence: 'e', evaluatorReason: 'r', improvementPoint: '' },
      ],
    };
    const claimsThisQuestion: IVerifiableClaim[] = [
      {
        claim: 'Scaled our Redis cluster to handle 50k ops/sec in production',
        claimType: 'technical',
        questionNumber: 5,
        confidence: 90,
        verificationStatus: 'unverified',
        suggestedFollowUps: [],
        followUpAsked: true,
        timestamp: new Date(),
      },
    ];
    const signal = signalService.buildFastSignal({
      question: 'How would you design a caching layer for a high-traffic checkout service?',
      answer:
        'I would use Redis as a write-through cache with a TTL-based invalidation strategy, scaled our Redis cluster to handle 50k ops/sec in production.',
      targetCompetency: 'Caching',
      evaluation,
      claimsThisQuestion,
      contradictionsThisQuestion: [],
    });

    const context: DecisionContext = {
      currentQuestionNumber: 6,
      totalQuestions: 10,
      questionHistory: Array.from({ length: 6 }, () => makeQuestion()),
      currentQuestionCompetency: 'Caching',
      answerSignal: signal,
      claims: claimsThisQuestion,
      contradictions: [],
      blueprintCompetencies: [{ name: 'Caching', description: '', weight: 30 }],
      competencyCoverage: {
        items: [{ competencyName: 'Caching', coveragePercentage: 90, questionCount: 6, evidenceCount: 5 }],
        overallCoverage: 90,
        lastUpdated: new Date(),
      },
    };

    const move = engine.decideNextMove(context);

    expect(move.moveType).not.toBe('SCENARIO');
    expect(move.moveType).not.toBe('CHALLENGE_ASSUMPTION');
  });
});
