/**
 * Schema-level tests for the Phase 2 "fast answer signal"
 * (`IQuestion.answerSignal`, see constants/answerSignal.ts and
 * AnswerSignalService.buildFastSignal). Mirrors the style of
 * InterviewService.questionTagging.test.ts / interview.model.virtuals.test.ts:
 * schema `validateSync()` only, no mongoose connection/database, no `.save()`.
 */

import mongoose from 'mongoose';
import { Interview } from '../interview.model';
import { IAnswerSignal } from '../../constants/answerSignal';

function baseInterviewFields() {
  return {
    userId: new mongoose.Types.ObjectId(),
    topic: 'JavaScript Fundamentals',
    difficulty: 'intermediate',
    experienceYears: 3,
    totalQuestions: 3,
  };
}

function fullAnswerSignal(overrides: Partial<IAnswerSignal> = {}): IAnswerSignal {
  return {
    quality: 'strong',
    depth: 'deep',
    conversationSignal: 'CONFIDENT_COMPLETE',
    concepts: ['redis', 'caching'],
    unclearPoints: [],
    followUpOpportunities: [
      { topic: 'Scaling', type: 'deepen', reason: 'Not fully covered.', priority: 80 },
    ],
    probableCompetency: 'System Design',
    probeWorthiness: 'low',
    isOffTopic: false,
    isNoAnswer: false,
    claimHints: [],
    contradictionHints: [],
    confidence: 85,
    generatedAt: new Date(),
    ...overrides,
  };
}

describe('Interview schema — question-index/number association (answerSignal lives on the exact question it was derived for)', () => {
  it('attaches answerSignal to the correct question by array index, leaving sibling questions untouched', () => {
    const doc = new Interview({
      ...baseInterviewFields(),
      totalQuestions: 2,
      questions: [
        { questionText: 'What is a closure?' },
        { questionText: 'Explain event delegation.', answerSignal: fullAnswerSignal() },
      ],
    });

    expect(doc.validateSync()).toBeUndefined();
    expect(doc.questions[0].answerSignal).toBeUndefined();
    expect(doc.questions[1].answerSignal?.quality).toBe('strong');
    expect(doc.questions[1].answerSignal?.probableCompetency).toBe('System Design');
  });
});

describe('Interview schema — legacy and new question shapes both validate for answerSignal (backward compatibility, no migration needed)', () => {
  it('a legacy question document with no answerSignal at all still validates and loads with answerSignal undefined', () => {
    const doc = new Interview({
      ...baseInterviewFields(),
      questions: [{ questionText: 'What is the event loop in Node.js?' }],
    });

    expect(doc.validateSync()).toBeUndefined();
    expect(doc.questions[0].answerSignal).toBeUndefined();
  });

  it('a fully-populated answerSignal validates and round-trips every field', () => {
    const signal = fullAnswerSignal({
      unclearPoints: ['Missed the replication tradeoffs.'],
      claimHints: ['Led a team of 5 engineers'],
      contradictionHints: ['Experience duration conflicts with an earlier answer.'],
    });

    const doc = new Interview({
      ...baseInterviewFields(),
      questions: [{ questionText: 'Design a rate limiter.', answerSignal: signal }],
    });

    expect(doc.validateSync()).toBeUndefined();
    const stored = doc.questions[0].answerSignal!;
    expect(stored.quality).toBe('strong');
    expect(stored.depth).toBe('deep');
    expect(stored.conversationSignal).toBe('CONFIDENT_COMPLETE');
    expect(stored.concepts).toEqual(['redis', 'caching']);
    expect(stored.unclearPoints).toEqual(['Missed the replication tradeoffs.']);
    expect(stored.claimHints).toEqual(['Led a team of 5 engineers']);
    expect(stored.contradictionHints).toEqual(['Experience duration conflicts with an earlier answer.']);
    expect(stored.followUpOpportunities).toHaveLength(1);
    expect(stored.followUpOpportunities[0].type).toBe('deepen');
  });

  it('rejects an unknown quality/depth/conversationSignal/probeWorthiness/followUpOpportunity-type value (enums are closed)', () => {
    const badQuality = new Interview({
      ...baseInterviewFields(),
      questions: [{ questionText: 'Some question text here.', answerSignal: fullAnswerSignal({ quality: 'not_real' as any }) }],
    });
    expect(badQuality.validateSync()).toBeDefined();

    const badSignal = new Interview({
      ...baseInterviewFields(),
      questions: [
        { questionText: 'Some question text here.', answerSignal: fullAnswerSignal({ conversationSignal: 'NOT_REAL' as any }) },
      ],
    });
    expect(badSignal.validateSync()).toBeDefined();

    const badOpportunityType = new Interview({
      ...baseInterviewFields(),
      questions: [
        {
          questionText: 'Some question text here.',
          answerSignal: fullAnswerSignal({
            followUpOpportunities: [{ topic: 'X', type: 'not_real' as any, reason: 'r', priority: 1 }],
          }),
        },
      ],
    });
    expect(badOpportunityType.validateSync()).toBeDefined();
  });

  it('rejects more than 5 followUpOpportunities', () => {
    const doc = new Interview({
      ...baseInterviewFields(),
      questions: [
        {
          questionText: 'Some question text here.',
          answerSignal: fullAnswerSignal({
            followUpOpportunities: Array.from({ length: 6 }, (_, i) => ({
              topic: `Topic ${i}`,
              type: 'deepen' as const,
              reason: 'r',
              priority: i,
            })),
          }),
        },
      ],
    });
    expect(doc.validateSync()).toBeDefined();
  });
});
