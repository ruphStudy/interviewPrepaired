import { afterEach, describe, expect, it, vi } from 'vitest';
import { VoiceService } from '../../services/voice.service';
import { FakeRecognition, installSpeechRecognition, uninstallSpeechRecognition } from './helpers';

class FakeUtterance {
  lang = '';
  voice: SpeechSynthesisVoice | null = null;
  rate = 1;
  pitch = 1;
  volume = 1;
  onend: (() => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  constructor(public text: string) {}
}

type Voice = Pick<SpeechSynthesisVoice, 'name' | 'lang'>;

function installSynthesis(initialVoices: Voice[] = [], speaking = false) {
  let voices = initialVoices;
  const listeners: Array<() => void> = [];
  const synthesis = {
    spoken: [] as FakeUtterance[],
    speaking,
    getVoices: () => voices as SpeechSynthesisVoice[],
    addEventListener: (_: string, fn: () => void) => listeners.push(fn),
    speak: vi.fn((u: FakeUtterance) => synthesis.spoken.push(u)),
    cancel: vi.fn(),
    loadVoices: (next: Voice[]) => {
      voices = next;
      listeners.forEach((l) => l());
    },
  };
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: synthesis });
  Object.defineProperty(window, 'SpeechSynthesisUtterance', { configurable: true, writable: true, value: FakeUtterance });
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  return synthesis;
}

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).speechSynthesis;
  delete (window as unknown as Record<string, unknown>).SpeechSynthesisUtterance;
  vi.unstubAllGlobals();
  uninstallSpeechRecognition();
});

const chosen = (voices: Voice[], lang?: string) => {
  const synthesis = installSynthesis(voices);
  const service = new VoiceService();
  service.speak('Hello', undefined, lang);
  return (synthesis.spoken[0].voice as Voice | null)?.name ?? null;
};

describe('VoiceService — voice selection fallback chain (browser TTS only, no paid provider)', () => {
  it('[TC-FE-VOICE-022] English prefers an en-IN voice, then a named Indian voice, then UK (Google first), then any Google English, then any English', () => {
    expect(chosen([{ name: 'Samantha', lang: 'en-US' }, { name: 'Rishi', lang: 'en-IN' }])).toBe('Rishi');
    expect(chosen([{ name: 'Samantha', lang: 'en-US' }, { name: 'Microsoft Neerja Online', lang: 'en-AU' }])).toBe('Microsoft Neerja Online');
    expect(chosen([{ name: 'Daniel', lang: 'en-GB' }, { name: 'Google UK English Female', lang: 'en-GB' }, { name: 'Samantha', lang: 'en-US' }])).toBe('Google UK English Female');
    expect(chosen([{ name: 'Samantha', lang: 'en-US' }, { name: 'Google US English', lang: 'en-US' }])).toBe('Google US English');
    expect(chosen([{ name: 'Thomas', lang: 'fr-FR' }, { name: 'Samantha', lang: 'en-US' }])).toBe('Samantha');
  });

  it('[TC-FE-VOICE-023] with no English voice at all the utterance uses the system default voice but is still spoken', () => {
    const synthesis = installSynthesis([{ name: 'Thomas', lang: 'fr-FR' }]);
    new VoiceService().speak('Bonjour');
    expect(synthesis.spoken).toHaveLength(1);
    expect(synthesis.spoken[0].voice).toBeNull();
  });

  it('[TC-FE-VOICE-024] Marathi uses an exact or same-language voice, otherwise falls back to an English voice while keeping lang mr-IN', () => {
    expect(chosen([{ name: 'Rishi', lang: 'en-IN' }, { name: 'Marathi Voice', lang: 'mr-IN' }], 'mr-IN')).toBe('Marathi Voice');
    expect(chosen([{ name: 'Rishi', lang: 'en-IN' }, { name: 'Hindi Voice', lang: 'hi-IN' }], 'hi-XX')).toBe('Hindi Voice');
    const synthesis = installSynthesis([{ name: 'Rishi', lang: 'en-IN' }]);
    new VoiceService().speak('Namaskar', undefined, 'mr-IN');
    expect(synthesis.spoken[0]).toMatchObject({ lang: 'mr-IN' });
    expect((synthesis.spoken[0].voice as Voice).name).toBe('Rishi');
  });

  it('[TC-FE-VOICE-025] voices that load later (voiceschanged) are used for subsequent utterances', () => {
    const synthesis = installSynthesis([]);
    const service = new VoiceService();
    service.speak('first');
    expect(synthesis.spoken[0].voice).toBeNull();
    synthesis.loadVoices([{ name: 'Rishi', lang: 'en-IN' }]);
    service.speak('second');
    expect((synthesis.spoken[1].voice as Voice).name).toBe('Rishi');
  });

  it('[TC-FE-VOICE-026] defaults to rate 0.9 / pitch 1.0 / full volume, and honours explicit rate and pitch options', () => {
    const synthesis = installSynthesis([{ name: 'Rishi', lang: 'en-IN' }]);
    const service = new VoiceService();
    service.speak('default');
    service.speak('custom', undefined, 'en-IN', { rate: 1, pitch: 0.95 });
    expect(synthesis.spoken.map((u) => [u.rate, u.pitch, u.volume])).toEqual([
      [0.9, 1, 1],
      [1, 0.95, 1],
    ]);
  });

  it('[TC-FE-VOICE-027] the normal end event resolves the callback exactly once, and stop/isSpeaking proxy the browser engine', () => {
    const synthesis = installSynthesis([], true);
    const service = new VoiceService();
    const onEnd = vi.fn();
    service.speak('hello', onEnd);
    synthesis.spoken[0].onend?.();
    synthesis.spoken[0].onend?.();
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(service.isSpeaking()).toBe(true);
    service.stopSpeaking();
    expect(synthesis.cancel).toHaveBeenCalledTimes(2);
  });
});

describe('VoiceService — direct speech recognition API', () => {
  it('[TC-FE-VOICE-028] startListening reports final results trimmed as final and interim results as interim, with en-IN continuous recognition', () => {
    installSpeechRecognition();
    const service = new VoiceService();
    const recognition = FakeRecognition.instances[0];
    expect(recognition).toMatchObject({ continuous: true, interimResults: true, lang: 'en-IN' });
    const results: Array<[string, boolean]> = [];
    service.startListening((t, f) => results.push([t, f]));
    expect(recognition.started).toBe(true);
    const fire = (resultIndex: number, items: Array<{ transcript: string; isFinal: boolean }>) =>
      (recognition.onresult as unknown as (e: unknown) => void)({ resultIndex, results: items.map((i) => Object.assign([{ transcript: i.transcript }], { isFinal: i.isFinal })) });
    fire(0, [{ transcript: 'hello wor', isFinal: false }]);
    fire(0, [{ transcript: 'hello world', isFinal: true }, { transcript: 'and', isFinal: false }]);
    expect(results).toEqual([
      ['hello wor', false],
      ['hello world', true],
    ]);
    service.stopListening();
    expect(recognition.started).toBe(false);
  });

  it('[TC-FE-VOICE-029] recognition errors are passed to the caller', () => {
    installSpeechRecognition();
    const service = new VoiceService();
    const onError = vi.fn();
    service.startListening(() => undefined, onError);
    FakeRecognition.instances[0].fail('network');
    expect(onError).toHaveBeenCalledWith('network');
  });
});

describe('listVoices debugging helpers', () => {
  it('[TC-FE-VOICE-030] exposes window.listVoices/testVoice that use the shared voice service and never throw without speech support', async () => {
    vi.resetModules();
    const { voiceService } = await import('../../services/voice.service');
    const list = vi.spyOn(voiceService, 'listAllVoices').mockImplementation(() => undefined);
    const speak = vi.spyOn(voiceService, 'speak').mockImplementation(() => undefined);
    await import('../../utils/listVoices');
    const w = window as unknown as { listVoices: () => void; testVoice: () => void };
    w.listVoices();
    w.testVoice();
    expect(list).toHaveBeenCalled();
    expect(speak).toHaveBeenCalledWith('Hello, this is a test of the Indian English voice for the interview system.');
  });
});
