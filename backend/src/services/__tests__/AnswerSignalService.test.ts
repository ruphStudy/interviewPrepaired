/**
 * Unit tests for the Phase 2 "fast answer signal" derivation —
 * `AnswerSignalService.buildFastSignal` (and its supporting helpers
 * `buildFallbackAnswerSignal`/`hasCompleteAnswerSignal`). The whole point
 * of this service is that it makes ZERO additional AI calls: every
 * AI-derived input (the evaluation, the claims, the contradictions) is
 * passed in already-computed, exactly like `InterviewService.submitAnswer`
 * already computes it. No mongoose connection/database used — matches this
 * repo's "pure business logic" test convention (see
 * InterviewService.questionTagging.test.ts).
 */

import { AnswerSignalService, buildFallbackAnswerSignal, hasCompleteAnswerSignal } from '../AnswerSignalService';
import { DynamicEvaluationResponse } from '../OpenAIService';
import { IVerifiableClaim } from '../../models/ClaimVerification.model';
import { IContradiction } from '../../models/ContradictionTracking.model';

const service = new AnswerSignalService();

function makeEvaluation(overrides: Partial<DynamicEvaluationResponse> = {}): DynamicEvaluationResponse {
  return {
    dimensions: [],
    overallScore: 5,
    strengths: [],
    weaknesses: [],
    suggestions: [],
    missingPoints: [],
    ...overrides,
  };
}

function baseParams(overrides: Partial<Parameters<AnswerSignalService['buildFastSignal']>[0]> = {}) {
  return {
    question: 'How would you design a rate limiter?',
    answer: 'I would use a token bucket algorithm backed by Redis for distributed rate limiting.',
    evaluation: makeEvaluation(),
    claimsThisQuestion: [] as IVerifiableClaim[],
    contradictionsThisQuestion: [] as IContradiction[],
    ...overrides,
  };
}

describe('AnswerSignalService.buildFastSignal', () => {
  it('classifies a strong/complete answer (high score, mostly-covered points) as strong/deep with a valid conversationSignal', () => {
    const evaluation = makeEvaluation({
      overallScore: 9,
      pointComparison: [
        { expectedPoint: 'token bucket', status: 'covered', candidateEvidence: 'e', evaluatorReason: 'r', improvementPoint: '' },
        { expectedPoint: 'distributed coordination', status: 'covered', candidateEvidence: 'e', evaluatorReason: 'r', improvementPoint: '' },
      ],
    });

    const signal = service.buildFastSignal(baseParams({ evaluation, targetCompetency: 'System Design' }));

    expect(signal.quality).toBe('strong');
    expect(signal.depth).toBe('deep');
    expect(signal.isNoAnswer).toBe(false);
    expect(signal.isOffTopic).toBe(false);
    expect(['CONFIDENT_COMPLETE', 'STRONG_EXAMPLE']).toContain(signal.conversationSignal);
    expect(signal.probableCompetency).toBe('System Design');
  });

  it('classifies a shallow/partial answer (mid score, partial coverage) as partial/adequate with PARTIALLY_CORRECT', () => {
    const evaluation = makeEvaluation({
      overallScore: 6,
      pointComparison: [
        { expectedPoint: 'token bucket', status: 'partial', candidateEvidence: 'e', evaluatorReason: 'r', improvementPoint: 'Explain the refill rate.' },
        { expectedPoint: 'distributed coordination', status: 'missing', candidateEvidence: '', evaluatorReason: 'r', improvementPoint: 'Discuss Redis coordination.' },
      ],
    });

    const signal = service.buildFastSignal(baseParams({ evaluation }));

    expect(['adequate', 'partial']).toContain(signal.quality);
    expect(signal.conversationSignal).toBe('PARTIALLY_CORRECT');
    expect(signal.unclearPoints.length).toBeGreaterThan(0);
    expect(signal.followUpOpportunities.length).toBeGreaterThan(0);
  });

  it('classifies a no-answer (empty/refusal text) as unusable/none/NO_ANSWER regardless of evaluation content', () => {
    const signal = service.buildFastSignal(
      baseParams({ answer: "I don't know", evaluation: makeEvaluation({ overallScore: 0 }) })
    );

    expect(signal.isNoAnswer).toBe(true);
    expect(signal.quality).toBe('unusable');
    expect(signal.depth).toBe('none');
    expect(signal.conversationSignal).toBe('NO_ANSWER');
    expect(signal.unclearPoints).toEqual([]);
    expect(signal.followUpOpportunities).toEqual([]);
  });

  it('does not misclassify a short-but-valid technical answer as no-answer', () => {
    const signal = service.buildFastSignal(baseParams({ answer: 'Use an index.' }));
    expect(signal.isNoAnswer).toBe(false);

    const signal2 = service.buildFastSignal(baseParams({ answer: 'O(log n)' }));
    expect(signal2.isNoAnswer).toBe(false);
  });

  it('classifies an off-topic answer (near-zero score, all points missing) as OFF_TOPIC', () => {
    const evaluation = makeEvaluation({
      overallScore: 0,
      pointComparison: [
        { expectedPoint: 'token bucket', status: 'missing', candidateEvidence: '', evaluatorReason: 'r', improvementPoint: '' },
      ],
    });

    const signal = service.buildFastSignal(baseParams({ answer: 'My favorite food is pizza.', evaluation }));

    expect(signal.isOffTopic).toBe(true);
    expect(signal.isNoAnswer).toBe(false);
    expect(signal.conversationSignal).toBe('OFF_TOPIC');
  });

  it('extracts concepts from answer text via the shared registry and unions with partialConcepts', () => {
    const signal = service.buildFastSignal(
      baseParams({
        answer: 'We used Redis for caching and Kafka for the event stream, deployed on Kubernetes.',
        partialConcepts: ['nodejs'],
      })
    );

    expect(signal.concepts).toEqual(expect.arrayContaining(['redis', 'caching', 'kafka', 'kubernetes', 'nodejs']));
  });

  it('extracts unclear/missing points from pointComparison, falling back to missingPoints/weaknesses when absent', () => {
    const withPointComparison = service.buildFastSignal(
      baseParams({
        evaluation: makeEvaluation({
          overallScore: 5,
          pointComparison: [
            { expectedPoint: 'A', status: 'missing', candidateEvidence: '', evaluatorReason: 'r', improvementPoint: 'Cover A.' },
          ],
        }),
      })
    );
    expect(withPointComparison.unclearPoints).toEqual(['Cover A.']);

    const withoutPointComparison = service.buildFastSignal(
      baseParams({
        evaluation: makeEvaluation({ overallScore: 5, missingPoints: ['Missing B'], weaknesses: ['Weak C'] }),
      })
    );
    expect(withoutPointComparison.unclearPoints).toEqual(expect.arrayContaining(['Missing B', 'Weak C']));
  });

  it('creates follow-up opportunities from missing/partial points, claims, and contradictions, capped and priority-ordered', () => {
    const claims: IVerifiableClaim[] = [
      {
        claim: 'Led a team of 5 engineers',
        claimType: 'leadership',
        questionNumber: 1,
        confidence: 90,
        verificationStatus: 'unverified',
        suggestedFollowUps: [],
        timestamp: new Date(),
      },
    ];
    const contradictions: IContradiction[] = [
      {
        statement1: 'I have 3 years of experience',
        questionNumber1: 1,
        statement2: 'I have 10 years of experience',
        questionNumber2: 2,
        contradiction: 'Experience duration conflicts',
        explanation: 'Different numbers given',
        severity: 'major',
        resolved: false,
        timestamp: new Date(),
      },
    ];
    const evaluation = makeEvaluation({
      overallScore: 5,
      pointComparison: [
        { expectedPoint: 'A', status: 'missing', candidateEvidence: '', evaluatorReason: 'r', improvementPoint: '' },
        { expectedPoint: 'B', status: 'partial', candidateEvidence: '', evaluatorReason: 'r', improvementPoint: '' },
      ],
    });

    const signal = service.buildFastSignal(
      baseParams({ evaluation, claimsThisQuestion: claims, contradictionsThisQuestion: contradictions })
    );

    expect(signal.followUpOpportunities.length).toBeGreaterThan(0);
    expect(signal.followUpOpportunities.length).toBeLessThanOrEqual(5);
    // Contradictions are the highest-priority tier — first in the sorted list.
    expect(signal.followUpOpportunities[0].type).toBe('contradiction_clarification');
    const types = signal.followUpOpportunities.map((o) => o.type);
    expect(types).toEqual(expect.arrayContaining(['deepen', 'claim_verification', 'clarify']));
  });

  it('derives claim hints primarily from existing claimVerification data', () => {
    const claims: IVerifiableClaim[] = [
      {
        claim: 'Scaled the system to 1M users',
        claimType: 'achievement',
        questionNumber: 1,
        confidence: 85,
        verificationStatus: 'unverified',
        suggestedFollowUps: [],
        timestamp: new Date(),
      },
    ];

    const signal = service.buildFastSignal(baseParams({ claimsThisQuestion: claims }));
    expect(signal.claimHints).toEqual(['Scaled the system to 1M users']);
  });

  it('falls back to a light deterministic achievement-verb heuristic ONLY when claimVerification found nothing this turn', () => {
    const signal = service.buildFastSignal(
      baseParams({ answer: 'I personally designed and led the migration to microservices.', claimsThisQuestion: [] })
    );
    expect(signal.claimHints.length).toBe(1);
    expect(signal.claimHints[0].toLowerCase()).toContain('designed');
  });

  it('produces no claim hints when there is no claim data and no achievement-verb language', () => {
    const signal = service.buildFastSignal(baseParams({ answer: 'The time complexity is O(n log n).', claimsThisQuestion: [] }));
    expect(signal.claimHints).toEqual([]);
  });

  it('falls back safely to a minimal signal-shaped result if given malformed/missing evaluation data, without throwing', () => {
    // Simulates an upstream AI/provider failure: evaluation is present but empty/garbage.
    expect(() => service.buildFastSignal(baseParams({ evaluation: {} as DynamicEvaluationResponse }))).not.toThrow();

    const signal = service.buildFastSignal(baseParams({ evaluation: {} as DynamicEvaluationResponse }));
    expect(signal.quality).toBeDefined();
    expect(signal.depth).toBeDefined();
    expect(signal.conversationSignal).toBeDefined();
  });
});

describe('AnswerSignalService.buildFastSignal — Phase 4 (4D) vague-language safety net', () => {
  it('surfaces a CLARIFY opportunity for a generic/vague answer ("we used best practices") that a lenient score + no structured pointComparison would otherwise wave through with nothing to probe', () => {
    const signal = service.buildFastSignal(
      baseParams({
        answer: 'We used best practices to optimize it.',
        evaluation: makeEvaluation({ overallScore: 6 }), // adequate, no pointComparison at all
      })
    );

    expect(signal.quality).toBe('adequate');
    expect(signal.concepts).toEqual([]);
    expect(signal.followUpOpportunities.length).toBeGreaterThan(0);
    expect(signal.followUpOpportunities[0].type).toBe('clarify');
    expect(signal.followUpOpportunities[0].topic.toLowerCase()).toContain('best practices');
  });

  it('does NOT apply the vague-language safety net once the answer mentions a real technical concept, even with the same generic phrasing', () => {
    const signal = service.buildFastSignal(
      baseParams({
        answer: 'We used Redis and best practices to optimize it.',
        evaluation: makeEvaluation({ overallScore: 6 }),
      })
    );

    expect(signal.concepts).toContain('redis');
    // A real concept was detected, so the cheap generic-phrase net intentionally does not fire —
    // this is a narrow last-resort safety net, not a general vagueness classifier.
    expect(signal.followUpOpportunities.find((o) => o.topic.toLowerCase().includes('best practices'))).toBeUndefined();
  });

  it('does NOT apply the vague-language safety net when the answer already scores low (partial/weak/unusable) — those already have a legitimate reason to be probed via existing quality-based handling', () => {
    const signal = service.buildFastSignal(
      baseParams({
        answer: 'We used best practices to optimize it.',
        evaluation: makeEvaluation({ overallScore: 3 }), // weak, not adequate/strong
      })
    );

    expect(signal.quality).toBe('weak');
    expect(signal.followUpOpportunities.every((o) => !o.topic.toLowerCase().includes('best practices'))).toBe(true);
  });

  it('falls back to missingPoints/weaknesses for real follow-up opportunities when the evaluator returns no structured pointComparison at all', () => {
    const signal = service.buildFastSignal(
      baseParams({
        answer: 'We rewrote the service to use async processing.',
        evaluation: makeEvaluation({ overallScore: 5, missingPoints: ['Did not mention idempotency'], weaknesses: ['No mention of retry handling'] }),
      })
    );

    const types = signal.followUpOpportunities.map((o) => o.type);
    expect(types).toEqual(expect.arrayContaining(['deepen', 'clarify']));
  });
});

describe('AnswerSignalService.buildFastSignal — Phase 4 (4D) long/short-answer metadata (descriptive only, never a quality proxy)', () => {
  it('computes wordCount/verbosityClass/durationSeconds as additive descriptive metadata', () => {
    const signal = service.buildFastSignal(baseParams({ answer: 'Use an index.', durationSeconds: 12 }));
    expect(signal.wordCount).toBe(3);
    expect(signal.verbosityClass).toBe('concise');
    expect(signal.durationSeconds).toBe(12);
  });

  it('a SHORT answer is not automatically classified as unusable — a strong evaluator score still yields a strong/deep signal regardless of low word count', () => {
    const evaluation = makeEvaluation({
      overallScore: 9,
      pointComparison: [{ expectedPoint: 'index usage', status: 'covered', candidateEvidence: 'e', evaluatorReason: 'r', improvementPoint: '' }],
    });
    const signal = service.buildFastSignal(baseParams({ answer: 'Use a B-tree index.', evaluation }));

    expect(signal.wordCount).toBeLessThanOrEqual(5);
    expect(signal.verbosityClass).toBe('concise');
    expect(signal.quality).toBe('strong');
    expect(signal.depth).toBe('deep');
  });

  it('a LONG (verbose) answer is not automatically classified as strong — a low evaluator score still yields a weak/partial signal regardless of high word count', () => {
    const longRamblingAnswer = new Array(180).fill('um well I think maybe it depends on stuff').join(' ');
    const evaluation = makeEvaluation({ overallScore: 2 });
    const signal = service.buildFastSignal(baseParams({ answer: longRamblingAnswer, evaluation }));

    expect(signal.wordCount).toBeGreaterThan(150);
    expect(signal.verbosityClass).toBe('verbose');
    expect(['weak', 'unusable', 'partial']).toContain(signal.quality);
    expect(signal.quality).not.toBe('strong');
  });
});

describe('buildFallbackAnswerSignal', () => {
  it('returns a clearly "we do not know" minimal signal, never a fabricated positive result', () => {
    const fallback = buildFallbackAnswerSignal();
    expect(fallback.quality).toBe('unusable');
    expect(fallback.depth).toBe('none');
    expect(fallback.conversationSignal).toBe('NO_ANSWER');
    expect(fallback.isNoAnswer).toBe(true);
    expect(fallback.confidence).toBe(0);
    expect(fallback.followUpOpportunities).toEqual([]);
  });
});

describe('hasCompleteAnswerSignal (persistence idempotency guard)', () => {
  it('is false for a question with no answerSignal at all (legacy question)', () => {
    expect(hasCompleteAnswerSignal({})).toBe(false);
    expect(hasCompleteAnswerSignal(undefined)).toBe(false);
  });

  it('is false for a question whose answerSignal has no quality (incomplete/corrupt)', () => {
    expect(hasCompleteAnswerSignal({ answerSignal: {} as any })).toBe(false);
  });

  it('is true for a question with a complete signal — callers must not overwrite it on a simulated retry', () => {
    const complete = { answerSignal: { ...buildFallbackAnswerSignal(), quality: 'strong' as const } };
    expect(hasCompleteAnswerSignal(complete)).toBe(true);
  });
});
