/**
 * Phase 8 (8D) — unit tests for weighted phrase selection, silence, and
 * repetition prevention. Pure function tests (no mongoose/AI), matching
 * this repo's established convention.
 */

import { selectPhrase } from '../phraseSelector';
import { PHRASE_LIBRARY, getPhrasesForCategory } from '../../constants/phraseLibrary';

/** A deterministic sequence-returning rng, so tests can assert exact-repeatable outcomes without hard-coding Math.random. */
function fixedRng(value: number): () => number {
  return () => value;
}

describe('selectPhrase', () => {
  it('is deterministic: the same category/mode/history/rng always returns the same outcome', () => {
    const first = selectPhrase('NEUTRAL_ACK', 'practice', [], fixedRng(0.5));
    const second = selectPhrase('NEUTRAL_ACK', 'practice', [], fixedRng(0.5));
    expect(second).toEqual(first);
  });

  it('a different injected rng sequence can produce a different outcome (proves the selection genuinely depends on rng, not a hidden fallback)', () => {
    const low = selectPhrase('NEUTRAL_ACK', 'practice', [], fixedRng(0));
    const high = selectPhrase('NEUTRAL_ACK', 'practice', [], fixedRng(0.999));
    expect(low).not.toEqual(high);
  });

  it('silence (null) is a genuinely reachable outcome, not dead code — rolling to the very start of the weighted pool always lands in the silence bucket for a category with a positive silence weight', () => {
    const result = selectPhrase('NEUTRAL_ACK', 'practice', [], fixedRng(0));
    expect(result).toBeNull();
  });

  it('a roll near the top of the pool returns a real phrase belonging to the requested category, not silence', () => {
    const result = selectPhrase('NEUTRAL_ACK', 'practice', [], fixedRng(0.999));
    expect(result).not.toBeNull();
    const match = PHRASE_LIBRARY.find((p) => p.id === result!.phraseId);
    expect(match?.category).toBe('NEUTRAL_ACK');
  });

  it('never selects a phrase outside the requested category', () => {
    for (const rngValue of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      const result = selectPhrase('TRANSITION', 'practice', [], fixedRng(rngValue));
      if (result) {
        const match = PHRASE_LIBRARY.find((p) => p.id === result.phraseId);
        expect(match?.category).toBe('TRANSITION');
      }
    }
  });

  it('excludes phrases not allowed in the given mode — PROBE is excluded from employer mode entirely', () => {
    for (const rngValue of [0, 0.1, 0.25, 0.5, 0.75, 0.99]) {
      const result = selectPhrase('PROBE', 'employer', [], fixedRng(rngValue));
      expect(result).toBeNull();
    }
  });

  it('excludes CHALLENGE phrases from employer mode entirely (borderline-evaluative content must never reach a hiring candidate)', () => {
    for (const rngValue of [0, 0.2, 0.4, 0.6, 0.8, 0.99]) {
      const result = selectPhrase('CHALLENGE', 'employer', [], fixedRng(rngValue));
      expect(result).toBeNull();
    }
  });

  it('allows NEUTRAL_ACK/THINKING/TRANSITION/CLARIFY/CALLBACK/CONTRADICTION_NEUTRAL/NO_ANSWER/LONG_ANSWER for employer mode (unambiguously neutral categories)', () => {
    const neutralCategories = [
      'NEUTRAL_ACK',
      'THINKING',
      'TRANSITION',
      'CLARIFY',
      'CALLBACK',
      'CONTRADICTION_NEUTRAL',
      'NO_ANSWER',
      'LONG_ANSWER',
    ] as const;
    for (const category of neutralCategories) {
      // Every phrase in these categories declares 'employer' in allowedModes.
      const phrases = getPhrasesForCategory(category);
      expect(phrases.every((p) => p.allowedModes.includes('employer'))).toBe(true);
    }
  });

  it('prevents immediate repetition: a phrase within its own minimumGap window of recentPhraseHistory is never selected', () => {
    // neutral_ack_okay has minimumGap: 2 and the highest weight in its pool,
    // so with recent history [..., 'neutral_ack_okay'] (gap 1, inside the
    // cooldown window) a roll that would otherwise land on it must never
    // return it.
    const recentPhraseHistory = ['neutral_ack_right', 'neutral_ack_okay'];
    for (const rngValue of [0.1, 0.2, 0.3, 0.4, 0.45]) {
      const result = selectPhrase('NEUTRAL_ACK', 'practice', recentPhraseHistory, fixedRng(rngValue));
      expect(result?.phraseId).not.toBe('neutral_ack_okay');
    }
  });

  it('allows repetition again once the minimumGap window has passed', () => {
    // Same phrase used far enough back (beyond its minimumGap of 2) is
    // eligible again — history length minus its position exceeds the gap.
    const recentPhraseHistory = ['neutral_ack_okay', 'neutral_ack_right', 'neutral_ack_got_it', 'neutral_ack_i_see'];
    // neutral_ack_okay is 4 turns back with a minimumGap of 2 — outside the
    // cooldown window (only the last 2 entries are checked), so it must be
    // selectable again given a roll that lands on it.
    let sawItSelected = false;
    for (let i = 0; i < 100; i += 1) {
      const rngValue = i / 100;
      const result = selectPhrase('NEUTRAL_ACK', 'practice', recentPhraseHistory, fixedRng(rngValue));
      if (result?.phraseId === 'neutral_ack_okay') {
        sawItSelected = true;
        break;
      }
    }
    expect(sawItSelected).toBe(true);
  });

  it('returns null (silence) rather than forcing a repeat when every phrase in the category is on cooldown', () => {
    const allProbeIds = getPhrasesForCategory('PROBE').map((p) => p.id);
    // Every PROBE phrase used in the immediately preceding turns, each
    // within its own minimumGap window.
    const recentPhraseHistory = [...allProbeIds, ...allProbeIds];
    for (const rngValue of [0, 0.2, 0.4, 0.6, 0.8, 0.99]) {
      const result = selectPhrase('PROBE', 'practice', recentPhraseHistory, fixedRng(rngValue));
      expect(result).toBeNull();
    }
  });

  it('defaults to Math.random when no rng is injected (does not throw)', () => {
    expect(() => selectPhrase('NEUTRAL_ACK', 'practice', [])).not.toThrow();
  });
});

// ============================================================================
// Phase 12B — personality weight-adjustment. Every test below proves the
// hard constraint: personality can shift the DISTRIBUTION of outcomes across
// many seeded rng draws, but never changes WHICH phrase ids are reachable
// for a given category+mode (eligibility stays governed entirely by
// allowedModes/cooldown, exactly as before Phase 12).
// ============================================================================
describe('selectPhrase — personality weight adjustment (Phase 12B)', () => {
  const rollValues = Array.from({ length: 200 }, (_, i) => i / 200);

  function eligiblePhraseIds(category: Parameters<typeof selectPhrase>[0], mode: Parameters<typeof selectPhrase>[1]): Set<string> {
    return new Set(getPhrasesForCategory(category).filter((p) => p.allowedModes.includes(mode)).map((p) => p.id));
  }

  it('PROFESSIONAL personality is byte-identical to the pre-Phase-12 (no-personality-arg) call — same phraseId for every rng value', () => {
    for (const rollValue of rollValues) {
      const withoutPersonality = selectPhrase('NEUTRAL_ACK', 'practice', [], fixedRng(rollValue));
      const withProfessional = selectPhrase('NEUTRAL_ACK', 'practice', [], fixedRng(rollValue), 'PROFESSIONAL', 'relaxed');
      expect(withProfessional).toEqual(withoutPersonality);
    }
  });

  it('never widens eligibility: every outcome across many seeded draws for FRIENDLY/CHALLENGING is either null or a phraseId that was already eligible for PROFESSIONAL in the same category/mode', () => {
    const allowed = eligiblePhraseIds('NEUTRAL_ACK', 'practice');
    for (const personality of ['FRIENDLY', 'CHALLENGING'] as const) {
      for (const rollValue of rollValues) {
        const result = selectPhrase('NEUTRAL_ACK', 'practice', [], fixedRng(rollValue), personality);
        if (result) expect(allowed.has(result.phraseId)).toBe(true);
      }
    }
  });

  it('FRIENDLY measurably shifts the NEUTRAL_ACK distribution toward real phrases (fewer silences) compared to PROFESSIONAL, across the same rng sequence', () => {
    const professionalSilences = rollValues.filter((v) => selectPhrase('NEUTRAL_ACK', 'practice', [], fixedRng(v), 'PROFESSIONAL') === null).length;
    const friendlySilences = rollValues.filter((v) => selectPhrase('NEUTRAL_ACK', 'practice', [], fixedRng(v), 'FRIENDLY') === null).length;
    expect(friendlySilences).toBeLessThan(professionalSilences);
  });

  it('CHALLENGING measurably shifts the PROBE distribution toward real phrases (fewer silences) compared to PROFESSIONAL, across the same rng sequence', () => {
    const professionalSilences = rollValues.filter((v) => selectPhrase('PROBE', 'practice', [], fixedRng(v), 'PROFESSIONAL') === null).length;
    const challengingSilences = rollValues.filter((v) => selectPhrase('PROBE', 'practice', [], fixedRng(v), 'CHALLENGING') === null).length;
    expect(challengingSilences).toBeLessThan(professionalSilences);
  });

  it('employer + FRIENDLY still draws PROBE only from the empty/null outcome — the employer-safe pool never gains a phrase from a personality boost', () => {
    for (const rollValue of rollValues) {
      const result = selectPhrase('PROBE', 'employer', [], fixedRng(rollValue), 'FRIENDLY');
      expect(result).toBeNull();
    }
  });

  it('employer + CHALLENGING still draws PROBE/CHALLENGE only from the empty/null outcome, even though CHALLENGING boosts those categories\' weight everywhere else — mode-based filtering (allowedModes) always runs BEFORE personality weighting, so there is nothing to boost', () => {
    for (const rollValue of rollValues) {
      expect(selectPhrase('PROBE', 'employer', [], fixedRng(rollValue), 'CHALLENGING')).toBeNull();
      expect(selectPhrase('CHALLENGE', 'employer', [], fixedRng(rollValue), 'CHALLENGING')).toBeNull();
    }
  });

  it("strict neutrality (employer) caps CHALLENGING's boost on CONTRADICTION_NEUTRAL — the one neutrality-sensitive category actually reachable in employer mode — back to the PROFESSIONAL/relaxed baseline distribution", () => {
    const strictChallenging = rollValues.map((v) => selectPhrase('CONTRADICTION_NEUTRAL', 'employer', [], fixedRng(v), 'CHALLENGING', 'strict')?.phraseId ?? null);
    const relaxedProfessional = rollValues.map((v) => selectPhrase('CONTRADICTION_NEUTRAL', 'employer', [], fixedRng(v), 'PROFESSIONAL', 'relaxed')?.phraseId ?? null);
    expect(strictChallenging).toEqual(relaxedProfessional);

    // Sanity check that the multiplier genuinely WOULD have differed under
    // relaxed neutrality (proving the 'strict' cap is doing real work, not
    // just coincidentally matching because the multiplier was a no-op).
    const relaxedChallenging = rollValues.map((v) => selectPhrase('CONTRADICTION_NEUTRAL', 'employer', [], fixedRng(v), 'CHALLENGING', 'relaxed')?.phraseId ?? null);
    expect(relaxedChallenging).not.toEqual(relaxedProfessional);
  });

  it('practice/institute (relaxed) let CHALLENGING\'s CONTRADICTION_NEUTRAL boost through unmodified', () => {
    for (const mode of ['practice', 'institute'] as const) {
      const relaxedChallenging = rollValues.map((v) => selectPhrase('CONTRADICTION_NEUTRAL', mode, [], fixedRng(v), 'CHALLENGING', 'relaxed')?.phraseId ?? null);
      const professional = rollValues.map((v) => selectPhrase('CONTRADICTION_NEUTRAL', mode, [], fixedRng(v), 'PROFESSIONAL', 'relaxed')?.phraseId ?? null);
      expect(relaxedChallenging).not.toEqual(professional);
    }
  });
});
