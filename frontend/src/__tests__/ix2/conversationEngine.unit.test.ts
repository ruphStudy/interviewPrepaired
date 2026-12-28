/**
 * Interview Experience 2.0 (X2) — unit tests of the pure conversation machine,
 * the settings policy, the voice-activity detector, clip framing, the single
 * interviewer playback controller and the single microphone session.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  AUTO_SUBMIT_COUNTDOWN_MS,
  conversationReducer,
  createInitialConversationState,
  shouldRecognitionRun,
  type ConversationEvent,
  type ConversationState,
  type ConversationTiming,
} from '../../features/interview/conversation/conversationMachine';
import { resolveEffectiveSettings, readConversationPreferences, writeConversationPreferences } from '../../features/interview/conversation/conversationSettings';
import { createVadState, vadStep, DEFAULT_VAD_CONFIG, MicSession, openMicStreamCount } from '../../features/interview/conversation/micSession';
import { InterviewerPlaybackController, type PlaybackEvent, type MediaElementLike } from '../../features/interview/conversation/interviewerPlayback';
import { computeClipFraming } from '../../features/interview/avatar/avatarVideoConfig';
import { DEFAULT_INTERVIEW_CONVERSATION_SETTINGS } from '../../types/interviewConversation';

const timing = (o: Partial<ConversationTiming> = {}): ConversationTiming => ({
  autoListen: true,
  thinkingGraceMs: 12000,
  reminderDelaysMs: [20000],
  maxReminders: 2,
  endOfSpeechSilenceMs: 3500,
  autoSubmit: false,
  autoSubmitSilenceMs: 7000,
  minSpeechMsForAutoSubmit: 2000,
  ...o,
});

function run(events: ConversationEvent[], t: ConversationTiming = timing(), from?: ConversationState) {
  return events.reduce((s, e) => conversationReducer(s, e, t), from ?? createInitialConversationState('conversational'));
}

/** A conversational turn that has reached `listening` at t=0. */
function listeningAt0(t: ConversationTiming = timing()) {
  return run(
    [
      { type: 'START' },
      { type: 'ASK', turnId: 1 },
      { type: 'PLAYBACK_STARTED', playbackId: 'pb-q', kind: 'question' },
      { type: 'AUDIO', event: 'audio:playing', playbackId: 'pb-q', now: 0 },
      { type: 'AUDIO', event: 'audio:ended', playbackId: 'pb-q', now: 0 },
      { type: 'MIC_STATUS', status: 'granted' },
      { type: 'QUESTION_DONE', turnId: 1, now: 0, canListen: true },
    ],
    t
  );
}

const tick = (now: number): ConversationEvent => ({ type: 'TICK', now });
const speech = (now: number, genuine = true, turnId = 1): ConversationEvent => ({ type: 'SPEECH', turnId, now, genuine });

describe('conversation machine — listening, silence and reminders', () => {
  it('[TC-IX2-FE-001] question audio end with permission enters listening; recognition runs only then', () => {
    const asking = run([{ type: 'START' }, { type: 'ASK', turnId: 1 }, { type: 'PLAYBACK_STARTED', playbackId: 'pb-q', kind: 'question' }, { type: 'AUDIO', event: 'audio:playing', playbackId: 'pb-q', now: 0 }]);
    expect(asking.phase).toBe('asking');
    expect(shouldRecognitionRun(asking)).toBe(false);
    const s = listeningAt0();
    expect(s.phase).toBe('listening');
    expect(shouldRecognitionRun(s)).toBe(true);
    // Without permission (or autoListen) the turn falls back to the manual controls.
    const manual = run([{ type: 'START' }, { type: 'ASK', turnId: 1 }, { type: 'QUESTION_DONE', turnId: 1, now: 0, canListen: false }]);
    expect(manual.phase).toBe('manual');
  });

  it('[TC-IX2-FE-002] silence: first reminder after thinkingGraceMs, the next after reminderDelaysMs, never more than maxReminders, and never a submission', () => {
    let s = listeningAt0();
    s = conversationReducer(s, tick(11999), timing());
    expect(s.phase).toBe('listening');
    s = conversationReducer(s, tick(12000), timing());
    expect(s).toMatchObject({ phase: 'prompting', remindersPlayed: 1 });
    expect(shouldRecognitionRun(s)).toBe(false); // interviewer is about to speak: recognition suspended
    s = run([{ type: 'PLAYBACK_STARTED', playbackId: 'pb-r1', kind: 'reminder' }, { type: 'AUDIO', event: 'audio:playing', playbackId: 'pb-r1', now: 12100 }, { type: 'AUDIO', event: 'audio:ended', playbackId: 'pb-r1', now: 14000 }], timing(), s);
    expect(s).toMatchObject({ phase: 'silence', silenceSince: 14000 });
    s = conversationReducer(s, tick(33999), timing());
    expect(s.phase).toBe('silence');
    s = conversationReducer(s, tick(34000), timing());
    expect(s).toMatchObject({ phase: 'prompting', remindersPlayed: 2 });
    s = run([{ type: 'PLAYBACK_STARTED', playbackId: 'pb-r2', kind: 'reminder' }, { type: 'AUDIO', event: 'audio:ended', playbackId: 'pb-r2', now: 36000 }], timing(), s);
    for (const t of [60000, 120000, 600000]) s = conversationReducer(s, tick(t), timing());
    expect(s).toMatchObject({ phase: 'silence', remindersPlayed: 2, submitInFlight: false, pendingAutoSubmit: false });
  });

  it('[TC-IX2-FE-003] a thinking pause after speech only shows "maybe finished" and never submits when autoSubmit is off', () => {
    let s = listeningAt0();
    s = run([speech(1000), speech(1250), speech(4000)], timing(), s);
    expect(s.phase).toBe('candidateSpeaking');
    s = conversationReducer(s, tick(4000 + 900), timing());
    expect(s).toMatchObject({ phase: 'candidateThinking', speechMs: 3000 });
    s = conversationReducer(s, tick(4000 + 3499), timing());
    expect(s.maybeFinished).toBe(false);
    s = conversationReducer(s, tick(4000 + 3500), timing());
    expect(s.maybeFinished).toBe(true);
    for (const t of [20000, 60000, 300000]) s = conversationReducer(s, tick(t), timing());
    expect(s).toMatchObject({ phase: 'candidateThinking', submitInFlight: false, pendingAutoSubmit: false, countdownEndsAt: null });
    // Speaking again clears the hint and the silence clock.
    s = conversationReducer(s, speech(300100), timing());
    expect(s).toMatchObject({ phase: 'candidateSpeaking', maybeFinished: false });
  });

  it('[TC-IX2-FE-004] auto-complete: countdown only after enough speech and silence, cancel holds it, a later silence submits once', () => {
    const t = timing({ autoSubmit: true, autoSubmitSilenceMs: 7000, minSpeechMsForAutoSubmit: 2000 });
    // Too little speech: no countdown ever.
    let short = run([speech(1000), speech(1500)], t, listeningAt0(t));
    for (const now of [3000, 10000, 30000]) short = conversationReducer(short, tick(now), t);
    expect(short.phase).toBe('candidateThinking');
    expect(short.countdownEndsAt).toBeNull();

    let s = run([speech(1000), speech(3500)], t, listeningAt0(t));
    s = conversationReducer(s, tick(4400), t); // segment closed: 2500 ms of speech, silence from 3500
    expect(s.phase).toBe('candidateThinking');
    s = conversationReducer(s, tick(3500 + 3999), t);
    expect(s.phase).toBe('candidateThinking');
    s = conversationReducer(s, tick(3500 + 4000), t); // 7000 - 3000 countdown
    expect(s.phase).toBe('autoSubmitCountdown');
    expect(s.countdownEndsAt).toBe(3500 + 4000 + AUTO_SUBMIT_COUNTDOWN_MS);
    s = conversationReducer(s, { type: 'CANCEL_AUTO_SUBMIT', now: 8000 }, t);
    expect(s).toMatchObject({ phase: 'candidateThinking', autoSubmitHeld: true });
    for (const now of [20000, 40000]) s = conversationReducer(s, tick(now), t);
    expect(s.phase).toBe('candidateThinking'); // held until the candidate speaks again
    s = run([speech(41000), speech(42000), tick(42900)], t, s);
    s = conversationReducer(s, tick(42000 + 4000), t);
    expect(s.phase).toBe('autoSubmitCountdown');
    s = conversationReducer(s, tick(42000 + 6999), t);
    expect(s.phase).toBe('autoSubmitCountdown');
    s = conversationReducer(s, tick(42000 + 7000), t);
    expect(s).toMatchObject({ phase: 'submitting', submitSource: 'auto', submitInFlight: true, pendingAutoSubmit: true });
    // Speech during the countdown cancels it.
    let again = run([speech(1000), speech(3500), tick(4400), tick(7500)], t, listeningAt0(t));
    expect(again.phase).toBe('autoSubmitCountdown');
    again = conversationReducer(again, speech(8000), t);
    expect(again).toMatchObject({ phase: 'candidateSpeaking', countdownEndsAt: null });
  });

  it('[TC-IX2-FE-005] autoSubmit forbidden by policy: never a countdown or submission, however long the silence', () => {
    let s = run([speech(0), speech(10000), tick(11000)], timing({ autoSubmit: false }), listeningAt0());
    for (const now of [20000, 100000, 1000000]) s = conversationReducer(s, tick(now), timing({ autoSubmit: false }));
    expect(s.phase).toBe('candidateThinking');
    expect(s.submitInFlight).toBe(false);
  });
});

describe('conversation machine — interruptions, echo, duplicates and stale events', () => {
  it('[TC-IX2-FE-006] only genuine speech interrupts a reminder; recognition evidence or speech during the question is ignored', () => {
    let s = conversationReducer(listeningAt0(), tick(12000), timing());
    s = run([{ type: 'PLAYBACK_STARTED', playbackId: 'pb-r', kind: 'reminder' }, { type: 'AUDIO', event: 'audio:playing', playbackId: 'pb-r', now: 12100 }], timing(), s);
    const echo = conversationReducer(s, speech(12500, false), timing());
    expect(echo).toBe(s); // interviewer echo / non-genuine evidence: no change
    const cut = conversationReducer(s, speech(12600, true), timing());
    expect(cut).toMatchObject({ phase: 'candidateSpeaking', interruptPlaybackId: 'pb-r' });
    const after = conversationReducer(cut, { type: 'AUDIO', event: 'audio:interrupted', playbackId: 'pb-r', now: 12650 }, timing());
    expect(after).toMatchObject({ phase: 'candidateSpeaking', playback: null, interruptPlaybackId: null });

    const asking = run([{ type: 'START' }, { type: 'ASK', turnId: 1 }, { type: 'PLAYBACK_STARTED', playbackId: 'pb-q', kind: 'question' }, { type: 'AUDIO', event: 'audio:playing', playbackId: 'pb-q', now: 0 }]);
    expect(conversationReducer(asking, speech(100, true), timing())).toBe(asking);
  });

  it('[TC-IX2-FE-007] duplicate submissions are idempotent and stale playback / turn events are ignored', () => {
    let s = run([speech(1000), tick(2000)], timing(), listeningAt0());
    s = conversationReducer(s, { type: 'SUBMIT', source: 'manual' }, timing());
    const again = conversationReducer(s, { type: 'SUBMIT', source: 'typed' }, timing());
    expect(again).toBe(s);
    expect(s).toMatchObject({ phase: 'submitting', submitSource: 'manual' });
    s = conversationReducer(s, { type: 'SUBMIT_SETTLED', ok: true }, timing());
    s = run([{ type: 'ASK', turnId: 2 }, { type: 'PLAYBACK_STARTED', playbackId: 'pb-q2', kind: 'question' }], timing(), s);
    const staleAudio = conversationReducer(s, { type: 'AUDIO', event: 'audio:ended', playbackId: 'pb-q', now: 5 }, timing());
    expect(staleAudio).toBe(s);
    const staleDone = conversationReducer(s, { type: 'QUESTION_DONE', turnId: 1, now: 5, canListen: true }, timing());
    expect(staleDone).toBe(s);
    const staleSpeech = conversationReducer(s, speech(6, true, 1), timing());
    expect(staleSpeech).toBe(s);
  });

  it('[TC-IX2-FE-008] exit is terminal, a hidden tab pauses the clocks, and manual mode never reminds or auto-submits', () => {
    const exited = conversationReducer(listeningAt0(), { type: 'EXIT' }, timing());
    expect(exited.phase).toBe('exited');
    expect(conversationReducer(exited, tick(99999), timing())).toBe(exited);
    expect(conversationReducer(exited, speech(1), timing())).toBe(exited);

    let paused = conversationReducer(listeningAt0(), { type: 'PAUSE' }, timing());
    paused = conversationReducer(paused, tick(60000), timing());
    expect(paused.phase).toBe('paused');
    const resumed = conversationReducer(paused, { type: 'RESUME', now: 60000 }, timing());
    expect(resumed).toMatchObject({ phase: 'listening', silenceSince: 60000 });
    expect(conversationReducer(resumed, tick(71999), timing()).phase).toBe('listening');

    let manual = run(
      [{ type: 'SET_MODE', mode: 'manual', now: 0, canListen: false }, { type: 'START' }, { type: 'ASK', turnId: 1 }, { type: 'QUESTION_DONE', turnId: 1, now: 0, canListen: true }],
      timing({ autoSubmit: true })
    );
    expect(manual.phase).toBe('manual');
    manual = conversationReducer(manual, { type: 'MANUAL_LISTEN', now: 0 }, timing({ autoSubmit: true }));
    manual = run([speech(100), speech(5000), tick(6000), tick(60000), tick(600000)], timing({ autoSubmit: true }), manual);
    expect(manual).toMatchObject({ phase: 'candidateThinking', remindersPlayed: 0, maybeFinished: false, submitInFlight: false });
  });
});

describe('conversation settings policy', () => {
  it('[TC-IX2-FE-009] the stored preference applies only within the assessment policy', () => {
    const d = DEFAULT_INTERVIEW_CONVERSATION_SETTINGS;
    expect(resolveEffectiveSettings({ ...d, allowModeSwitch: false, mode: 'conversational' }, { mode: 'manual' }).mode).toBe('conversational');
    expect(resolveEffectiveSettings({ ...d, allowModeSwitch: true }, { mode: 'manual' }).mode).toBe('manual');
    expect(resolveEffectiveSettings({ ...d, allowAutoSubmit: false, autoSubmit: false }, { autoSubmit: true })).toMatchObject({ autoSubmit: false, autoSubmitAllowed: false });
    expect(resolveEffectiveSettings({ ...d, allowAutoSubmit: undefined, autoSubmit: false }, { autoSubmit: true }).autoSubmit).toBe(false);
    expect(resolveEffectiveSettings({ ...d, allowAutoSubmit: true, autoSubmit: false }, { autoSubmit: true }).autoSubmit).toBe(true);
    // Defensive clamping (autoSubmitSilenceMs min 4000).
    expect(resolveEffectiveSettings({ ...d, autoSubmitSilenceMs: 10, thinkingGraceMs: -5 })).toMatchObject({ autoSubmitSilenceMs: 4000, thinkingGraceMs: 3000 });
    writeConversationPreferences({ mode: 'manual' }, 'user-a');
    expect(readConversationPreferences('user-a')).toEqual({ mode: 'manual' });
    expect(readConversationPreferences('user-b')).toEqual({});
  });
});

describe('voice-activity detector', () => {
  it('[TC-IX2-FE-010] calibrates a noise floor, needs sustained energy, and is much stricter while the interviewer speaks', () => {
    const cfg = DEFAULT_VAD_CONFIG;
    let st = createVadState();
    for (let i = 0; i < cfg.calibrationMs / cfg.frameMs; i += 1) st = vadStep(st, 0.005, false).state;
    expect(st.floor).toBeCloseTo(0.005);
    // A short click is not speech.
    let r = vadStep(st, 0.05, false);
    r = vadStep(r.state, 0.001, false);
    expect(r.state.speaking).toBe(false);
    // Moderate speech-level energy for 200 ms starts speech when the interviewer is silent ...
    let normal = { state: st, event: null as string | null };
    const events: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      normal = vadStep(normal.state, 0.02, false);
      if (normal.event) events.push(normal.event);
    }
    expect(events).toEqual(['start']);
    // ... but the same level during interviewer playback (echo) never does.
    let strict = { state: st, event: null as string | null };
    for (let i = 0; i < 40; i += 1) {
      strict = vadStep(strict.state, 0.02, true);
      expect(strict.event).toBeNull();
    }
    // A clearly louder, sustained voice (400 ms) is genuine even during playback.
    let loud = { state: st, event: null as string | null };
    const loudEvents: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      loud = vadStep(loud.state, 0.06, true);
      if (loud.event) loudEvents.push(loud.event);
    }
    expect(loudEvents[0]).toBe('start');
  });
});

describe('clip framing', () => {
  it('[TC-IX2-FE-011] every family fills the stage (zoom >= 1) and wide clips are zoomed in to crop the watermark and side edges', () => {
    for (const aspect of [9 / 16, 3 / 4]) {
      for (const fam of ['squareClose', 'squareMedium', 'wide'] as const) {
        const f = computeClipFraming(fam, aspect);
        expect(parseFloat(f.transform.replace('scale(', ''))).toBeGreaterThanOrEqual(1);
      }
    }
    const close = computeClipFraming('squareClose', 9 / 16);
    expect(close.transform).toBe('scale(1)');
    expect(parseFloat(close.objectPosition.split(' ')[1])).toBeLessThan(2); // head kept near the top
    const wide = computeClipFraming('wide', 9 / 16);
    expect(parseFloat(wide.transform.replace('scale(', ''))).toBeGreaterThan(1.5);
  });
});

// ---------------------------------------------------------------------------
// Playback controller with fake media
// ---------------------------------------------------------------------------

class FakeMedia implements MediaElementLike {
  src = '';
  preload = '';
  ended = false;
  playCalls = 0;
  playImpl: () => Promise<void> = () => Promise.resolve();
  private handlers = new Map<string, Set<() => void>>();
  play() {
    this.playCalls += 1;
    return this.playImpl();
  }
  pause = vi.fn();
  removeAttribute = vi.fn((name: string) => {
    if (name === 'src') this.src = '';
  });
  addEventListener(type: string, fn: () => void) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: () => void) {
    this.handlers.get(type)?.delete(fn);
  }
  fire(type: string) {
    if (type === 'ended') this.ended = true;
    for (const fn of Array.from(this.handlers.get(type) ?? [])) fn();
  }
}

function makeController(opts: { speechAvailable?: boolean } = {}) {
  const media = new FakeMedia();
  const speech = {
    available: () => opts.speechAvailable ?? true,
    handlers: null as null | { onStart?: () => void; onEnd?: () => void; onError?: (c: string) => void },
    spoken: [] as string[],
    speak(text: string, _lang: string, handlers: { onStart?: () => void; onEnd?: () => void; onError?: (c: string) => void }) {
      this.spoken.push(text);
      this.handlers = handlers;
      return () => undefined;
    },
  };
  const timers: Array<{ fn: () => void; ms: number; id: number }> = [];
  const controller = new InterviewerPlaybackController({
    createAudio: () => media,
    speech,
    setTimeout: (fn, ms) => {
      const id = timers.length + 1;
      timers.push({ fn, ms, id });
      return id;
    },
    clearTimeout: (id) => {
      const t = timers.find((x) => x.id === id);
      if (t) t.fn = () => undefined;
    },
    stallTimeoutMs: 12000,
  });
  const events: PlaybackEvent[] = [];
  controller.subscribe((e) => events.push(e));
  return { controller, media, speech, events, timers, types: () => events.map((e) => e.type) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const urlAudio = () => Promise.resolve({ source: 'cache' as const, url: 'https://audio.local/q1.mp3', language: 'en-IN', text: 'Question one?' });

describe('interviewer playback controller', () => {
  it('[TC-IX2-FE-012] playing is reported only on the real media event; ended settles once; the avatar can follow these events exactly', async () => {
    const { controller, media, types } = makeController();
    const { playbackId, done } = controller.play({ kind: 'question', resolve: urlAudio, fallbackText: 'Q?', language: 'en-IN' });
    await flush();
    expect(media.src).toBe('https://audio.local/q1.mp3');
    expect(types()).toEqual(['audio:loading']);
    media.fire('waiting');
    media.fire('playing');
    media.fire('ended');
    expect(types()).toEqual(['audio:loading', 'audio:waiting', 'audio:playing', 'audio:ended']);
    await expect(done).resolves.toBe('ended');
    media.fire('ended'); // a late duplicate is ignored
    expect(types().filter((t) => t === 'audio:ended')).toHaveLength(1);
    expect(playbackId).toMatch(/^pb-/);
  });

  it('[TC-IX2-FE-013] a new playback interrupts the previous one, so interviewer audio never overlaps', async () => {
    const { controller, media, events } = makeController();
    const first = controller.play({ kind: 'reminder', resolve: urlAudio, fallbackText: 'R', language: 'en-IN' });
    await flush();
    media.fire('playing');
    const second = controller.play({ kind: 'question', resolve: urlAudio, fallbackText: 'Q', language: 'en-IN' });
    await expect(first.done).resolves.toBe('interrupted');
    expect(events.find((e) => e.type === 'audio:interrupted')?.playbackId).toBe(first.playbackId);
    expect(media.pause).toHaveBeenCalled();
    await flush();
    media.fire('playing');
    expect(events.filter((e) => e.type === 'audio:playing').map((e) => e.playbackId)).toEqual([first.playbackId, second.playbackId]);
  });

  it('[TC-IX2-FE-014] audio failure falls back to the browser voice, then to text only — never a dead end', async () => {
    const { controller, media, speech, types } = makeController();
    const p = controller.play({ kind: 'question', resolve: urlAudio, fallbackText: 'Q?', language: 'en-IN' });
    await flush();
    media.fire('error');
    expect(speech.spoken).toEqual(['Question one?']);
    speech.handlers?.onStart?.();
    speech.handlers?.onError?.('synthesis-failed');
    await expect(p.done).resolves.toBe('text_only');
    expect(types()).toEqual(['audio:loading', 'audio:error', 'audio:playing', 'audio:error', 'audio:ended']);
    // No speech engine at all: text only immediately.
    const bare = makeController({ speechAvailable: false });
    const q = bare.controller.play({ kind: 'question', resolve: () => Promise.resolve({ source: 'browser_fallback', language: 'en-IN', text: 'Q?' }), fallbackText: 'Q?', language: 'en-IN' });
    await expect(q.done).resolves.toBe('text_only');
  });

  it('[TC-IX2-FE-015] autoplay blocked keeps the playback pending until the candidate taps; skipping continues with text', async () => {
    const { controller, media, events } = makeController();
    media.playImpl = () => Promise.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }));
    const p = controller.play({ kind: 'question', resolve: urlAudio, fallbackText: 'Q', language: 'en-IN' });
    await flush();
    await flush();
    expect(events.at(-1)).toMatchObject({ type: 'audio:paused', reason: 'autoplay_blocked' });
    expect(controller.isBlocked).toBe(true);
    media.playImpl = () => Promise.resolve();
    expect(controller.resumeBlocked()).toBe(true);
    media.fire('playing');
    media.fire('ended');
    await expect(p.done).resolves.toBe('ended');

    const other = makeController();
    other.media.playImpl = () => Promise.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }));
    const q = other.controller.play({ kind: 'question', resolve: urlAudio, fallbackText: 'Q', language: 'en-IN' });
    await flush();
    await flush();
    other.controller.skipBlocked();
    await expect(q.done).resolves.toBe('text_only');
  });

  it('[TC-IX2-FE-016] buffering that never recovers counts as a failure and falls back to the browser voice', async () => {
    const { controller, media, speech, timers } = makeController();
    controller.play({ kind: 'question', resolve: urlAudio, fallbackText: 'Q', language: 'en-IN' });
    await flush();
    media.fire('playing');
    media.fire('waiting');
    timers.at(-1)!.fn();
    expect(speech.spoken).toEqual(['Question one?']);
  });
});

describe('microphone session', () => {
  const stream = () => {
    const track = { stop: vi.fn() };
    return { track, stream: { getTracks: () => [track] } as unknown as MediaStream };
  };
  const deps = (getUserMedia: () => Promise<MediaStream>) => ({
    mediaDevices: { getUserMedia: vi.fn(getUserMedia) },
    AudioContextCtor: null,
    now: () => 0,
    setInterval: () => 1,
    clearInterval: () => undefined,
  });

  it('[TC-IX2-FE-017] one getUserMedia request (with echo cancellation) shared by concurrent callers; release stops every track', async () => {
    const s = stream();
    const d = deps(() => Promise.resolve(s.stream));
    const mic = new MicSession(d);
    const [a, b] = await Promise.all([mic.acquire(), mic.acquire()]);
    expect([a, b]).toEqual(['granted', 'granted']);
    expect(d.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
    expect(d.mediaDevices.getUserMedia).toHaveBeenCalledWith({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    expect(openMicStreamCount()).toBe(1);
    mic.release();
    expect(s.track.stop).toHaveBeenCalled();
    expect(openMicStreamCount()).toBe(0);
  });

  it('[TC-IX2-FE-018] permission denied and no device are reported; a session released while the prompt is open stops the late stream', async () => {
    const denied = new MicSession(deps(() => Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' }))));
    await expect(denied.acquire()).resolves.toBe('denied');
    const missing = new MicSession(deps(() => Promise.reject(Object.assign(new Error('no'), { name: 'NotFoundError' }))));
    await expect(missing.acquire()).resolves.toBe('unavailable');
    const none = new MicSession({ ...deps(() => Promise.reject(new Error('x'))), mediaDevices: null });
    await expect(none.acquire()).resolves.toBe('unavailable');

    let resolveStream: (s: MediaStream) => void = () => undefined;
    const s = stream();
    const late = new MicSession(deps(() => new Promise<MediaStream>((r) => (resolveStream = r))));
    const pending = late.acquire();
    late.release();
    resolveStream(s.stream);
    await pending;
    expect(s.track.stop).toHaveBeenCalled();
    expect(openMicStreamCount()).toBe(0);
  });
});
