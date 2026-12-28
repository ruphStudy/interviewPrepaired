import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import interviewApi from '../../api/interviewApi';
import {
  clearInterviewAudioCache,
  prefetchInterviewAudio,
  resolveInterviewAudio,
  segmentCacheKey,
} from '../../services/interviewAudioClient';
import type { ResolvedInterviewAudio } from '../../types/interviewConversation';

const GENERATED: ResolvedInterviewAudio = {
  source: 'generated',
  url: 'http://localhost:5000/api/v1/dev-storage/read?key=k&exp=1&sig=s',
  mimeType: 'audio/wav',
  voice: 'en-IN-Neural2-B',
  language: 'en-IN',
  durationMs: 1200,
  text: 'Tell me about a project.',
};

describe('IX2 interviewAudioClient', () => {
  beforeEach(() => clearInterviewAudioCache());
  afterEach(() => vi.restoreAllMocks());

  it('[TC-IX2-BE-020] returns the server answer and sends only a segment reference (never text)', async () => {
    const spy = vi.spyOn(interviewApi, 'getInterviewAudio').mockResolvedValue(GENERATED);
    const result = await resolveInterviewAudio('iv1', { kind: 'question', questionIndex: 0 }, 'en-IN');
    expect(result).toEqual(GENERATED);
    expect(spy).toHaveBeenCalledWith('iv1', { kind: 'question', questionIndex: 0 }, 'en-IN');
  });

  it('[TC-IX2-BE-021] never throws: a network/server error becomes browser_fallback with the supplied fallback text, and is retried on the next call', async () => {
    const spy = vi.spyOn(interviewApi, 'getInterviewAudio').mockRejectedValueOnce(new Error('No response from server.')).mockResolvedValueOnce(GENERATED);
    const failed = await resolveInterviewAudio('iv1', { kind: 'question', questionIndex: 0 }, 'en-IN', { fallbackText: 'Tell me about a project.' });
    expect(failed).toEqual({ source: 'browser_fallback', language: 'en-IN', text: 'Tell me about a project.', reason: 'network_error' });
    const retried = await resolveInterviewAudio('iv1', { kind: 'question', questionIndex: 0 }, 'en-IN');
    expect(retried.source).toBe('generated');
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('[TC-IX2-BE-022] de-duplicates per interview, segment and language: concurrent and repeated calls share one request; other keys request separately', async () => {
    const spy = vi.spyOn(interviewApi, 'getInterviewAudio').mockResolvedValue(GENERATED);
    const seg = { kind: 'phrase', phraseId: 'reminder_im_listening' } as const;
    const [a, b] = await Promise.all([resolveInterviewAudio('iv1', seg, 'en-IN'), resolveInterviewAudio('iv1', seg, 'en-IN')]);
    await resolveInterviewAudio('iv1', seg, 'en-IN');
    expect(a).toBe(b);
    expect(spy).toHaveBeenCalledTimes(1);
    await resolveInterviewAudio('iv1', seg, 'hi-IN');
    await resolveInterviewAudio('iv2', seg, 'en-IN');
    expect(spy).toHaveBeenCalledTimes(3);
    expect(segmentCacheKey(seg, 'en-IN')).toBe('phrase:reminder_im_listening|en-IN');
    expect(segmentCacheKey({ kind: 'question', questionIndex: 2 }, 'mr-IN')).toBe('question:2|mr-IN');
  });

  it('[TC-IX2-BE-023] a server browser_fallback is kept (no repeated requests); a malformed answer becomes browser_fallback; prefetch warms the cache and never rejects', async () => {
    const serverFallback: ResolvedInterviewAudio = { source: 'browser_fallback', language: 'en-IN', text: 'Okay.', reason: 'provider_disabled' };
    const spy = vi
      .spyOn(interviewApi, 'getInterviewAudio')
      .mockResolvedValueOnce(serverFallback)
      .mockResolvedValueOnce({ source: 'generated', text: 'x', language: 'en-IN' } as ResolvedInterviewAudio)
      .mockResolvedValueOnce(GENERATED)
      .mockRejectedValueOnce(new Error('boom'));
    const seg = { kind: 'phrase', phraseId: 'neutral_ack_okay' } as const;
    expect(await resolveInterviewAudio('iv1', seg, 'en-IN')).toEqual(serverFallback);
    expect(await resolveInterviewAudio('iv1', seg, 'en-IN')).toEqual(serverFallback);
    expect(spy).toHaveBeenCalledTimes(1);

    const malformed = await resolveInterviewAudio('iv1', { kind: 'question', questionIndex: 0 }, 'en-IN', { fallbackText: 'Q1' });
    expect(malformed).toEqual({ source: 'browser_fallback', language: 'en-IN', text: 'Q1', reason: 'invalid_response' });

    prefetchInterviewAudio('iv1', { kind: 'question', questionIndex: 1 }, 'en-IN');
    expect(await resolveInterviewAudio('iv1', { kind: 'question', questionIndex: 1 }, 'en-IN')).toEqual(GENERATED);
    expect(spy).toHaveBeenCalledTimes(3);

    expect(() => prefetchInterviewAudio('iv1', { kind: 'question', questionIndex: 2 }, 'en-IN')).not.toThrow();
    expect((await resolveInterviewAudio('', seg, 'en-IN')).reason).toBe('missing_interview');
    clearInterviewAudioCache('iv1');
  });
});
