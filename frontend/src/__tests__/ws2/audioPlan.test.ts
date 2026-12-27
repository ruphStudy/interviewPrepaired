import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { buildAudioPlan, splitLeadInAndQuestion, type AudioPlanItem } from '../../utils/audioPlanBuilder';
import { executeAudioPlan, useAudioPlaybackQueue, wait } from '../../hooks/useAudioPlaybackQueue';
import { buildTtsCacheKey, type CachedAudioRef, type TtsCache } from '../../utils/ttsCache';
import { VOICE_DYNAMICS_BY_SEGMENT_CATEGORY, getVoiceDynamicsPreset } from '../../config/voiceDynamics';
import { getInterviewPhrase } from '../../config/interviewPhrases';
import { voiceService } from '../../services/voice.service';
import type { ConversationPresentationPlan } from '../../api/interviewApi';

const plan = (overrides: Partial<ConversationPresentationPlan> = {}): ConversationPresentationPlan => ({
  presentationType: 'acknowledge_then_ask',
  acknowledgementText: 'Okay.',
  acknowledgementPhraseId: 'ack_okay',
  transitionText: 'Moving on.',
  transitionPhraseId: 'tr_moving_on',
  spokenQuestionText: 'What is sharding?',
  prePauseMs: 300,
  betweenPauseMs: 200,
  avatarStateHint: 'ASKING_QUESTION',
  silenceOnly: false,
  ...overrides,
});

describe('audio plan builder', () => {
  it('[TC-FE-VOICE-009] builds pause -> acknowledgement -> pause -> transition -> question with bounded presets and the avatar hint', () => {
    expect(buildAudioPlan(plan(), 'fallback?')).toEqual([
      { type: 'pause', durationMs: 300 },
      { type: 'browser_tts', text: 'Okay.', rate: 1, pitch: 1, avatarState: 'ASKING_QUESTION' },
      { type: 'pause', durationMs: 200 },
      { type: 'browser_tts', text: 'Moving on.', rate: 1, pitch: 1, avatarState: 'ASKING_QUESTION' },
      { type: 'browser_tts', text: 'What is sharding?', rate: 0.9, pitch: 1, avatarState: 'ASKING_QUESTION' },
    ]);
  });

  it('[TC-FE-VOICE-010] zero pauses are omitted, silence-only plays just the question, and empty question text falls back', () => {
    expect(buildAudioPlan(plan({ prePauseMs: 0, betweenPauseMs: 0 }), 'x').map((i) => i.type)).toEqual(['browser_tts', 'browser_tts', 'browser_tts']);
    expect(buildAudioPlan(plan({ silenceOnly: true }), 'x')).toEqual([{ type: 'browser_tts', text: 'What is sharding?', rate: 0.9, pitch: 1, avatarState: 'ASKING_QUESTION' }]);
    const fallback = buildAudioPlan(plan({ spokenQuestionText: '', acknowledgementText: undefined, transitionText: undefined }), 'Fallback question?');
    expect(fallback).toEqual([{ type: 'browser_tts', text: 'Fallback question?', rate: 0.9, pitch: 1, avatarState: 'ASKING_QUESTION' }]);
    expect(buildAudioPlan(plan({ spokenQuestionText: '', acknowledgementText: undefined, transitionText: undefined }), '')).toEqual([]);
  });

  it('[TC-FE-VOICE-011] presentation type and voice hint pick the preset: think_then_ask uses THINKING, challenge uses CHALLENGE, unknown hints are ignored', () => {
    const think = buildAudioPlan(plan({ presentationType: 'think_then_ask', prePauseMs: 0, transitionText: undefined }), 'x');
    expect(think[0]).toMatchObject({ rate: VOICE_DYNAMICS_BY_SEGMENT_CATEGORY.THINKING.rate });
    const challenge = buildAudioPlan(plan({ presentationType: 'challenge', silenceOnly: true }), 'x');
    expect(challenge[0]).toMatchObject(VOICE_DYNAMICS_BY_SEGMENT_CATEGORY.CHALLENGE_SCENARIO);
    const hinted = buildAudioPlan(plan({ voiceDynamicsHint: 'WELCOME', prePauseMs: 0, transitionText: undefined }), 'x');
    expect(hinted[0]).toMatchObject({ rate: 0.95 });
    const bogus = buildAudioPlan(plan({ voiceDynamicsHint: 'SHOUTING', prePauseMs: 0, transitionText: undefined }), 'x');
    expect(bogus[0]).toMatchObject({ rate: VOICE_DYNAMICS_BY_SEGMENT_CATEGORY.NEUTRAL_ACK.rate });
    const proto = buildAudioPlan(plan({ voiceDynamicsHint: 'toString', prePauseMs: 0, transitionText: undefined }), 'x');
    expect(proto[0]).toMatchObject({ rate: 1 });
  });

  it('[TC-FE-VOICE-012] routing overrides produce asset (with spoken fallback), dynamic TTS, or skip items; at most one ack and one transition', () => {
    const items = buildAudioPlan(plan({ prePauseMs: 0, betweenPauseMs: 0 }), 'x', { acknowledgement: 'asset', transition: 'skip', question: 'dynamic_tts' });
    expect(items).toEqual([
      { type: 'asset', phraseId: 'ack_okay', fallbackText: 'Okay.', rate: 1, pitch: 1, avatarState: 'ASKING_QUESTION' },
      { type: 'dynamic_tts', text: 'What is sharding?', rate: 0.9, pitch: 1, avatarState: 'ASKING_QUESTION' },
    ]);
    const noPhraseId = buildAudioPlan(plan({ acknowledgementPhraseId: undefined, prePauseMs: 0, transitionText: undefined }), 'x', { acknowledgement: 'asset' });
    expect(noPhraseId[0].type).toBe('browser_tts');
  });

  it('[TC-FE-VOICE-013] splitLeadInAndQuestion separates the final question item from the lead-in', () => {
    const items = buildAudioPlan(plan(), 'x');
    const { leadIn, questionItem } = splitLeadInAndQuestion(items);
    expect(leadIn).toHaveLength(4);
    expect(questionItem).toMatchObject({ text: 'What is sharding?' });
    expect(splitLeadInAndQuestion([])).toEqual({ leadIn: [], questionItem: undefined });
    const odd: AudioPlanItem[] = [{ type: 'pause', durationMs: 5 }];
    expect(splitLeadInAndQuestion(odd)).toEqual({ leadIn: odd, questionItem: undefined });
  });
});

describe('audio plan execution (queue ordering, pauses, cache, lifecycle hooks)', () => {
  it('[TC-FE-VOICE-014] plays items strictly in order, waiting out pauses, and forwards each item rate and pitch', async () => {
    vi.useFakeTimers();
    const log: string[] = [];
    const speak = vi.fn(async (text: string, _onEnd?: () => void, options?: { rate?: number; pitch?: number }) => {
      log.push(`${text}@${options?.rate}`);
    });
    const run = executeAudioPlan(buildAudioPlan(plan(), 'x'), { isCurrent: () => true, speak });
    await vi.advanceTimersByTimeAsync(299);
    expect(log).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(log).toEqual(['Okay.@1']);
    await vi.advanceTimersByTimeAsync(200);
    expect(await run).toBe('completed');
    expect(log).toEqual(['Okay.@1', 'Moving on.@1', 'What is sharding?@0.9']);
  });

  it('[TC-FE-VOICE-015] onItemStart/onItemEnd fire for every item in order, and a plan going stale mid-pause stops before the next item', async () => {
    vi.useFakeTimers();
    let current = true;
    const events: string[] = [];
    const speak = vi.fn(async () => undefined);
    const run = executeAudioPlan(buildAudioPlan(plan(), 'x'), {
      isCurrent: () => current,
      speak,
      onItemStart: (i) => events.push(`start:${i.type}`),
      onItemEnd: (i) => events.push(`end:${i.type}`),
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(events).toEqual(['start:pause', 'end:pause', 'start:browser_tts', 'end:browser_tts', 'start:pause']);
    current = false;
    await vi.advanceTimersByTimeAsync(200);
    expect(await run).toBe('cancelled');
    expect(speak).toHaveBeenCalledTimes(1);
    expect(events.filter((e) => e.startsWith('end:'))).toHaveLength(2);
  });

  it('[TC-FE-VOICE-016] a dynamic TTS item already in the cache is not spoken again (cache hit); a miss is spoken (cache key includes locale)', async () => {
    const key = buildTtsCacheKey({ text: 'Cached line', locale: 'hi-IN', provider: 'browser_tts', voice: 'auto', rate: 1 });
    const store = new Map<string, CachedAudioRef>([[key, { url: 'blob:audio', createdAt: 1 }]]);
    const cache: TtsCache = { get: (k) => store.get(k), set: (k, v) => void store.set(k, v) };
    const speak = vi.fn<(text: string) => Promise<void>>(async () => undefined);
    const items: AudioPlanItem[] = [
      { type: 'dynamic_tts', text: '  cached   LINE ', rate: 1 },
      { type: 'dynamic_tts', text: 'Fresh line', rate: 1 },
    ];
    expect(await executeAudioPlan(items, { isCurrent: () => true, speak, ttsCache: cache, locale: 'hi-IN' })).toBe('completed');
    expect(speak.mock.calls.map((c) => c[0])).toEqual(['Fresh line']);
    speak.mockClear();
    await executeAudioPlan(items, { isCurrent: () => true, speak, ttsCache: cache, locale: 'en-IN' });
    expect(speak).toHaveBeenCalledTimes(2);
  });

  it('[TC-FE-VOICE-017] the cache key normalises case and whitespace but separates every field that changes the audio', () => {
    const base = { text: 'Hello  World ', locale: 'en-IN', provider: 'browser_tts', voice: 'auto', rate: 1 };
    expect(buildTtsCacheKey(base)).toBe(buildTtsCacheKey({ ...base, text: 'hello world' }));
    expect(buildTtsCacheKey(base)).toBe('hello world|en-IN|browser_tts|auto|1');
    const variants = [{ locale: 'hi-IN' }, { provider: 'polly' }, { voice: 'Lekha' }, { rate: 0.9 }].map((v) => buildTtsCacheKey({ ...base, ...v }));
    expect(new Set([buildTtsCacheKey(base), ...variants]).size).toBe(5);
  });

  it('[TC-FE-VOICE-018] wait() resolves immediately for zero/negative durations', async () => {
    vi.useFakeTimers();
    const settled: number[] = [];
    void wait(0).then(() => settled.push(0));
    void wait(-5).then(() => settled.push(-5));
    await Promise.resolve();
    expect(settled).toEqual([0, -5]);
  });

  it('[TC-FE-VOICE-019] the queue hook: cancel() stops browser speech, and an already-retired plan reports cancelled before speaking', async () => {
    const stop = vi.spyOn(voiceService, 'stopSpeaking').mockImplementation(() => undefined);
    const { result } = renderHook(() => useAudioPlaybackQueue());
    const speak = vi.fn(async () => undefined);
    act(() => result.current.cancel());
    expect(stop).toHaveBeenCalledTimes(1);
    const outcome = await result.current.play([{ type: 'browser_tts', text: 'x' }], { isCurrent: () => false, speak });
    expect(outcome).toBe('cancelled');
    expect(speak).not.toHaveBeenCalled();
  });
});

describe('voice presets and interviewer phrases', () => {
  it('[TC-FE-VOICE-020] presets stay within the bounded 0.9-1.0 rate band at natural pitch; questions keep the legacy 0.9/1.0', () => {
    for (const preset of Object.values(VOICE_DYNAMICS_BY_SEGMENT_CATEGORY)) {
      expect(preset.rate).toBeGreaterThanOrEqual(0.9);
      expect(preset.rate).toBeLessThanOrEqual(1);
      expect(preset.pitch).toBe(1);
    }
    expect(getVoiceDynamicsPreset('TECHNICAL_QUESTION')).toEqual({ rate: 0.9, pitch: 1 });
  });

  it('[TC-FE-VOICE-021] phrases are localised for en-IN, hi-IN and mr-IN, substitute the topic, and fall back to English', () => {
    expect(getInterviewPhrase('welcome', 'en-IN', { topic: 'Kafka' })).toBe('Welcome to the Kafka interview.');
    expect(getInterviewPhrase('welcome', 'mr-IN', { topic: 'Kafka' })).toBe('Kafka मुलाखतीत आपले स्वागत आहे.');
    expect(getInterviewPhrase('thankYou', 'hi-IN')).toBe('धन्यवाद।');
    expect(getInterviewPhrase('begin', 'fr-FR')).toBe("Let's begin.");
    expect(getInterviewPhrase('reportReady', undefined)).toBe('Your report is now ready.');
  });
});
