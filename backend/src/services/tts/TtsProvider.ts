/**
 * Interview Experience 2.0 — the TTS provider adapter seam. Every provider
 * synthesizes ONE already-resolved text; text resolution, caching, storage,
 * budget and usage accounting live in InterviewAudioService.
 */
export interface TtsAudioConfig {
  speakingRate: number;
  pitch: number;
}

export interface TtsSynthesisResult {
  audio: Buffer;
  mimeType: string;
  /** Known only for providers that can compute it (mock); Google MP3 output does not report it. */
  durationMs?: number;
}

export interface TtsProvider {
  readonly name: 'google' | 'mock';
  /** Encoding identifier used in the cache key (an MP3 and a WAV of the same text are different assets). */
  readonly audioEncoding: string;
  readonly fileExtension: string;
  synthesize(text: string, voice: string, language: string, audioConfig: TtsAudioConfig): Promise<TtsSynthesisResult>;
}

/** Provider failure. `message` never contains credentials. */
export class TtsProviderError extends Error {
  constructor(message: string, readonly code: string, readonly status?: number) {
    super(message);
    this.name = 'TtsProviderError';
  }
}
