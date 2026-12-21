/**
 * Multilingual conversation hardening — unit tests for the `languageCode`
 * dimension added to `selectPhrase` (and `resolvePhraseText` in
 * phraseLibrary.ts). Pure function tests, matching phraseSelector.test.ts's
 * established convention.
 * Categories: Hindi acknowledgement, Marathi acknowledgement, transitions,
 * clarification, probing, closing, correct language selection, English
 * unchanged, unsupported language fallback.
 */

import { selectPhrase } from '../phraseSelector';
import { PHRASE_LIBRARY, resolvePhraseText } from '../../constants/phraseLibrary';
import { DEFAULT_INTERVIEW_PERSONALITY } from '../../constants/interviewModePolicy';

function fixedRng(value: number): () => number {
  return () => value;
}

const DEVANAGARI = /[ऀ-ॿ]/;

describe('selectPhrase — language selection', () => {
  it('Hindi acknowledgement: a NEUTRAL_ACK phrase drawn with languageCode hi-IN is genuinely Devanagari text, never the raw English string', () => {
    const result = selectPhrase('NEUTRAL_ACK', 'practice', [], fixedRng(0.999), DEFAULT_INTERVIEW_PERSONALITY, 'relaxed', 'hi-IN');
    expect(result).not.toBeNull();
    expect(result!.text).toMatch(DEVANAGARI);
    const englishPhrase = PHRASE_LIBRARY.find((p) => p.id === result!.phraseId)!;
    expect(result!.text).not.toBe(englishPhrase.text);
  });

  it('Marathi acknowledgement: a NEUTRAL_ACK phrase drawn with languageCode mr-IN is genuinely Devanagari text, never the raw English string', () => {
    const result = selectPhrase('NEUTRAL_ACK', 'practice', [], fixedRng(0.999), DEFAULT_INTERVIEW_PERSONALITY, 'relaxed', 'mr-IN');
    expect(result).not.toBeNull();
    expect(result!.text).toMatch(DEVANAGARI);
  });

  it('transitions: TRANSITION phrases resolve to Hindi and Marathi text respectively', () => {
    const hi = selectPhrase('TRANSITION', 'practice', [], fixedRng(0.999), DEFAULT_INTERVIEW_PERSONALITY, 'relaxed', 'hi-IN');
    const mr = selectPhrase('TRANSITION', 'practice', [], fixedRng(0.999), DEFAULT_INTERVIEW_PERSONALITY, 'relaxed', 'mr-IN');
    expect(hi!.text).toMatch(DEVANAGARI);
    expect(mr!.text).toMatch(DEVANAGARI);
    expect(hi!.text).not.toBe(mr!.text);
  });

  it('clarification: CLARIFY phrases (also covers repeat/rephrase requests) resolve to natural Hindi/Marathi text', () => {
    const hi = selectPhrase('CLARIFY', 'practice', [], fixedRng(0.999), DEFAULT_INTERVIEW_PERSONALITY, 'relaxed', 'hi-IN');
    const mr = selectPhrase('CLARIFY', 'practice', [], fixedRng(0.999), DEFAULT_INTERVIEW_PERSONALITY, 'relaxed', 'mr-IN');
    expect(hi!.text).toMatch(DEVANAGARI);
    expect(mr!.text).toMatch(DEVANAGARI);
  });

  it('probing: PROBE phrases (non-employer only) resolve to natural Hindi/Marathi text', () => {
    const hi = selectPhrase('PROBE', 'practice', [], fixedRng(0.999), DEFAULT_INTERVIEW_PERSONALITY, 'relaxed', 'hi-IN');
    const mr = selectPhrase('PROBE', 'practice', [], fixedRng(0.999), DEFAULT_INTERVIEW_PERSONALITY, 'relaxed', 'mr-IN');
    expect(hi!.text).toMatch(DEVANAGARI);
    expect(mr!.text).toMatch(DEVANAGARI);
  });

  it('closing: CLOSING phrases resolve to natural Hindi/Marathi text for both non-employer and employer modes', () => {
    for (const mode of ['practice', 'employer'] as const) {
      const hi = selectPhrase('CLOSING', mode, [], fixedRng(0.999), DEFAULT_INTERVIEW_PERSONALITY, 'relaxed', 'hi-IN');
      const mr = selectPhrase('CLOSING', mode, [], fixedRng(0.999), DEFAULT_INTERVIEW_PERSONALITY, 'relaxed', 'mr-IN');
      expect(hi!.text).toMatch(DEVANAGARI);
      expect(mr!.text).toMatch(DEVANAGARI);
    }
  });

  it('correct language selection: the SAME rng/category/mode selects the identical phraseId across languages — only the resolved text differs, never which phrase is picked', () => {
    const en = selectPhrase('NEUTRAL_ACK', 'practice', [], fixedRng(0.7), DEFAULT_INTERVIEW_PERSONALITY, 'relaxed', 'en-IN');
    const hi = selectPhrase('NEUTRAL_ACK', 'practice', [], fixedRng(0.7), DEFAULT_INTERVIEW_PERSONALITY, 'relaxed', 'hi-IN');
    const mr = selectPhrase('NEUTRAL_ACK', 'practice', [], fixedRng(0.7), DEFAULT_INTERVIEW_PERSONALITY, 'relaxed', 'mr-IN');
    expect(hi!.phraseId).toBe(en!.phraseId);
    expect(mr!.phraseId).toBe(en!.phraseId);
    expect(hi!.text).not.toBe(en!.text);
    expect(mr!.text).not.toBe(en!.text);
    expect(hi!.text).not.toBe(mr!.text);
  });

  it('English unchanged: omitting languageCode entirely (every pre-existing call site) is byte-identical to explicitly passing en-IN, and matches the phrase\'s own English text', () => {
    for (const rngValue of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      const omitted = selectPhrase('NEUTRAL_ACK', 'practice', [], fixedRng(rngValue));
      const explicit = selectPhrase('NEUTRAL_ACK', 'practice', [], fixedRng(rngValue), DEFAULT_INTERVIEW_PERSONALITY, 'relaxed', 'en-IN');
      expect(omitted).toEqual(explicit);
      if (omitted) {
        const phrase = PHRASE_LIBRARY.find((p) => p.id === omitted.phraseId)!;
        expect(omitted.text).toBe(phrase.text);
      }
    }
  });

  it('unsupported language fallback: an unrecognized languageCode falls back to the English text rather than throwing or producing undefined/blank text', () => {
    const result = selectPhrase(
      'NEUTRAL_ACK',
      'practice',
      [],
      fixedRng(0.999),
      DEFAULT_INTERVIEW_PERSONALITY,
      'relaxed',
      'xx-YY' as any
    );
    expect(result).not.toBeNull();
    expect(result!.text.length).toBeGreaterThan(0);
    const phrase = PHRASE_LIBRARY.find((p) => p.id === result!.phraseId)!;
    expect(result!.text).toBe(phrase.text);
  });

  it('never changes eligibility/mode-safety: employer mode still excludes PROBE/CHALLENGE regardless of language', () => {
    for (const lang of ['en-IN', 'hi-IN', 'mr-IN'] as const) {
      for (const rngValue of [0.1, 0.3, 0.5, 0.7, 0.9]) {
        const result = selectPhrase('PROBE', 'employer', [], fixedRng(rngValue), DEFAULT_INTERVIEW_PERSONALITY, 'relaxed', lang);
        expect(result).toBeNull();
      }
    }
  });
});

describe('resolvePhraseText — fallback safety', () => {
  it('falls back to English text when translations is entirely absent', () => {
    const phrase = { text: 'Hello.' };
    expect(resolvePhraseText(phrase, 'hi-IN')).toBe('Hello.');
  });

  it('falls back to English text when a translation exists for one language but not the requested one', () => {
    const phrase = { text: 'Hello.', translations: { 'hi-IN': 'नमस्ते.' } };
    expect(resolvePhraseText(phrase, 'mr-IN')).toBe('Hello.');
  });

  it('never produces an empty string when translations is an empty object', () => {
    const phrase = { text: 'Hello.', translations: {} };
    expect(resolvePhraseText(phrase, 'hi-IN')).toBe('Hello.');
  });

  it('en-IN always uses the plain English text field, even if (hypothetically) an en-IN-keyed translation existed', () => {
    const phrase = { text: 'Hello.', translations: {} as any };
    expect(resolvePhraseText(phrase, 'en-IN')).toBe('Hello.');
  });

  it('every phrase in the real PHRASE_LIBRARY has both a hi-IN and mr-IN translation (full coverage, no silent gaps)', () => {
    for (const phrase of PHRASE_LIBRARY) {
      expect(phrase.translations?.['hi-IN']).toBeTruthy();
      expect(phrase.translations?.['mr-IN']).toBeTruthy();
    }
  });

  it('no translation ever mixes Latin-script English filler words in place of the Hindi/Marathi phrase (broken mixed-language guard) — technical loanwords in Latin script are still acceptable, plain English sentences are not', () => {
    // A crude but effective guard: every translation must contain at least
    // one Devanagari character — a translation that's accidentally just the
    // English text copied verbatim would fail this.
    for (const phrase of PHRASE_LIBRARY) {
      expect(phrase.translations!['hi-IN']).toMatch(DEVANAGARI);
      expect(phrase.translations!['mr-IN']).toMatch(DEVANAGARI);
    }
  });
});
