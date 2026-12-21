/**
 * Phase 9 — unit tests for the audio-asset manifest: structural validity,
 * clean lookup semantics (undefined for unknown/disabled/uncovered-locale),
 * and — critically — that a wording drift in PHRASE_LIBRARY is actually
 * DETECTABLE via a textHash mismatch, not silently ignored.
 */

import {
  AUDIO_ASSET_MANIFEST,
  computePhraseTextHash,
  findTextHashMismatches,
  getManifestEntry,
  getManifestEntryRaw,
  normalizePhraseTextForHash,
  validateManifestStructure,
  ManifestEntry,
} from '../audioAssetManifest';
import { PHRASE_LIBRARY } from '../phraseLibrary';

describe('audioAssetManifest — structure', () => {
  it('has exactly one entry per PHRASE_LIBRARY phrase for en-IN', () => {
    const enEntries = AUDIO_ASSET_MANIFEST.filter((e) => e.locale === 'en-IN');
    expect(enEntries).toHaveLength(PHRASE_LIBRARY.length);
    const ids = new Set(enEntries.map((e) => e.phraseId));
    expect(ids.size).toBe(PHRASE_LIBRARY.length);
  });

  it('multilingual hardening: also has exactly one entry per phrase for hi-IN and mr-IN', () => {
    for (const locale of ['hi-IN', 'mr-IN']) {
      const entries = AUDIO_ASSET_MANIFEST.filter((e) => e.locale === locale);
      expect(entries).toHaveLength(PHRASE_LIBRARY.length);
    }
  });

  it('a hi-IN/mr-IN entry\'s textHash reflects that locale\'s OWN translated text, not the English text', () => {
    const phrase = PHRASE_LIBRARY.find((p) => p.id === 'neutral_ack_okay')!;
    const hiEntry = getManifestEntryRaw('neutral_ack_okay', 'hi-IN')!;
    const mrEntry = getManifestEntryRaw('neutral_ack_okay', 'mr-IN')!;
    expect(hiEntry.textHash).toBe(computePhraseTextHash(phrase.translations!['hi-IN']!));
    expect(mrEntry.textHash).toBe(computePhraseTextHash(phrase.translations!['mr-IN']!));
    expect(hiEntry.textHash).not.toBe(computePhraseTextHash(phrase.text));
  });

  it('every entry phraseId + no duplicate (phraseId, locale) pairs — validateManifestStructure finds no issues on the real manifest', () => {
    expect(validateManifestStructure()).toEqual([]);
  });

  it('validateManifestStructure DOES catch an unknown phraseId', () => {
    const bad: ManifestEntry[] = [
      {
        phraseId: 'this_phrase_id_does_not_exist',
        category: 'NEUTRAL_ACK',
        locale: 'en-IN',
        provider: 'none',
        voice: 'unassigned',
        textHash: 'x',
        version: 1,
        enabled: false,
      },
    ];
    const issues = validateManifestStructure(bad);
    expect(issues).toHaveLength(1);
    expect(issues[0].reason).toMatch(/not found in PHRASE_LIBRARY/);
  });

  it('validateManifestStructure DOES catch a duplicate (phraseId, locale) pair', () => {
    const first = AUDIO_ASSET_MANIFEST[0];
    const dup: ManifestEntry[] = [first, { ...first }];
    const issues = validateManifestStructure(dup);
    expect(issues.some((i) => i.reason.includes('duplicate'))).toBe(true);
  });

  it('every real manifest entry is enabled:false with no audioUrl/assetPath — honest, not a fake placeholder', () => {
    for (const entry of AUDIO_ASSET_MANIFEST) {
      expect(entry.enabled).toBe(false);
      expect(entry.audioUrl).toBeUndefined();
      expect(entry.assetPath).toBeUndefined();
    }
  });
});

describe('audioAssetManifest — textHash drift detection', () => {
  it('the real manifest has zero hash mismatches against current PHRASE_LIBRARY text', () => {
    expect(findTextHashMismatches()).toEqual([]);
  });

  it('DETECTS a drift when a phrase\'s text changes but the manifest\'s stored hash does not', () => {
    const original = AUDIO_ASSET_MANIFEST.find((e) => e.locale === 'en-IN')!;
    const mutatedCopy: ManifestEntry = { ...original }; // textHash unchanged — simulates a wording edit landing in PHRASE_LIBRARY without regenerating the manifest

    // Build a fake PHRASE_LIBRARY-shaped lookup indirectly: findTextHashMismatches
    // always reads the REAL PHRASE_LIBRARY internally, so to prove the
    // detection mechanism itself works, we assert the underlying hash
    // function disagrees once the text changes — this is the exact
    // comparison findTextHashMismatches performs per-entry.
    const freshHashForChangedText = computePhraseTextHash('This text has been edited and no longer matches.');
    expect(freshHashForChangedText).not.toBe(mutatedCopy.textHash);

    // And end-to-end: feed a manifest whose stored hash is stale relative to
    // the phrase's REAL current PHRASE_LIBRARY text by corrupting the hash.
    const staleManifest: ManifestEntry[] = [{ ...original, textHash: 'deliberately-stale-hash-value' }];
    const issues = findTextHashMismatches(staleManifest);
    expect(issues).toHaveLength(1);
    expect(issues[0].phraseId).toBe(original.phraseId);
    expect(issues[0].reason).toMatch(/textHash does not match/);
  });

  it('computePhraseTextHash is deterministic and normalizes whitespace like normalizePhraseTextForHash', () => {
    const a = computePhraseTextHash('  Okay.   ');
    const b = computePhraseTextHash('Okay.');
    expect(a).toBe(b);
    expect(normalizePhraseTextForHash('  Okay.   ')).toBe('Okay.');
  });
});

describe('getManifestEntry — clean lookup semantics', () => {
  it('returns undefined for an unknown locale (no coverage at all)', () => {
    const anyPhraseId = PHRASE_LIBRARY[0].id;
    expect(getManifestEntry(anyPhraseId, 'fr-FR')).toBeUndefined();
  });

  it('returns undefined for an unknown phraseId', () => {
    expect(getManifestEntry('not_a_real_phrase_id', 'en-IN')).toBeUndefined();
  });

  it('returns undefined for a real, known entry in any covered locale because it is disabled today (honest scaffold, not an error)', () => {
    const anyPhraseId = PHRASE_LIBRARY[0].id;
    for (const locale of ['en-IN', 'hi-IN', 'mr-IN']) {
      expect(getManifestEntryRaw(anyPhraseId, locale)).toBeDefined(); // exists...
      expect(getManifestEntry(anyPhraseId, locale)).toBeUndefined(); // ...but disabled, so the clean lookup hides it
    }
  });
});
