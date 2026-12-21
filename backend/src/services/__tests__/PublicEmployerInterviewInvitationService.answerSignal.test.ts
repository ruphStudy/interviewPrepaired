/**
 * Employer/candidate-facing serialization safety test (Phase 2): confirms
 * the new `answerSignal` field (see constants/answerSignal.ts,
 * IQuestion.answerSignal in interview.model.ts) never appears in any
 * candidate-facing DTO built by PublicEmployerInterviewInvitationService.
 *
 * A prior phase's audit already established that every place this service
 * returns question/answer data to a candidate is an explicit allowlisted
 * field-by-field DTO, never a wholesale spread/toObject() of the raw
 * Interview document. This test re-verifies that guarantee still holds
 * after Phase 2 added answerSignal to IQuestion, by calling the private
 * DTO-building methods directly (they are pure transforms — no DB access —
 * so no mocking of the service's many model imports is needed) with a fake
 * interview whose questions carry a populated answerSignal, and asserting
 * it never leaks through.
 */

import { PublicEmployerInterviewInvitationService } from '../PublicEmployerInterviewInvitationService';
import { buildFallbackAnswerSignal } from '../AnswerSignalService';

const service = new PublicEmployerInterviewInvitationService();

function makeQuestion(overrides: Partial<any> = {}) {
  return {
    questionText: 'Design a rate limiter.',
    questionType: 'system-design',
    difficulty: 'hard',
    answerText: 'I would use a token bucket algorithm.',
    competencyNames: ['System Design'],
    skillNames: ['Redis'],
    evaluationIntent: 'Assess distributed-systems reasoning',
    evidenceExpected: ['Mentions token bucket'],
    followUpFocus: ['Ask about Redis coordination'],
    evaluation: { overallScore: 9, strengths: [], weaknesses: [], suggestions: [] },
    answerSignal: {
      ...buildFallbackAnswerSignal(),
      quality: 'strong',
      probableCompetency: 'System Design',
      claimHints: ['Led a team of 5 engineers'],
      contradictionHints: ['Experience duration conflicts'],
    },
    ...overrides,
  };
}

function makeInterview(overrides: Partial<any> = {}): any {
  return {
    _id: { toString: () => '507f1f77bcf86cd799439011' },
    status: 'in-progress',
    purpose: 'hiring_assessment',
    createdAt: new Date(),
    completedAt: undefined,
    questions: [makeQuestion()],
    ...overrides,
  };
}

/** Recursively asserts the key 'answerSignal' never appears anywhere in the value. */
function assertNoAnswerSignal(value: unknown, path = 'root') {
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertNoAnswerSignal(item, `${path}[${i}]`));
    return;
  }
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'answerSignal') {
      throw new Error(`answerSignal leaked into candidate-facing DTO at ${path}.${key}`);
    }
    assertNoAnswerSignal(val, `${path}.${key}`);
  }
}

describe('PublicEmployerInterviewInvitationService candidate-facing DTOs never include answerSignal', () => {
  it('toQuestionsDetail (21A candidate-safe question list) excludes answerSignal', () => {
    const interview = makeInterview();
    const dto = (service as any).toQuestionsDetail(interview);
    expect(() => assertNoAnswerSignal(dto)).not.toThrow();
    // Sanity: the DTO is non-trivial (proves this isn't a vacuous pass).
    expect(dto.questions[0].question).toBe('Design a rate limiter.');
  });

  it('toAssessmentDetail (21B candidate-safe progress/answer detail) excludes answerSignal', () => {
    const interview = makeInterview();
    const dto = (service as any).toAssessmentDetail(interview);
    expect(() => assertNoAnswerSignal(dto)).not.toThrow();
    expect(dto.questions[0].answerText).toBe('I would use a token bucket algorithm.');
  });

  it('toCompletionDetail (21C candidate-safe completion result) excludes answerSignal', () => {
    const interview = makeInterview();
    const dto = (service as any).toCompletionDetail(interview);
    expect(() => assertNoAnswerSignal(dto)).not.toThrow();
  });
});
