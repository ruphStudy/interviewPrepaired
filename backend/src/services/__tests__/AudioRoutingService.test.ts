/**
 * Phase 9 — unit tests for `AudioRoutingService.routeAudioSegment`.
 *
 * The single most important property this suite proves: with NO real
 * provider registered (today's actual, honest state — see
 * config/ttsProviderRegistry.ts), every routing decision honestly degrades
 * to `browser_tts` (or `skip` for genuinely empty/invalid input) — never a
 * fabricated `asset`/`dynamic_tts` outcome. The "if a provider WERE
 * registered" branches are also exercised, via the injectable seams, to
 * prove the architecture is actually ready to flip once one exists.
 */

import { routeAudioSegment } from '../AudioRoutingService';
import { PHRASE_LIBRARY } from '../../constants/phraseLibrary';
import { getManifestEntry, ManifestEntry } from '../../constants/audioAssetManifest';

const ANY_ACK_PHRASE = PHRASE_LIBRARY.find((p) => p.category === 'NEUTRAL_ACK')!;

describe('routeAudioSegment — honest degradation (no provider registered, today\'s real state)', () => {
  it('fixed phrase -> browser_tts (no asset, no dynamic TTS provider)', () => {
    const decision = routeAudioSegment({
      segment: { kind: 'fixed_phrase', phraseId: ANY_ACK_PHRASE.id, category: ANY_ACK_PHRASE.category },
      locale: 'en-IN',
      interviewMode: 'practice',
    });
    expect(decision.method).toBe('browser_tts');
    expect(decision.assetRef).toBeUndefined();
  });

  it('dynamic question -> browser_tts (no dynamic TTS provider)', () => {
    const decision = routeAudioSegment({
      segment: { kind: 'dynamic_question', text: 'Explain how you would design a distributed cache.' },
      locale: 'en-IN',
      interviewMode: 'practice',
    });
    expect(decision.method).toBe('browser_tts');
  });

  it('fixed phrase for hi-IN (no manifest coverage) -> still browser_tts, never a fabricated asset', () => {
    const decision = routeAudioSegment({
      segment: { kind: 'fixed_phrase', phraseId: ANY_ACK_PHRASE.id, category: ANY_ACK_PHRASE.category },
      locale: 'hi-IN',
      interviewMode: 'practice',
    });
    expect(decision.method).toBe('browser_tts');
    expect(decision.assetRef).toBeUndefined();
  });

  it('uses the REAL getManifestEntry by default and still degrades honestly (no injected override needed to prove honesty)', () => {
    // Sanity: the real manifest entry for this phrase truly is unavailable via the clean lookup.
    expect(getManifestEntry(ANY_ACK_PHRASE.id, 'en-IN')).toBeUndefined();
    const decision = routeAudioSegment({
      segment: { kind: 'fixed_phrase', phraseId: ANY_ACK_PHRASE.id, category: ANY_ACK_PHRASE.category },
      locale: 'en-IN',
      interviewMode: 'practice',
    });
    expect(decision.method).toBe('browser_tts');
  });
});

describe('routeAudioSegment — skip for genuinely empty/invalid input', () => {
  it('unknown phraseId -> skip', () => {
    const decision = routeAudioSegment({
      segment: { kind: 'fixed_phrase', phraseId: 'not_a_real_phrase_id', category: 'NEUTRAL_ACK' },
      locale: 'en-IN',
      interviewMode: 'practice',
    });
    expect(decision.method).toBe('skip');
  });

  it('empty dynamic question text -> skip', () => {
    const decision = routeAudioSegment({
      segment: { kind: 'dynamic_question', text: '   ' },
      locale: 'en-IN',
      interviewMode: 'practice',
    });
    expect(decision.method).toBe('skip');
  });
});

describe('routeAudioSegment — architecture readiness (injected "what if a provider existed" seams)', () => {
  it('fixed phrase: an enabled manifest asset on a registered CDN -> asset, with assetRef attached', () => {
    const fakeEntry: ManifestEntry = {
      phraseId: ANY_ACK_PHRASE.id,
      category: ANY_ACK_PHRASE.category,
      locale: 'en-IN',
      provider: 'chirp3',
      voice: 'en-IN-Chirp3-HD-Fake',
      audioUrl: 'https://cdn.example.com/fake.mp3',
      textHash: 'irrelevant-for-this-test',
      version: 1,
      enabled: true,
    };
    const decision = routeAudioSegment({
      segment: { kind: 'fixed_phrase', phraseId: ANY_ACK_PHRASE.id, category: ANY_ACK_PHRASE.category },
      locale: 'en-IN',
      interviewMode: 'practice',
      isAudioAssetCdnAvailable: () => true,
      lookupManifestEntry: () => fakeEntry,
    });
    expect(decision.method).toBe('asset');
    expect(decision.assetRef).toBe(fakeEntry);
  });

  it('fixed phrase: no asset, but a dynamic TTS provider is registered -> dynamic_tts', () => {
    const decision = routeAudioSegment({
      segment: { kind: 'fixed_phrase', phraseId: ANY_ACK_PHRASE.id, category: ANY_ACK_PHRASE.category },
      locale: 'en-IN',
      interviewMode: 'practice',
      isDynamicTtsProviderAvailable: () => true,
    });
    expect(decision.method).toBe('dynamic_tts');
  });

  it('dynamic question: a dynamic TTS provider registered -> dynamic_tts', () => {
    const decision = routeAudioSegment({
      segment: { kind: 'dynamic_question', text: 'Tell me about a challenging project.' },
      locale: 'en-IN',
      interviewMode: 'practice',
      isDynamicTtsProviderAvailable: () => true,
    });
    expect(decision.method).toBe('dynamic_tts');
  });

  it('asset preference wins over an ALSO-registered dynamic TTS provider for a fixed phrase', () => {
    const fakeEntry: ManifestEntry = {
      phraseId: ANY_ACK_PHRASE.id,
      category: ANY_ACK_PHRASE.category,
      locale: 'en-IN',
      provider: 'chirp3',
      voice: 'en-IN-Chirp3-HD-Fake',
      audioUrl: 'https://cdn.example.com/fake.mp3',
      textHash: 'irrelevant',
      version: 1,
      enabled: true,
    };
    const decision = routeAudioSegment({
      segment: { kind: 'fixed_phrase', phraseId: ANY_ACK_PHRASE.id, category: ANY_ACK_PHRASE.category },
      locale: 'en-IN',
      interviewMode: 'practice',
      isAudioAssetCdnAvailable: () => true,
      isDynamicTtsProviderAvailable: () => true,
      lookupManifestEntry: () => fakeEntry,
    });
    expect(decision.method).toBe('asset');
  });
});

describe('routeAudioSegment — employer mode', () => {
  it('has no wired presentation-plan audio to route, and degrades safely to browser_tts even if invoked defensively', () => {
    const decision = routeAudioSegment({
      segment: { kind: 'fixed_phrase', phraseId: ANY_ACK_PHRASE.id, category: ANY_ACK_PHRASE.category },
      locale: 'en-IN',
      interviewMode: 'employer',
      isDynamicTtsProviderAvailable: () => true, // even with a provider registered, employer mode never uses it
      isAudioAssetCdnAvailable: () => true,
    });
    expect(decision.method).toBe('browser_tts');
  });

  it('still skips for genuinely empty/invalid input in employer mode', () => {
    const decision = routeAudioSegment({
      segment: { kind: 'dynamic_question', text: '' },
      locale: 'en-IN',
      interviewMode: 'employer',
    });
    expect(decision.method).toBe('skip');
  });
});
