/**
 * Unit tests for `DifficultyManagerService.adjustDifficulty` — pure business
 * logic, no mongoose connection/database (matches this repo's existing
 * "pure business logic" test convention — see NextQuestionDecisionEngine.test.ts
 * / AnswerSignalService.test.ts). This file did not exist before Phase 4;
 * Phase 4 (4C) added two real guardrails here that had no prior coverage:
 *  1. an 'up' adjustment is capped relative to `startingLevel` (an interview
 *     configured at a low starting tier must not escalate all the way to
 *     expert purely from sustained high scores), and
 *  2. a single adjustment call always moves by exactly one level (no more
 *     2-level "exceptional performance" jumps), plus a light
 *     anti-oscillation guard against flipping direction immediately after a
 *     reversal.
 */

import { difficultyManagerService } from '../DifficultyManagerService';
import { IDifficultyTracking, initializeDifficultyTracking } from '../../models/DifficultyTracking.model';

function tracking(overrides: Partial<IDifficultyTracking> = {}): IDifficultyTracking {
  return {
    ...initializeDifficultyTracking('intermediate'), // currentLevel 3, startingLevel 3
    ...overrides,
  };
}

describe('DifficultyManagerService.adjustDifficulty — single-step cap (4C)', () => {
  it('a single adjustment call moves the level by exactly one, never two, even for an exceptional rolling average', () => {
    const result = difficultyManagerService.adjustDifficulty({
      currentTracking: tracking({ currentLevel: 3, startingLevel: 3, lastAdjustedAt: undefined, adjustmentHistory: [] }),
      latestScore: 10,
      questionNumber: 4,
      recentScores: [9.5, 9.8, 10],
    });

    expect(result.updated).toBe(true);
    expect(result.newLevel - result.previousLevel).toBe(1);
  });

  it('a single adjustment call moves DOWN by exactly one, never two, even for a very poor rolling average', () => {
    const result = difficultyManagerService.adjustDifficulty({
      currentTracking: tracking({ currentLevel: 4, startingLevel: 3, lastAdjustedAt: undefined, adjustmentHistory: [] }),
      latestScore: 0,
      questionNumber: 4,
      recentScores: [1, 0.5, 0],
    });

    expect(result.updated).toBe(true);
    expect(result.previousLevel - result.newLevel).toBe(1);
  });
});

describe('DifficultyManagerService.adjustDifficulty — ceiling relative to the configured starting tier (4C)', () => {
  it('never escalates past startingLevel + 2, even across many consecutive high-performance adjustment calls', () => {
    let currentTracking = tracking({ currentLevel: 1, startingLevel: 1, lastAdjustedAt: undefined, adjustmentHistory: [] });
    let questionNumber = 2;

    // Repeatedly call adjustDifficulty as if the candidate kept scoring
    // perfectly, question after question, skipping the "recently adjusted"
    // cooldown by advancing questionNumber generously each time.
    for (let i = 0; i < 10; i++) {
      const result = difficultyManagerService.adjustDifficulty({
        currentTracking,
        latestScore: 10,
        questionNumber,
        recentScores: [10, 10, 10],
      });
      currentTracking = result.updatedTracking;
      questionNumber += 3;
    }

    // startingLevel 1 + MAX_LEVELS_ABOVE_START (2) = 3 — must never reach 4 or 5
    // (an interview configured as "beginner" must not escalate to "advanced"/"expert").
    expect(currentTracking.currentLevel).toBeLessThanOrEqual(3);
  });

  it('a HIGHER starting tier gets a correspondingly higher (but still capped) ceiling', () => {
    let currentTracking = tracking({ currentLevel: 4, startingLevel: 4, lastAdjustedAt: undefined, adjustmentHistory: [] });
    let questionNumber = 2;

    for (let i = 0; i < 6; i++) {
      const result = difficultyManagerService.adjustDifficulty({
        currentTracking,
        latestScore: 10,
        questionNumber,
        recentScores: [10, 10, 10],
      });
      currentTracking = result.updatedTracking;
      questionNumber += 3;
    }

    // startingLevel 4 + 2 = 6, clamped to the model's hard max of 5.
    expect(currentTracking.currentLevel).toBe(5);
  });

  it('a "down" adjustment is never blocked by the up-ceiling — the candidate can still drop well below startingLevel when struggling', () => {
    const result = difficultyManagerService.adjustDifficulty({
      currentTracking: tracking({ currentLevel: 2, startingLevel: 4, lastAdjustedAt: undefined, adjustmentHistory: [] }),
      latestScore: 0,
      questionNumber: 4,
      recentScores: [1, 0, 0],
    });

    expect(result.updated).toBe(true);
    expect(result.newLevel).toBe(1);
  });
});

describe('DifficultyManagerService.adjustDifficulty — anti-oscillation (4C)', () => {
  it('does not immediately flip back up right after a very recent down-adjustment unless ALL recent scores now support it', () => {
    const trackingWithRecentDrop = tracking({
      currentLevel: 2,
      startingLevel: 3,
      lastAdjustedAt: 3,
      adjustmentHistory: [
        { questionNumber: 3, previousLevel: 3, newLevel: 2, reason: 'Struggling with current level', trigger: 'low_score', averageScoreAtTime: 3, timestamp: new Date() },
      ],
    });

    // Only 2 of the 3 recent scores are "high" — normally enough
    // (CONSISTENCY_THRESHOLD=2), but right after a reversal the guard
    // requires ALL of them.
    const dampened = difficultyManagerService.adjustDifficulty({
      currentTracking: trackingWithRecentDrop,
      latestScore: 8,
      questionNumber: 5,
      recentScores: [6, 8.5, 9],
    });
    expect(dampened.updated).toBe(false);

    // All 3 recent scores are high — strong enough evidence to override the guard.
    const confirmed = difficultyManagerService.adjustDifficulty({
      currentTracking: tracking({
        currentLevel: 2,
        startingLevel: 3,
        lastAdjustedAt: 3,
        adjustmentHistory: [
          { questionNumber: 3, previousLevel: 3, newLevel: 2, reason: 'Struggling with current level', trigger: 'low_score', averageScoreAtTime: 3, timestamp: new Date() },
        ],
      }),
      latestScore: 9,
      questionNumber: 5,
      recentScores: [8.5, 9, 9.2],
    });
    expect(confirmed.updated).toBe(true);
    expect(confirmed.newLevel).toBe(3);
  });

  it('a SAME-direction adjustment right after the previous one is unaffected by the reversal guard (only an opposite-direction flip is dampened)', () => {
    const trackingWithRecentRise = tracking({
      currentLevel: 4,
      startingLevel: 3,
      lastAdjustedAt: 3,
      adjustmentHistory: [
        { questionNumber: 3, previousLevel: 3, newLevel: 4, reason: 'Consistent high performance', trigger: 'high_score', averageScoreAtTime: 9, timestamp: new Date() },
      ],
    });

    const result = difficultyManagerService.adjustDifficulty({
      currentTracking: trackingWithRecentRise,
      latestScore: 9,
      questionNumber: 5,
      recentScores: [8.5, 9, 9.5], // only 2 of 3 needed for a same-direction continuation
    });

    expect(result.updated).toBe(true);
    expect(result.newLevel).toBe(5);
  });
});

describe('DifficultyManagerService.getDifficultyContextForAI', () => {
  it('still reflects the current level/description/rolling average unaffected by the Phase 4 guardrails above', () => {
    const context = difficultyManagerService.getDifficultyContextForAI(tracking({ currentLevel: 3, rollingAverageScore: 7.2 }));
    expect(context).toContain('Level 3/5');
    expect(context).toContain('7.2');
  });
});
