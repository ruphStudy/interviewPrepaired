import { isPitchSupportedByVoice } from '../../config/ttsConfig';
import { TtsAudioConfig, TtsProvider, TtsProviderError, TtsSynthesisResult } from './TtsProvider';

export const GOOGLE_TTS_ENDPOINT = 'https://texttospeech.googleapis.com/v1/text:synthesize';

export type FetchLike = (input: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export interface GoogleCloudTtsProviderOptions {
  apiKey: string;
  timeoutMs: number;
  /** Injected in tests; defaults to the built-in fetch. */
  fetchImpl?: FetchLike;
}

/**
 * Google Cloud Text-to-Speech REST adapter (v1 text:synthesize, MP3 output).
 * The API key travels in the `x-goog-api-key` header (never in the URL), and
 * no error message or log line ever includes it. Never called by tests:
 * tests inject a fake `fetchImpl`.
 */
export class GoogleCloudTtsProvider implements TtsProvider {
  readonly name = 'google' as const;
  readonly audioEncoding = 'MP3';
  readonly fileExtension = '.mp3';
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;

  constructor(options: GoogleCloudTtsProviderOptions) {
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs;
    this.fetchImpl = options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  }

  buildRequestBody(text: string, voice: string, language: string, audioConfig: TtsAudioConfig): Record<string, unknown> {
    const config: Record<string, unknown> = { audioEncoding: 'MP3', speakingRate: audioConfig.speakingRate };
    if (isPitchSupportedByVoice(voice)) config.pitch = audioConfig.pitch;
    return {
      input: { text },
      voice: { languageCode: language, name: voice },
      audioConfig: config,
    };
  }

  async synthesize(text: string, voice: string, language: string, audioConfig: TtsAudioConfig): Promise<TtsSynthesisResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Awaited<ReturnType<FetchLike>>;
    try {
      response = await this.fetchImpl(GOOGLE_TTS_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'x-goog-api-key': this.apiKey },
        body: JSON.stringify(this.buildRequestBody(text, voice, language, audioConfig)),
        signal: controller.signal,
      });
    } catch (error) {
      const aborted = (error as { name?: string })?.name === 'AbortError';
      throw new TtsProviderError(aborted ? 'Google TTS request timed out' : 'Google TTS request failed', aborted ? 'TTS_TIMEOUT' : 'TTS_NETWORK_ERROR');
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      throw new TtsProviderError(`Google TTS responded with HTTP ${response.status}`, 'TTS_PROVIDER_HTTP_ERROR', response.status);
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new TtsProviderError('Google TTS returned a malformed response', 'TTS_PROVIDER_BAD_RESPONSE');
    }
    const audioContent = (payload as { audioContent?: unknown })?.audioContent;
    if (typeof audioContent !== 'string' || audioContent.length === 0) {
      throw new TtsProviderError('Google TTS returned no audio', 'TTS_PROVIDER_BAD_RESPONSE');
    }
    const audio = Buffer.from(audioContent, 'base64');
    if (audio.length === 0) throw new TtsProviderError('Google TTS returned no audio', 'TTS_PROVIDER_BAD_RESPONSE');
    return { audio, mimeType: 'audio/mpeg' };
  }
}
