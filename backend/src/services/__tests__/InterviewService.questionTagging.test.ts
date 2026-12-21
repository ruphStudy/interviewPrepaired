/**
 * Unit tests for the Phase 1 "answer-aware interviewer" question-path
 * metadata: `buildQuestionTagging` (InterviewService.ts) decides which
 * blueprint competency a generated question targets, its source taxonomy,
 * a short machine-readable reason, and the difficulty snapshot at
 * generation time — used by startInterview's first question,
 * submitAnswer's next question, and
 * InterviewAnswerOrchestratorService's retry-recovery question (see that
 * file's own tests for the recovery-path wiring).
 *
 * No mongoose connection/database used (matches this repo's existing
 * "pure business logic, no real database" convention — see
 * models/__tests__/interview.model.virtuals.test.ts): the Interview model
 * is used only for schema-level `validateSync()`/method reflection, never
 * `.save()`.
 */

import mongoose from 'mongoose';
import { Interview } from '../../models/interview.model';
import { InterviewService, buildQuestionTagging } from '../InterviewService';

function makeInterview(overrides: Partial<any> = {}): any {
  return {
    difficulty: 'intermediate',
    competencyCoverage: undefined,
    difficultyTracking: undefined,
    ...overrides,
  };
}

describe('buildQuestionTagging', () => {
  it('tags a question from freshly-initialized (all-zero) coverage as sequential_blueprint_coverage, targeting the first competency', () => {
    const interview = makeInterview({
      competencyCoverage: {
        items: [
          { competencyName: 'System Design', coveragePercentage: 0, questionCount: 0, evidenceCount: 0 },
          { competencyName: 'Communication', coveragePercentage: 0, questionCount: 0, evidenceCount: 0 },
        ],
        overallCoverage: 0,
        leastCoveredCompetency: 'System Design',
        lastUpdated: new Date(),
      },
      difficultyTracking: { currentLevel: 3, startingLevel: 3, adjustmentHistory: [], rollingAverageScore: 0, confidenceLevel: 50 },
    });

    const tagging = buildQuestionTagging(interview);

    expect(tagging).toEqual({
      competencyName: 'System Design',
      questionSource: 'blueprint',
      sourceReasonCode: 'sequential_blueprint_coverage',
      difficultyAtGeneration: 'intermediate',
    });
  });

  it('tags a question from partially-assessed coverage as least_covered_competency, targeting the lowest-coverage item', () => {
    const interview = makeInterview({
      competencyCoverage: {
        items: [
          { competencyName: 'System Design', coveragePercentage: 0, questionCount: 0, evidenceCount: 0 },
          { competencyName: 'Communication', coveragePercentage: 50, questionCount: 2, evidenceCount: 1 },
        ],
        overallCoverage: 25,
        leastCoveredCompetency: 'System Design',
        lastUpdated: new Date(),
      },
      difficultyTracking: { currentLevel: 4, startingLevel: 3, adjustmentHistory: [], rollingAverageScore: 7, confidenceLevel: 60 },
    });

    const tagging = buildQuestionTagging(interview);

    expect(tagging).toEqual({
      competencyName: 'System Design',
      questionSource: 'blueprint',
      sourceReasonCode: 'least_covered_competency',
      difficultyAtGeneration: 'advanced',
    });
  });

  it('falls back to questionSource "ai" with no competencyName when the interview has no competencyCoverage (e.g. no blueprint)', () => {
    const interview = makeInterview({ competencyCoverage: undefined, difficulty: 'beginner' });

    const tagging = buildQuestionTagging(interview);

    expect(tagging).toEqual({ questionSource: 'ai', difficultyAtGeneration: 'beginner' });
    expect(tagging.competencyName).toBeUndefined();
    expect(tagging.sourceReasonCode).toBeUndefined();
  });

  it('snapshots difficultyAtGeneration from difficultyTracking.currentLevel when present, not the interview\'s static starting difficulty', () => {
    const interview = makeInterview({
      difficulty: 'beginner', // starting difficulty
      competencyCoverage: {
        items: [{ competencyName: 'Coding', coveragePercentage: 10, questionCount: 1, evidenceCount: 1 }],
        overallCoverage: 10,
        lastUpdated: new Date(),
      },
      difficultyTracking: { currentLevel: 5, startingLevel: 1, adjustmentHistory: [], rollingAverageScore: 9, confidenceLevel: 80 },
    });

    const tagging = buildQuestionTagging(interview);

    expect(tagging.difficultyAtGeneration).toBe('expert');
  });
});

describe('InterviewService.buildUploadedQuestions — uploaded mode never gets blueprint-sourced tagging', () => {
  it('produces questions with questionSource "uploaded" and no competencyName/sourceReasonCode/difficultyAtGeneration', () => {
    const service = new InterviewService();
    const pool = [
      { questionText: 'What is a REST API?', referenceAnswer: 'An architectural style...' },
      { questionText: 'Explain normalization.' },
    ];

    const questions = (service as any).buildUploadedQuestions(pool);

    expect(questions).toHaveLength(2);
    for (const q of questions) {
      expect(q.questionSource).toBe('uploaded');
      expect(q.competencyName).toBeUndefined();
      expect(q.sourceReasonCode).toBeUndefined();
      expect(q.difficultyAtGeneration).toBeUndefined();
    }
  });
});

describe('Interview.addQuestion — backward compatibility with the new optional tagging metadata', () => {
  function callAddQuestion(fakeDoc: any, questionText: string, expectedPoints?: string[], questionType?: string, tagging?: any) {
    const addQuestion = (Interview.schema.methods as any).addQuestion as (this: any, ...args: any[]) => Promise<any>;
    return addQuestion.call(fakeDoc, questionText, expectedPoints, questionType, tagging);
  }

  it('a legacy 3-arg call (no tagging) appends a question with none of the new fields set', async () => {
    const fakeDoc: any = { questions: [], totalQuestions: 5, save: jest.fn().mockResolvedValue(undefined) };

    await callAddQuestion(fakeDoc, 'What is a closure?', ['scope', 'lexical'], 'fundamentals');

    expect(fakeDoc.questions).toHaveLength(1);
    const pushed = fakeDoc.questions[0];
    expect(pushed.questionText).toBe('What is a closure?');
    expect(pushed.competencyName).toBeUndefined();
    expect(pushed.questionSource).toBeUndefined();
    expect(pushed.sourceReasonCode).toBeUndefined();
    expect(pushed.difficultyAtGeneration).toBeUndefined();
    expect(fakeDoc.save).toHaveBeenCalledTimes(1);
  });

  it('a 4-arg call with tagging appends a question carrying competencyName/questionSource/sourceReasonCode/difficultyAtGeneration', async () => {
    const fakeDoc: any = { questions: [], totalQuestions: 5, save: jest.fn().mockResolvedValue(undefined) };
    const tagging = {
      competencyName: 'System Design',
      questionSource: 'blueprint' as const,
      sourceReasonCode: 'least_covered_competency',
      difficultyAtGeneration: 'advanced',
    };

    await callAddQuestion(fakeDoc, 'Design a rate limiter.', [], 'system-design', tagging);

    expect(fakeDoc.questions[0]).toMatchObject(tagging);
  });
});

describe('Interview schema — legacy and new question shapes both validate (backward compatibility, no migration needed)', () => {
  function baseInterviewFields() {
    return {
      userId: new mongoose.Types.ObjectId(),
      topic: 'JavaScript Fundamentals',
      difficulty: 'intermediate',
      experienceYears: 3,
      totalQuestions: 3,
    };
  }

  it('a legacy question document (no competencyName/sourceReasonCode/difficultyAtGeneration, questionSource absent) validates and defaults questionSource to "ai"', () => {
    const doc = new Interview({
      ...baseInterviewFields(),
      questions: [{ questionText: 'What is the event loop in Node.js?' }],
    });

    expect(doc.validateSync()).toBeUndefined();
    expect(doc.questions[0].questionSource).toBe('ai');
    expect(doc.questions[0].competencyName).toBeUndefined();
    expect(doc.questions[0].sourceReasonCode).toBeUndefined();
    expect(doc.questions[0].difficultyAtGeneration).toBeUndefined();
  });

  it('a fully-tagged blueprint question validates and round-trips every new field', () => {
    const doc = new Interview({
      ...baseInterviewFields(),
      questions: [
        {
          questionText: 'Design a URL shortener.',
          questionSource: 'blueprint',
          competencyName: 'System Design',
          sourceReasonCode: 'least_covered_competency',
          difficultyAtGeneration: 'advanced',
        },
      ],
    });

    expect(doc.validateSync()).toBeUndefined();
    expect(doc.questions[0].competencyName).toBe('System Design');
    expect(doc.questions[0].sourceReasonCode).toBe('least_covered_competency');
    expect(doc.questions[0].difficultyAtGeneration).toBe('advanced');
  });

  it('accepts every reserved-for-later-phases questionSource value (schema enum extended additively)', () => {
    const reserved = ['answer_followup', 'claim_probe', 'contradiction_probe', 'coverage_gap', 'scenario', 'memory_callback'];
    for (const questionSource of reserved) {
      const doc = new Interview({
        ...baseInterviewFields(),
        questions: [{ questionText: 'Some question text here.', questionSource }],
      });
      expect(doc.validateSync()).toBeUndefined();
    }
  });

  it('still rejects an unknown questionSource value (enum is closed, not free-form)', () => {
    const doc = new Interview({
      ...baseInterviewFields(),
      questions: [{ questionText: 'Some question text here.', questionSource: 'not_a_real_source' }],
    });
    expect(doc.validateSync()).toBeDefined();
  });
});
