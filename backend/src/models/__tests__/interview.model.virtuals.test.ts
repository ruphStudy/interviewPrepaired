/**
 * Regression test for a bug found during the institute/employer journey
 * audit: `interviewSchema.post('init', ...)` calls `doc.toObject()` on
 * EVERY Interview document load, unconditionally — including loads that
 * used `.select(...)` to exclude `questions` (e.g.
 * PublicEmployerInterviewInvitationService.getReadyScenarios does
 * `Interview.findById(id).select('_id purpose')`). Before the fix,
 * `this.questions` was then `undefined` rather than `[]`, and the
 * `completedQuestions`/`averageScore`/`progressPercentage` virtuals threw
 * `TypeError: Cannot read properties of undefined (reading 'filter')` —
 * live-reproduced as a 500 on the public, unauthenticated candidate
 * assessment's scenario-check endpoint (reachable for any job without a
 * scenario configured).
 *
 * No mongoose connection or database needed — schema virtual getters are
 * plain functions invoked directly with a fake `this`, matching this
 * codebase's existing "pure business logic, no real database" test
 * convention (see services/__tests__).
 */

import { Interview } from '../interview.model';

function getVirtualGetter(name: string): (this: unknown) => unknown {
  const virtual = Interview.schema.virtualpath(name) as unknown as { getters: Array<(this: unknown) => unknown> };
  const getter = virtual?.getters?.[0];
  if (!getter) {
    throw new Error(`Virtual "${name}" has no getter`);
  }
  return getter;
}

describe('Interview schema virtuals — resilience to a `.select()`-projected document', () => {
  it('completedQuestions returns 0 (not a throw) when questions was never selected', () => {
    const getter = getVirtualGetter('completedQuestions');
    expect(getter.call({ questions: undefined })).toBe(0);
  });

  it('averageScore returns 0 (not a throw) when questions was never selected', () => {
    const getter = getVirtualGetter('averageScore');
    expect(getter.call({ questions: undefined })).toBe(0);
  });

  it('progressPercentage returns 0 (not a throw) when questions was never selected', () => {
    const getter = getVirtualGetter('progressPercentage');
    expect(getter.call({ questions: undefined, totalQuestions: 5 })).toBe(0);
  });

  it('still computes correctly for a normally-loaded document (fully backward compatible)', () => {
    const questions = [
      { answerText: 'a1', evaluation: { overallScore: 8 } },
      { answerText: 'a2', evaluation: { overallScore: 6 } },
      { answerText: undefined, evaluation: undefined },
    ];
    expect(getVirtualGetter('completedQuestions').call({ questions })).toBe(2);
    expect(getVirtualGetter('averageScore').call({ questions })).toBe(7);
    expect(getVirtualGetter('progressPercentage').call({ questions, totalQuestions: 4 })).toBe(50);
  });
});
