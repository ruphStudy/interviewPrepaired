/**
 * Interview Experience 2.0 — pre-generates the reusable interviewer audio for every voiced fixed
 * phrase (PHRASE_LIBRARY minus employer-only phrases) in every supported locale, with the CONFIGURED
 * provider and voice (TTS_PROVIDER, TTS_VOICE_*, TTS_FIXED_VOICE_TIER, TTS_SPEAKING_RATE, TTS_PITCH),
 * into the exact-text cache (InterviewAudioAsset rows + object storage, StoredFileCategory.AUDIO_ASSET).
 *
 * Dry run by default: reports what exists and what would be generated, with the character count and
 * ESTIMATED cost; writes nothing and calls no provider. With --apply it generates only what is
 * missing (idempotent: a re-run with the same configuration generates nothing). Changing the voice,
 * rate, pitch or provider produces new cache keys, so a re-run then generates the new set.
 *
 * Usage:
 *   node dist/migrations/pregenerateInterviewAudio.js            # dry run
 *   node dist/migrations/pregenerateInterviewAudio.js --apply    # generate missing assets
 * Reads MONGODB_URI. A paid provider (google) is used only with --apply; run it with TTS_PROVIDER=mock
 * for local checks.
 */
import mongoose from 'mongoose';
import { SUPPORTED_LANGUAGE_CODES, SupportedLanguageCode } from '../config/languages';
import { resolvePhraseText } from '../constants/phraseLibrary';
import { normalizePhraseTextForHash } from '../constants/audioAssetManifest';
import {
  estimateTtsCostUsd,
  getTtsPitch,
  getTtsProviderName,
  getTtsSpeakingRate,
  getTtsVoiceName,
  getVoiceTier,
  isPitchSupportedByVoice,
} from '../config/ttsConfig';
import InterviewAudioAsset from '../models/InterviewAudioAsset.model';
import { computeInterviewAudioCacheKey, getVoicedPhrases, interviewAudioService } from '../services/InterviewAudioService';
import { resolveTtsProvider } from '../services/tts';

export interface PregenerateAudioReport {
  apply: boolean;
  provider: string;
  locales: Record<string, { voice: string; phrases: number; existing: number; missing: number; missingCharacters: number }>;
  totalPhrases: number;
  /** Phrase/locale pairs whose exact text equals another pair's (one shared asset). */
  sharedText: number;
  existing: number;
  missing: number;
  missingCharacters: number;
  estimatedCostUsd: number;
  generated: number;
  failed: Array<{ phraseId: string; language: string; reason: string }>;
  error?: string;
}

export async function pregenerateInterviewAudio(options: { apply: boolean }): Promise<PregenerateAudioReport> {
  const resolution = resolveTtsProvider();
  const providerName = resolution.provider?.name ?? getTtsProviderName();
  const report: PregenerateAudioReport = {
    apply: options.apply,
    provider: providerName,
    locales: {},
    totalPhrases: 0,
    sharedText: 0,
    existing: 0,
    missing: 0,
    missingCharacters: 0,
    estimatedCostUsd: 0,
    generated: 0,
    failed: [],
  };
  if (!resolution.provider) {
    report.error = `No TTS provider (${resolution.reason}); set TTS_PROVIDER=mock|google`;
    return report;
  }
  const provider = resolution.provider;
  const phrases = getVoicedPhrases();
  const speakingRate = getTtsSpeakingRate();
  const seen = new Set<string>();

  for (const language of SUPPORTED_LANGUAGE_CODES as readonly SupportedLanguageCode[]) {
    const voice = getTtsVoiceName(language, getVoiceTier('fixed'));
    const pitch = isPitchSupportedByVoice(voice) ? getTtsPitch() : 0;
    const locale = { voice, phrases: phrases.length, existing: 0, missing: 0, missingCharacters: 0 };
    report.locales[language] = locale;

    for (const phrase of phrases) {
      report.totalPhrases += 1;
      const text = normalizePhraseTextForHash(resolvePhraseText(phrase, language));
      const cacheKey = computeInterviewAudioCacheKey({
        provider: provider.name,
        voice,
        language,
        audioEncoding: provider.audioEncoding,
        speakingRate,
        pitch,
        text,
      });
      if (seen.has(cacheKey)) {
        report.sharedText += 1;
        continue;
      }
      seen.add(cacheKey);
      // eslint-disable-next-line no-await-in-loop
      const ready = await InterviewAudioAsset.exists({ cacheKey, status: 'ready' });
      if (ready) {
        locale.existing += 1;
        report.existing += 1;
        continue;
      }
      locale.missing += 1;
      locale.missingCharacters += text.length;
      report.missing += 1;
      report.missingCharacters += text.length;
      report.estimatedCostUsd += estimateTtsCostUsd(provider.name, voice, text.length);

      if (!options.apply) continue;
      // eslint-disable-next-line no-await-in-loop
      const result = await interviewAudioService.resolveText({
        kind: 'fixed',
        text,
        language,
        phrase,
        humanizerMode: phrase.allowedModes.find((m) => m !== 'employer') ?? 'practice',
        pregeneration: true,
      });
      if (result.source === 'generated') report.generated += 1;
      else if (result.source === 'browser_fallback') report.failed.push({ phraseId: phrase.id, language, reason: result.reason ?? 'unknown' });
    }
  }
  report.estimatedCostUsd = Math.round(report.estimatedCostUsd * 1e6) / 1e6;
  return report;
}

/* istanbul ignore next -- CLI entry point; the script itself is covered by tests. */
if (require.main === module) {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('MONGODB_URI is required');
    process.exit(1);
  }
  const apply = process.argv.includes('--apply');
  mongoose
    .connect(uri)
    .then(() => pregenerateInterviewAudio({ apply }))
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      if (report.error) process.exitCode = 1;
      if (!apply) console.log('Dry run only. Re-run with --apply to generate the missing assets.');
    })
    .catch((error) => {
      console.error('Pre-generation failed:', error instanceof Error ? error.message : error);
      process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
}
