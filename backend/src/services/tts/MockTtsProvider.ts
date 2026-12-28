import { TtsAudioConfig, TtsProvider, TtsSynthesisResult } from './TtsProvider';

const SAMPLE_RATE = 8000;
const MIN_DURATION_MS = 600;
const MAX_DURATION_MS = 15000;
/** ~14 characters per second of speech at rate 1.0. */
const MS_PER_CHARACTER = 70;

export function mockDurationMs(text: string, speakingRate = 1): number {
  const raw = (text.length * MS_PER_CHARACTER) / (speakingRate > 0 ? speakingRate : 1);
  return Math.round(Math.min(MAX_DURATION_MS, Math.max(MIN_DURATION_MS, raw)));
}

/** A valid 8 kHz, 8-bit mono PCM WAV of silence (8 KB per second). */
export function buildSilentWav(durationMs: number): Buffer {
  const sampleCount = Math.max(1, Math.round((SAMPLE_RATE * durationMs) / 1000));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + sampleCount, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE, 28); // byte rate (8-bit mono)
  header.writeUInt16LE(1, 32); // block align
  header.writeUInt16LE(8, 34); // bits per sample
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(sampleCount, 40);
  // 8-bit PCM is unsigned: 128 is silence.
  return Buffer.concat([header, Buffer.alloc(sampleCount, 128)]);
}

/**
 * Deterministic local/E2E provider: no network, no cost. Returns a real WAV
 * whose duration scales with the text, so browser 'playing'/'ended' events fire.
 */
export class MockTtsProvider implements TtsProvider {
  readonly name = 'mock' as const;
  readonly audioEncoding = 'WAV_PCM8';
  readonly fileExtension = '.wav';

  async synthesize(text: string, _voice: string, _language: string, audioConfig: TtsAudioConfig): Promise<TtsSynthesisResult> {
    const durationMs = mockDurationMs(text, audioConfig.speakingRate);
    return { audio: buildSilentWav(durationMs), mimeType: 'audio/wav', durationMs };
  }
}
