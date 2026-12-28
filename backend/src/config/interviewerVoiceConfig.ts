/**
 * Phase 9 ("Hybrid Audio Architecture") — centralized "which provider/voice
 * speaks this segment type" config, keyed by `AudioSegmentType`
 * (constants/audioSegmentType.ts).
 *
 * Interview Experience 2.0: when TTS_PROVIDER selects a provider
 * (config/ttsConfig.ts), every segment type resolves to the ONE configured
 * male Indian interviewer voice for the language — fixed phrases use the
 * fixed-phrase tier, dynamic questions the dynamic tier (both default to the
 * standard Neural2 voice, so the interviewer sounds the same throughout).
 * With the default TTS_PROVIDER=none the answer is still `browser_tts` with
 * no `voiceName`: the browser's `speechSynthesis` (emergency fallback only)
 * picks the best installed voice itself.
 *
 * Bounded browser speaking-rate/pitch presets (9D) remain a browser-only
 * concept (frontend/src/config/voiceDynamics.ts); the server-side TTS
 * speaking rate/pitch are TTS_SPEAKING_RATE / TTS_PITCH.
 */

import { AudioSegmentType } from '../constants/audioSegmentType';
import { DEFAULT_LANGUAGE_CODE, normalizeLanguageCode } from './languages';
import { getTtsProviderName, getTtsVoiceName, getVoiceTier } from './ttsConfig';
import { isConfiguredTtsProviderUsable } from './ttsProviderRegistry';

export type InterviewerVoiceProvider = 'browser_tts' | 'google_tts' | 'mock_tts';

export interface InterviewerVoiceConfig {
  provider: InterviewerVoiceProvider;
  voiceName?: string;
  language: string;
}

const BASE_CONFIG: InterviewerVoiceConfig = { provider: 'browser_tts', language: DEFAULT_LANGUAGE_CODE };

export const INTERVIEWER_VOICE_CONFIG_BY_SEGMENT_TYPE: Record<AudioSegmentType, InterviewerVoiceConfig> = {
  FIXED_REACTION: { ...BASE_CONFIG },
  FIXED_TRANSITION: { ...BASE_CONFIG },
  FIXED_THINKING: { ...BASE_CONFIG },
  FIXED_WELCOME: { ...BASE_CONFIG },
  FIXED_CLOSING: { ...BASE_CONFIG },
  DYNAMIC_QUESTION: { ...BASE_CONFIG },
  DYNAMIC_CONTEXTUAL_FOLLOWUP: { ...BASE_CONFIG },
};

/** Never throws; falls back to `DEFAULT_LANGUAGE_CODE` base config for an unrecognized segment type (defensive only — `AudioSegmentType` is a closed union). */
export function getInterviewerVoiceConfig(
  segmentType: AudioSegmentType,
  language: string = DEFAULT_LANGUAGE_CODE
): InterviewerVoiceConfig {
  const base = INTERVIEWER_VOICE_CONFIG_BY_SEGMENT_TYPE[segmentType] ?? BASE_CONFIG;
  if (!isConfiguredTtsProviderUsable()) return { ...base, language };
  const kind = segmentType === 'DYNAMIC_QUESTION' || segmentType === 'DYNAMIC_CONTEXTUAL_FOLLOWUP' ? 'dynamic' : 'fixed';
  return {
    provider: getTtsProviderName() === 'google' ? 'google_tts' : 'mock_tts',
    voiceName: getTtsVoiceName(normalizeLanguageCode(language), getVoiceTier(kind)),
    language,
  };
}
