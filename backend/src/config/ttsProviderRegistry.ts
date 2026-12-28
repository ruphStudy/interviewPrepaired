/**
 * Phase 9 ("Hybrid Audio Architecture") — the ONE place that answers
 * "is a real [provider] registered today" for audio.
 *
 * Interview Experience 2.0: a provider seam now exists
 * (services/tts — Google Cloud TTS REST adapter, a deterministic local mock,
 * and `none`), selected by TTS_PROVIDER (config/ttsConfig.ts). With the
 * default `TTS_PROVIDER=none` (and in every test that does not opt in) both
 * answers below remain `false`, so `AudioRoutingService` still degrades
 * honestly to browser TTS. Pre-generated/cached audio lives in object storage
 * (StoredFileCategory.AUDIO_ASSET) referenced by InterviewAudioAsset rows —
 * the static manifest (constants/audioAssetManifest.ts) stays a disabled
 * text catalogue; InterviewAudioService supplies the stored asset lookup to
 * the router instead.
 *
 * The legacy DYNAMIC_TTS_PROVIDER_ENABLED / AUDIO_ASSET_CDN_ENABLED flags are
 * still honoured for backward compatibility, but they only change the routing
 * DECISION; actual synthesis always goes through `resolveTtsProvider()`.
 */
import { getGoogleTtsApiKey, getTtsProviderName } from './ttsConfig';

/** True when TTS_PROVIDER selects a usable provider (google needs GOOGLE_TTS_API_KEY). */
export function isConfiguredTtsProviderUsable(): boolean {
  const name = getTtsProviderName();
  if (name === 'mock') return true;
  if (name === 'google') return Boolean(getGoogleTtsApiKey());
  return false;
}

export function isDynamicTtsProviderRegistered(): boolean {
  return process.env.DYNAMIC_TTS_PROVIDER_ENABLED === 'true' || isConfiguredTtsProviderUsable();
}

export function isAudioAssetCdnRegistered(): boolean {
  return process.env.AUDIO_ASSET_CDN_ENABLED === 'true';
}
