import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useSpeechInterview } from '../../hooks/useSpeechInterview';
import { AvatarState } from '../../components/InterviewAvatar/AvatarState';
import { voiceService } from '../../services/voice.service';
import { FakeRecognition, installSpeechRecognition, uninstallSpeechRecognition } from './helpers';

afterEach(() => uninstallSpeechRecognition());

function setup(language?: string) {
  const onAnswerComplete = vi.fn();
  const onQuestionSpoken = vi.fn();
  const hook = renderHook((props: { language?: string }) => useSpeechInterview({ onAnswerComplete, onQuestionSpoken, language: props.language }), {
    initialProps: { language },
  });
  return { ...hook, onAnswerComplete, onQuestionSpoken };
}

describe('useSpeechInterview', () => {
  it('[TC-FE-VOICE-031] without recognition support it reports unsupported, explains typing, and startListening returns false', () => {
    const { result } = setup();
    expect(result.current.speechSupported).toBe(false);
    expect(result.current.speechError).toBe('Speech recognition is not supported in this browser. You can type your answer instead.');
    let started = true;
    act(() => void (started = result.current.startListening()));
    expect(started).toBe(false);
    expect(result.current.isListening).toBe(false);
  });

  it('[TC-FE-VOICE-032] the prefixed webkitSpeechRecognition is used when the standard one is missing', () => {
    FakeRecognition.instances = [];
    Object.defineProperty(window, 'webkitSpeechRecognition', { configurable: true, writable: true, value: FakeRecognition });
    const { result } = setup('mr-IN');
    expect(result.current.speechSupported).toBe(true);
    expect(FakeRecognition.instances[0].lang).toBe('mr-IN');
  });

  it('[TC-FE-VOICE-033] maps each recognition error (no mic, blocked service, network, other) to friendly guidance and stops listening', () => {
    const cases: Array<[string, string]> = [
      ['audio-capture', 'No microphone was found, or it is being used by another app. Check your microphone or type your answer instead.'],
      ['service-not-allowed', 'Microphone permission is blocked or was dismissed. Allow microphone access or type your answer instead.'],
      ['network', 'Speech recognition is temporarily unavailable. You can type your answer instead.'],
      ['bad-grammar', 'We could not capture your answer. Please try the microphone again or type your answer.'],
    ];
    for (const [code, message] of cases) {
      const rec = installSpeechRecognition();
      const { result, unmount } = setup();
      act(() => void result.current.startListening());
      expect(result.current.avatarState).toBe(AvatarState.LISTENING);
      act(() => rec.latest().fail(code));
      expect(result.current.speechError).toBe(message);
      expect(result.current.isListening).toBe(false);
      expect(result.current.avatarState).toBe(AvatarState.IDLE);
      unmount();
    }
  });

  it('[TC-FE-VOICE-034] an "aborted" error (our own stop) and a natural end reset listening without any error banner', () => {
    const rec = installSpeechRecognition();
    const { result } = setup();
    act(() => void result.current.startListening());
    act(() => rec.latest().fail('aborted'));
    expect(result.current.speechError).toBeNull();
    expect(result.current.isListening).toBe(false);
    act(() => void result.current.startListening());
    act(() => rec.latest().onend?.());
    expect(result.current.isListening).toBe(false);
    expect(result.current.speechError).toBeNull();
  });

  it('[TC-FE-VOICE-035] a second startListening while already listening is refused', () => {
    installSpeechRecognition();
    const { result } = setup();
    let first = false;
    let second = true;
    act(() => void (first = result.current.startListening()));
    act(() => void (second = result.current.startListening()));
    expect(first).toBe(true);
    expect(second).toBe(false);
  });

  it('[TC-FE-VOICE-036] concepts are detected locally only after the transcript pauses ~450 ms, accumulate, and reset on the next answer', () => {
    vi.useFakeTimers();
    const rec = installSpeechRecognition();
    const { result } = setup();
    act(() => void result.current.startListening());
    act(() => rec.latest().say('We used Kafka'));
    act(() => void vi.advanceTimersByTime(449));
    expect(result.current.detectedConcepts).toEqual([]);
    act(() => void vi.advanceTimersByTime(1));
    expect(result.current.detectedConcepts).toEqual(['kafka']);
    act(() => rec.latest().say('We used Kafka', 'with Docker'));
    act(() => void vi.advanceTimersByTime(450));
    expect(result.current.detectedConcepts).toEqual(['kafka', 'docker']);
    act(() => rec.latest().onend?.());
    act(() => void result.current.startListening());
    expect(result.current.detectedConcepts).toEqual([]);
    expect(result.current.currentAnswer).toBe('');
  });

  it('[TC-FE-VOICE-037] stopListening hands over the answer, duration in whole seconds and concepts from a final pass, then clears the transcript', () => {
    vi.useFakeTimers();
    const rec = installSpeechRecognition();
    const { result, onAnswerComplete } = setup();
    act(() => void result.current.startListening());
    act(() => rec.latest().say('I would shard the MongoDB cluster'));
    act(() => void vi.advanceTimersByTime(2500));
    let handed = false;
    act(() => void (handed = result.current.stopListening()));
    expect(handed).toBe(true);
    const [answer, duration, concepts] = onAnswerComplete.mock.calls[0];
    expect(answer).toBe('I would shard the MongoDB cluster');
    expect(duration).toBe(2);
    expect([...concepts].sort()).toEqual(['mongodb', 'sharding']);
    expect(result.current.currentAnswer).toBe('');
    expect(result.current.avatarState).toBe(AvatarState.THINKING);
  });

  it('[TC-FE-VOICE-038] stopListening when not listening does nothing and returns false', () => {
    installSpeechRecognition();
    const { result, onAnswerComplete } = setup();
    let handed = true;
    act(() => void (handed = result.current.stopListening()));
    expect(handed).toBe(false);
    expect(onAnswerComplete).not.toHaveBeenCalled();
  });

  it('[TC-FE-VOICE-039] speak() marks speaking until the engine finishes, passes language and options, and notifies onQuestionSpoken', async () => {
    let finish: () => void = () => undefined;
    const speak = vi.spyOn(voiceService, 'speak').mockImplementation((_t, onEnd) => {
      finish = () => onEnd?.();
    });
    const { result, onQuestionSpoken } = setup('hi-IN');
    let done = false;
    act(() => void result.current.speak('Namaste', undefined, { rate: 1, pitch: 1 }).then(() => (done = true)));
    expect(result.current.isSpeaking).toBe(true);
    expect(result.current.avatarState).toBe(AvatarState.SPEAKING);
    expect(speak).toHaveBeenCalledWith('Namaste', expect.any(Function), 'hi-IN', { rate: 1, pitch: 1 });
    await act(async () => finish());
    expect(done).toBe(true);
    expect(result.current.isSpeaking).toBe(false);
    expect(onQuestionSpoken).toHaveBeenCalledTimes(1);
  });

  it('[TC-FE-VOICE-040] stopSpeaking and unmount both stop browser speech; unmount also stops an active recognition', () => {
    const rec = installSpeechRecognition();
    const stop = vi.spyOn(voiceService, 'stopSpeaking').mockImplementation(() => undefined);
    const { result, unmount } = setup();
    act(() => result.current.stopSpeaking());
    expect(stop).toHaveBeenCalledTimes(1);
    act(() => void result.current.startListening());
    unmount();
    expect(rec.latest().started).toBe(false);
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it('[TC-FE-VOICE-041] changing the interview language rebuilds recognition in the new language', () => {
    installSpeechRecognition();
    const { rerender } = setup('en-IN');
    expect(FakeRecognition.instances.map((r) => r.lang)).toEqual(['en-IN']);
    rerender({ language: 'hi-IN' });
    expect(FakeRecognition.instances.map((r) => r.lang)).toEqual(['en-IN', 'hi-IN']);
  });
});
