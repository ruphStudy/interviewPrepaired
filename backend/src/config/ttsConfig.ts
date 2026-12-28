/**
 * Interview Experience 2.0 — hybrid TTS configuration (env, read at call time).
 *
 *   TTS_PROVIDER                 none (default) | mock | google
 *   GOOGLE_TTS_API_KEY           required for google; never logged
 *   TTS_VOICE_<LOCALE>           the ONE interviewer voice per language (standard tier)
 *   TTS_PREMIUM_VOICE_<LOCALE>   premium voice per language (e.g. Chirp3-HD)
 *   TTS_DYNAMIC_VOICE_TIER       standard (default) | premium — dynamic questions
 *   TTS_FIXED_VOICE_TIER         standard | premium — fixed phrases; defaults to the dynamic tier so the
 *                                interviewer keeps one consistent voice
 *   TTS_SPEAKING_RATE            default 1.0, clamped 0.5..2.0
 *   TTS_PITCH                    default 0, clamped -10..10 (ignored for Chirp3-HD voices)
 *   TTS_DAILY_CHARACTER_BUDGET   optional; 0/unset = no budget. Over budget => browser_fallback for synthesis.
 *   TTS_PRICE_PER_MILLION_<TIER> optional price override (USD per 1M characters)
 *   TTS_REQUEST_TIMEOUT_MS       google request timeout, default 8000
 *   TTS_DYNAMIC_AUDIO_RETENTION_DAYS  cached dynamic (question) audio unused this long is purged; default 30, 1..3650.
 *                                Fixed phrases are never purged. Usage rows expire after 400 days (TTL index).
 *
 * <LOCALE> is the language code upper-cased with '-' -> '_' (EN_IN, HI_IN, MR_IN).
 */
import { SUPPORTED_LANGUAGE_CODES, SupportedLanguageCode } from './languages';

export const TTS_PROVIDER_NAMES = ['none', 'mock', 'google'] as const;
export type TtsProviderName = (typeof TTS_PROVIDER_NAMES)[number];
export type TtsVoiceTier = 'standard' | 'premium';

/**
 * Default male Indian interviewer voices. en-IN/hi-IN Neural2-B are male voices.
 * Google offers no Neural2 voice for Marathi: mr-IN uses a WaveNet male default —
 * VERIFY AGAINST THE LIVE VOICE LIST BEFORE ENABLING (voices change over time).
 */
export const DEFAULT_TTS_VOICES: Record<SupportedLanguageCode, string> = {
  'en-IN': 'en-IN-Neural2-B',
  'hi-IN': 'hi-IN-Neural2-B',
  'mr-IN': 'mr-IN-Wavenet-B',
};

/** Premium (Chirp3-HD) male defaults — VERIFY AGAINST THE LIVE VOICE LIST BEFORE ENABLING. */
export const DEFAULT_TTS_PREMIUM_VOICES: Record<SupportedLanguageCode, string> = {
  'en-IN': 'en-IN-Chirp3-HD-Charon',
  'hi-IN': 'hi-IN-Chirp3-HD-Charon',
  'mr-IN': 'mr-IN-Chirp3-HD-Charon',
};

export type TtsPricingTier = 'standard' | 'wavenet' | 'neural2' | 'chirp3_hd' | 'unknown';

/**
 * ESTIMATE ONLY — VERIFY CURRENT PRICING (Google Cloud TTS list prices, USD per 1M
 * characters, free tiers ignored). Unknown voice families are priced at the highest tier.
 */
export const DEFAULT_TTS_PRICE_PER_MILLION_USD: Record<TtsPricingTier, number> = {
  standard: 4,
  wavenet: 16,
  neural2: 16,
  chirp3_hd: 30,
  unknown: 30,
};

type Env = Record<string, string | undefined>;

function localeEnvSuffix(language: string): string {
  return language.toUpperCase().replace(/-/g, '_');
}

function clampNumber(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/** A voice name must look like a Google voice id for that locale; anything else falls back to the default. */
function sanitizeVoiceName(raw: string | undefined, language: string, fallback: string): string {
  const value = raw?.trim();
  if (!value) return fallback;
  if (!/^[A-Za-z]{2,3}-[A-Za-z]{2}-[A-Za-z0-9-]{1,40}$/.test(value)) return fallback;
  if (!value.toLowerCase().startsWith(language.toLowerCase())) return fallback;
  return value;
}

export function getTtsProviderName(env: Env = process.env): TtsProviderName {
  const value = env.TTS_PROVIDER?.trim().toLowerCase();
  return (TTS_PROVIDER_NAMES as readonly string[]).includes(value ?? '') ? (value as TtsProviderName) : 'none';
}

export function getGoogleTtsApiKey(env: Env = process.env): string | undefined {
  const key = env.GOOGLE_TTS_API_KEY?.trim();
  return key ? key : undefined;
}

function parseTier(raw: string | undefined, fallback: TtsVoiceTier): TtsVoiceTier {
  const v = raw?.trim().toLowerCase();
  return v === 'standard' || v === 'premium' ? v : fallback;
}

export function getVoiceTier(kind: 'fixed' | 'dynamic', env: Env = process.env): TtsVoiceTier {
  const dynamicTier = parseTier(env.TTS_DYNAMIC_VOICE_TIER, 'standard');
  return kind === 'dynamic' ? dynamicTier : parseTier(env.TTS_FIXED_VOICE_TIER, dynamicTier);
}

export function getTtsVoiceName(language: SupportedLanguageCode, tier: TtsVoiceTier, env: Env = process.env): string {
  const suffix = localeEnvSuffix(language);
  return tier === 'premium'
    ? sanitizeVoiceName(env[`TTS_PREMIUM_VOICE_${suffix}`], language, DEFAULT_TTS_PREMIUM_VOICES[language])
    : sanitizeVoiceName(env[`TTS_VOICE_${suffix}`], language, DEFAULT_TTS_VOICES[language]);
}

export function getTtsSpeakingRate(env: Env = process.env): number {
  return Math.round(clampNumber(env.TTS_SPEAKING_RATE, 1.0, 0.5, 2.0) * 100) / 100;
}

export function getTtsPitch(env: Env = process.env): number {
  return Math.round(clampNumber(env.TTS_PITCH, 0, -10, 10) * 10) / 10;
}

export function getTtsDailyCharacterBudget(env: Env = process.env): number | undefined {
  const value = clampNumber(env.TTS_DAILY_CHARACTER_BUDGET, 0, 0, 1_000_000_000);
  return value > 0 ? Math.floor(value) : undefined;
}

export const DEFAULT_TTS_DYNAMIC_AUDIO_RETENTION_DAYS = 30;
export function getTtsDynamicAudioRetentionDays(env: Env = process.env): number {
  return Math.round(clampNumber(env.TTS_DYNAMIC_AUDIO_RETENTION_DAYS, DEFAULT_TTS_DYNAMIC_AUDIO_RETENTION_DAYS, 1, 3650));
}

export function getTtsRequestTimeoutMs(env: Env = process.env): number {
  return Math.round(clampNumber(env.TTS_REQUEST_TIMEOUT_MS, 8000, 1000, 30000));
}

export function getPricingTierForVoice(voice: string): TtsPricingTier {
  const v = voice.toLowerCase();
  if (v.includes('chirp3-hd') || v.includes('chirp-hd')) return 'chirp3_hd';
  if (v.includes('neural2')) return 'neural2';
  if (v.includes('wavenet')) return 'wavenet';
  if (v.includes('standard')) return 'standard';
  return 'unknown';
}

export function getPricePerMillionUsd(tier: TtsPricingTier, env: Env = process.env): number {
  return clampNumber(env[`TTS_PRICE_PER_MILLION_${tier.toUpperCase()}`], DEFAULT_TTS_PRICE_PER_MILLION_USD[tier], 0, 10_000);
}

/** Estimate only; a mock/none provider costs nothing. */
export function estimateTtsCostUsd(provider: TtsProviderName, voice: string, characters: number, env: Env = process.env): number {
  if (provider !== 'google' || characters <= 0) return 0;
  const usd = (characters / 1_000_000) * getPricePerMillionUsd(getPricingTierForVoice(voice), env);
  return Math.round(usd * 1e8) / 1e8;
}

export function isPitchSupportedByVoice(voice: string): boolean {
  return getPricingTierForVoice(voice) !== 'chirp3_hd';
}

export const TTS_SUPPORTED_LANGUAGES: readonly SupportedLanguageCode[] = SUPPORTED_LANGUAGE_CODES;
