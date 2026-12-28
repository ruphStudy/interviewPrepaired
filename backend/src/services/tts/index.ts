import { getGoogleTtsApiKey, getTtsProviderName, getTtsRequestTimeoutMs } from '../../config/ttsConfig';
import { FetchLike, GoogleCloudTtsProvider } from './GoogleCloudTtsProvider';
import { MockTtsProvider } from './MockTtsProvider';
import { TtsProvider } from './TtsProvider';

export * from './TtsProvider';
export { GoogleCloudTtsProvider, GOOGLE_TTS_ENDPOINT } from './GoogleCloudTtsProvider';
export type { FetchLike } from './GoogleCloudTtsProvider';
export { MockTtsProvider, buildSilentWav, mockDurationMs } from './MockTtsProvider';

export type TtsProviderResolution =
  | { provider: TtsProvider; reason?: undefined }
  | { provider: null; reason: 'provider_disabled' | 'provider_misconfigured' };

let testOverride: TtsProvider | null | undefined;
let googleFetchOverride: FetchLike | undefined;

/** Resolves the configured provider from env at call time. `none` (default) => provider_disabled. */
export function resolveTtsProvider(): TtsProviderResolution {
  if (testOverride !== undefined) {
    return testOverride ? { provider: testOverride } : { provider: null, reason: 'provider_disabled' };
  }
  const name = getTtsProviderName();
  if (name === 'mock') return { provider: new MockTtsProvider() };
  if (name === 'google') {
    const apiKey = getGoogleTtsApiKey();
    if (!apiKey) return { provider: null, reason: 'provider_misconfigured' };
    return { provider: new GoogleCloudTtsProvider({ apiKey, timeoutMs: getTtsRequestTimeoutMs(), fetchImpl: googleFetchOverride }) };
  }
  return { provider: null, reason: 'provider_disabled' };
}

/** Test-only seams. `undefined` restores env-driven resolution. */
export function __setTtsProviderForTests(provider: TtsProvider | null | undefined): void {
  testOverride = provider;
}
export function __setGoogleFetchForTests(fetchImpl: FetchLike | undefined): void {
  googleFetchOverride = fetchImpl;
}
