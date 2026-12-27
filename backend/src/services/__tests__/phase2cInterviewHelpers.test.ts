/**
 * QA Phase 2C, workstream B — unit tests for the pure helpers behind QA-BL-074, QA-BL-087 / QA-BL-108 and QA-BL-107.
 * No database, no AI.
 */
import { buildPersistableFinalReport, UPLOADED_INTERVIEW_DEFAULTS } from '../InterviewService';
import { buildQuestionSetUpdate, normalizeAndValidateQuestions } from '../QuestionSetService';
import { inferInterviewStyle } from '../OpenAIAdapter';
import { InterviewStyle } from '../OpenAIService';

describe('buildPersistableFinalReport (QA-BL-074)', () => {
  const base = { overallScore: 6.5, evaluatedQuestionCount: 2, topic: 'Node.js' };

  it('[TC-EVAL-033] extends a missing or short summary to the 50-character schema minimum with a deterministic score sentence', () => {
    const missing = buildPersistableFinalReport({ ...base, summary: undefined, recommendations: ['Do X'] });
    expect(missing.summary.length).toBeGreaterThanOrEqual(50);
    expect(missing.summary).toContain('6.5 out of 10');
    const short = buildPersistableFinalReport({ ...base, summary: 'Interview performance summary unavailable.', recommendations: ['Do X'] });
    expect(short.summary.length).toBeGreaterThanOrEqual(50);
    expect(short.summary).toContain('Interview performance summary unavailable.');
  });

  it('[TC-EVAL-034] keeps a valid summary unchanged, truncates an over-long one to 2000 and bounds recommendations to 1..10', () => {
    const valid = 'A clear and complete summary of the interview that is comfortably above fifty characters.';
    expect(buildPersistableFinalReport({ ...base, summary: valid, recommendations: ['A'] }).summary).toBe(valid);
    const long = buildPersistableFinalReport({ ...base, summary: 'x'.repeat(2500), recommendations: Array.from({ length: 15 }, (_, i) => `R${i}`) });
    expect(long.summary).toHaveLength(2000);
    expect(long.recommendations).toHaveLength(10);
    const none = buildPersistableFinalReport({ ...base, summary: valid, recommendations: [] });
    expect(none.recommendations).toHaveLength(1);
    // Absent overview lists stay undefined so the model's own fallbacks apply.
    expect(none.strengthsOverview).toBeUndefined();
  });
});

describe('question-set update helpers (QA-BL-087 / QA-BL-108)', () => {
  it('[TC-QSET-080] builds a single atomic $set/$unset update with a version bump, and null when nothing changes', () => {
    expect(buildQuestionSetUpdate({})).toBeNull();
    const update = buildQuestionSetUpdate({ name: '  Name ', description: '  ', questions: [{ questionText: ' What   is X? ' }] });
    expect(update).toEqual({
      $set: { name: 'Name', questions: [{ questionText: 'What is X?', referenceAnswer: undefined }] },
      $unset: { description: '' },
      $inc: { __v: 1 },
    });
  });

  it('[TC-QSET-081] rejects (400) an over-long normalized question or reference answer before any write', () => {
    expect(() => normalizeAndValidateQuestions([{ questionText: 'q'.repeat(1001) }])).toThrow(expect.objectContaining({ statusCode: 400 }));
    expect(() => normalizeAndValidateQuestions([{ questionText: 'Valid?', referenceAnswer: 'a'.repeat(5001) }])).toThrow(
      expect.objectContaining({ statusCode: 400 })
    );
    // Whitespace collapsing happens first: padding never pushes a valid question over the limit.
    expect(normalizeAndValidateQuestions([{ questionText: `${'q'.repeat(999)}?${' '.repeat(50)}` }])).toHaveLength(1);
  });
});

describe('uploaded-mode topic handling (QA-BL-107)', () => {
  it('[TC-QSET-082] inferInterviewStyle tolerates an absent topic and the uploaded defaults match the web client', () => {
    expect(inferInterviewStyle(undefined)).toBe(InterviewStyle.GENERAL);
    expect(inferInterviewStyle('Engineering Manager')).toBe(InterviewStyle.LEADERSHIP);
    expect(UPLOADED_INTERVIEW_DEFAULTS).toEqual({ topic: 'Uploaded Question Set', difficulty: 'intermediate', experienceYears: 0 });
  });
});
