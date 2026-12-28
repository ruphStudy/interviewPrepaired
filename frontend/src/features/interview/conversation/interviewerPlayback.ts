import type { ResolvedInterviewAudio } from '../../../types/interviewConversation';
import type { AudioEventType, PlaybackKind } from './conversationMachine';

/**
 * Interview Experience 2.0 — the ONE interviewer-audio controller (brief §3).
 *
 * - Plays through a single reused HTMLAudioElement; the emergency fallback is
 *   the browser voice (speechSynthesis), and the last resort is text only
 *   (the text is always on screen anyway). Never a dead end.
 * - A new `play()` interrupts the previous playback first, so two interviewer
 *   utterances can never overlap.
 * - Emits `audio:loading | playing | waiting | paused | ended | error |
 *   interrupted`, each with its `playbackId`. `audio:playing` is emitted only on
 *   the media element's REAL `playing` event (or the speech engine's real
 *   `start`), never on a timer. Every playback ends with exactly one
 *   `audio:ended` or `audio:interrupted`.
 * - Autoplay rejection (NotAllowedError) keeps the playback pending as
 *   `audio:paused` with reason `autoplay_blocked`; `resumeBlocked()` (call it
 *   from a click handler) retries, `skipBlocked()` continues with text only.
 * - Buffering that does not recover within `stallTimeoutMs` counts as an
 *   error and falls back to the browser voice.
 */

export interface PlaybackEvent {
  type: AudioEventType;
  playbackId: string;
  kind: PlaybackKind;
  source?: 'audio' | 'speech' | 'text';
  reason?: string;
}

export type PlaybackOutcome = 'ended' | 'interrupted' | 'text_only';

export interface PlaybackRequest {
  kind: PlaybackKind;
  /** Resolves the audio (server url or browser_fallback). Must not throw; a throw is treated as browser_fallback. */
  resolve: () => Promise<ResolvedInterviewAudio>;
  /** Spoken by the fallback when the resolved text is empty. */
  fallbackText: string;
  language: string;
}

export interface SpeechFallback {
  available: () => boolean;
  speak: (text: string, language: string, handlers: { onStart?: () => void; onEnd?: () => void; onError?: (code: string) => void }) => () => void;
}

export interface MediaElementLike {
  src: string;
  preload: string;
  readonly ended: boolean;
  play: () => Promise<void> | void;
  pause: () => void;
  removeAttribute: (name: string) => void;
  load?: () => void;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
}

export interface PlaybackControllerDeps {
  createAudio: () => MediaElementLike;
  speech: SpeechFallback;
  setTimeout: (fn: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
  stallTimeoutMs?: number;
}

interface CurrentPlayback {
  id: string;
  kind: PlaybackKind;
  language: string;
  text: string;
  blocked: boolean;
  settle: (outcome: PlaybackOutcome) => void;
  cleanups: Array<() => void>;
}

export const DEFAULT_STALL_TIMEOUT_MS = 12000;

export class InterviewerPlaybackController {
  private audio: MediaElementLike | null = null;
  private current: CurrentPlayback | null = null;
  private listeners = new Set<(event: PlaybackEvent) => void>();
  private seq = 0;
  private disposed = false;

  constructor(private readonly deps: PlaybackControllerDeps) {}

  subscribe(listener: (event: PlaybackEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get currentPlaybackId(): string | null {
    return this.current?.id ?? null;
  }

  get isBlocked(): boolean {
    return !!this.current?.blocked;
  }

  play(request: PlaybackRequest): { playbackId: string; done: Promise<PlaybackOutcome> } {
    if (this.current) this.stopCurrent('interrupted');
    const id = `pb-${++this.seq}`;
    let settle: (outcome: PlaybackOutcome) => void = () => undefined;
    const done = new Promise<PlaybackOutcome>((resolve) => {
      settle = resolve;
    });
    if (this.disposed) {
      settle('interrupted');
      return { playbackId: id, done };
    }
    const cur: CurrentPlayback = { id, kind: request.kind, language: request.language, text: request.fallbackText, blocked: false, settle, cleanups: [] };
    this.current = cur;
    this.emit(cur, 'audio:loading');
    void this.start(cur, request);
    return { playbackId: id, done };
  }

  /** Stops the given (or current) playback; emits audio:interrupted. */
  interrupt(playbackId?: string): void {
    if (!this.current) return;
    if (playbackId && this.current.id !== playbackId) return;
    this.stopCurrent('interrupted');
  }

  /** Retry a playback the browser blocked from autoplaying. Call from a user gesture. */
  resumeBlocked(): boolean {
    const cur = this.current;
    if (!cur || !cur.blocked || !this.audio) return false;
    cur.blocked = false;
    this.startMedia(cur);
    return true;
  }

  /** Give up on a blocked playback and continue with the text on screen. */
  skipBlocked(): void {
    const cur = this.current;
    if (!cur || !cur.blocked) return;
    this.finish(cur, 'text_only', 'skipped');
  }

  dispose(): void {
    this.disposed = true;
    if (this.current) this.stopCurrent('interrupted');
    if (this.audio) {
      this.audio.removeAttribute('src');
      this.audio.load?.();
    }
    this.audio = null;
    this.listeners.clear();
  }

  // -------------------------------------------------------------------------

  private emit(cur: CurrentPlayback, type: AudioEventType, extra: Partial<PlaybackEvent> = {}) {
    const event: PlaybackEvent = { type, playbackId: cur.id, kind: cur.kind, ...extra };
    for (const l of Array.from(this.listeners)) {
      try {
        l(event);
      } catch {
        // A listener must never break playback.
      }
    }
  }

  private isCurrent(cur: CurrentPlayback) {
    return this.current === cur && !this.disposed;
  }

  private async start(cur: CurrentPlayback, request: PlaybackRequest) {
    let resolved: ResolvedInterviewAudio;
    try {
      resolved = await request.resolve();
    } catch {
      resolved = { source: 'browser_fallback', language: request.language, text: request.fallbackText, reason: 'resolve_failed' };
    }
    if (!this.isCurrent(cur)) return;
    cur.text = resolved.text || request.fallbackText;
    if (resolved.url && resolved.source !== 'browser_fallback') {
      this.playUrl(cur, resolved.url);
    } else {
      this.playSpeech(cur, resolved.reason ?? 'browser_fallback');
    }
  }

  private ensureAudio(): MediaElementLike {
    if (!this.audio) {
      this.audio = this.deps.createAudio();
      this.audio.preload = 'auto';
    }
    return this.audio;
  }

  private armStallTimer(cur: CurrentPlayback) {
    const ms = this.deps.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;
    const timer = this.deps.setTimeout(() => {
      if (!this.isCurrent(cur) || cur.blocked) return;
      this.mediaFailed(cur, 'stalled');
    }, ms);
    const clear = () => this.deps.clearTimeout(timer);
    cur.cleanups.push(clear);
    return clear;
  }

  private playUrl(cur: CurrentPlayback, url: string) {
    const audio = this.ensureAudio();
    let clearStall = this.armStallTimer(cur);
    const on = (type: string, fn: () => void) => {
      audio.addEventListener(type, fn);
      cur.cleanups.push(() => audio.removeEventListener(type, fn));
    };
    on('playing', () => {
      if (!this.isCurrent(cur)) return;
      clearStall();
      this.emit(cur, 'audio:playing', { source: 'audio' });
    });
    on('waiting', () => {
      if (!this.isCurrent(cur)) return;
      this.emit(cur, 'audio:waiting', { source: 'audio' });
      clearStall();
      clearStall = this.armStallTimer(cur);
    });
    on('pause', () => {
      if (!this.isCurrent(cur) || audio.ended || cur.blocked) return;
      this.emit(cur, 'audio:paused', { source: 'audio' });
    });
    on('ended', () => {
      if (!this.isCurrent(cur)) return;
      this.finish(cur, 'ended');
    });
    on('error', () => {
      if (!this.isCurrent(cur)) return;
      this.mediaFailed(cur, 'media_error');
    });
    audio.src = url;
    this.startMedia(cur);
  }

  private startMedia(cur: CurrentPlayback) {
    const audio = this.audio;
    if (!audio) return;
    let result: Promise<void> | void;
    try {
      result = audio.play();
    } catch (err) {
      this.playRejected(cur, err);
      return;
    }
    if (result && typeof (result as Promise<void>).catch === 'function') {
      (result as Promise<void>).catch((err) => this.playRejected(cur, err));
    }
  }

  private playRejected(cur: CurrentPlayback, err: unknown) {
    if (!this.isCurrent(cur)) return;
    const name = (err as { name?: string } | null)?.name;
    if (name === 'AbortError') return; // superseded by our own pause/src change
    if (name === 'NotAllowedError') {
      cur.blocked = true;
      this.emit(cur, 'audio:paused', { source: 'audio', reason: 'autoplay_blocked' });
      return;
    }
    this.mediaFailed(cur, name ? `play_${name}` : 'play_failed');
  }

  private mediaFailed(cur: CurrentPlayback, reason: string) {
    this.emit(cur, 'audio:error', { source: 'audio', reason });
    this.detachMedia(cur);
    this.playSpeech(cur, reason);
  }

  private detachMedia(cur: CurrentPlayback) {
    for (const c of cur.cleanups.splice(0)) c();
    if (this.audio) {
      try {
        this.audio.pause();
      } catch {
        // Already stopped.
      }
    }
  }

  private playSpeech(cur: CurrentPlayback, reason: string) {
    if (!this.isCurrent(cur)) return;
    const speech = this.deps.speech;
    if (!cur.text || !speech.available()) {
      this.emit(cur, 'audio:error', { source: 'speech', reason: cur.text ? 'speech_unavailable' : 'no_text' });
      this.finish(cur, 'text_only', 'text_only');
      return;
    }
    const cancel = speech.speak(cur.text, cur.language, {
      onStart: () => {
        if (this.isCurrent(cur)) this.emit(cur, 'audio:playing', { source: 'speech', reason });
      },
      onEnd: () => {
        if (this.isCurrent(cur)) this.finish(cur, 'ended');
      },
      onError: (code) => {
        if (!this.isCurrent(cur)) return;
        this.emit(cur, 'audio:error', { source: 'speech', reason: code });
        this.finish(cur, 'text_only', 'text_only');
      },
    });
    cur.cleanups.push(cancel);
  }

  private stopCurrent(outcome: 'interrupted') {
    const cur = this.current;
    if (!cur) return;
    this.finish(cur, outcome);
  }

  private finish(cur: CurrentPlayback, outcome: PlaybackOutcome, reason?: string) {
    if (this.current !== cur) return;
    this.current = null;
    this.detachMedia(cur);
    this.emit(cur, outcome === 'interrupted' ? 'audio:interrupted' : 'audio:ended', reason ? { reason } : {});
    cur.settle(outcome);
  }
}
