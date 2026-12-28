import type { MicStatus } from './conversationMachine';

/**
 * Interview Experience 2.0 — the single microphone session of the interview
 * room, plus a small energy-based voice-activity detector (VAD).
 *
 * - `acquire()` asks for the microphone ONCE (getUserMedia with
 *   echoCancellation + noiseSuppression + autoGainControl); concurrent calls
 *   share the same request, and a session released while the request is still
 *   pending stops the tracks as soon as they arrive. `release()` stops every
 *   track and closes the AudioContext (exit, completion, unmount).
 * - The VAD calibrates a noise floor from the first ~600 ms, adapts it slowly
 *   while nobody speaks, and reports speech only after the level stays above
 *   the threshold for a sustained window. While interviewer audio is playing
 *   (and briefly after it, for room echo) it uses a much stricter threshold
 *   and a longer window, so only a genuine candidate voice can interrupt a
 *   reminder — the interviewer's own voice leaking into the mic does not.
 * Speech recognition itself is owned by useSpeechInterview; this module never
 * produces transcript text.
 */

export interface VadConfig {
  frameMs: number;
  calibrationMs: number;
  minFloor: number;
  speechRatio: number;
  speechMargin: number;
  strictRatio: number;
  strictMargin: number;
  sustainMs: number;
  strictSustainMs: number;
  releaseMs: number;
  echoGuardMs: number;
}

export const DEFAULT_VAD_CONFIG: VadConfig = {
  frameMs: 50,
  calibrationMs: 600,
  minFloor: 0.004,
  speechRatio: 2.8,
  speechMargin: 0.008,
  strictRatio: 5,
  strictMargin: 0.02,
  sustainMs: 200,
  strictSustainMs: 400,
  releaseMs: 600,
  echoGuardMs: 400,
};

export interface VadState {
  floor: number | null;
  calibration: number[];
  calibratedMs: number;
  aboveMs: number;
  belowMs: number;
  speaking: boolean;
}

export type VadEvent = 'start' | 'activity' | 'end' | null;

export function createVadState(): VadState {
  return { floor: null, calibration: [], calibratedMs: 0, aboveMs: 0, belowMs: 0, speaking: false };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

export function vadThreshold(floor: number, strict: boolean, cfg: VadConfig = DEFAULT_VAD_CONFIG): number {
  return strict ? Math.max(floor * cfg.strictRatio, floor + cfg.strictMargin) : Math.max(floor * cfg.speechRatio, floor + cfg.speechMargin);
}

/**
 * One analysis frame. `strict` is true while interviewer audio plays (or
 * within the echo guard after it). Pure: returns the next state and at most
 * one event.
 */
export function vadStep(state: VadState, rms: number, strict: boolean, cfg: VadConfig = DEFAULT_VAD_CONFIG): { state: VadState; event: VadEvent } {
  if (state.floor == null) {
    const calibration = [...state.calibration, rms];
    const calibratedMs = state.calibratedMs + cfg.frameMs;
    if (calibratedMs < cfg.calibrationMs) return { state: { ...state, calibration, calibratedMs }, event: null };
    return { state: { ...state, calibration: [], calibratedMs, floor: Math.max(cfg.minFloor, median(calibration)) }, event: null };
  }
  const threshold = vadThreshold(state.floor, strict, cfg);
  if (rms >= threshold) {
    const aboveMs = state.aboveMs + cfg.frameMs;
    if (!state.speaking && aboveMs >= (strict ? cfg.strictSustainMs : cfg.sustainMs)) {
      return { state: { ...state, aboveMs, belowMs: 0, speaking: true }, event: 'start' };
    }
    return { state: { ...state, aboveMs, belowMs: 0 }, event: state.speaking ? 'activity' : null };
  }
  const belowMs = state.belowMs + cfg.frameMs;
  // Adapt the floor slowly to the room while nobody (candidate or interviewer) is speaking.
  const floor = !state.speaking && !strict ? Math.max(cfg.minFloor, state.floor * 0.97 + rms * 0.03) : state.floor;
  if (state.speaking && belowMs >= cfg.releaseMs) {
    return { state: { ...state, floor, aboveMs: 0, belowMs, speaking: false }, event: 'end' };
  }
  return { state: { ...state, floor, aboveMs: state.speaking ? state.aboveMs : 0, belowMs }, event: null };
}

export interface MicSessionDeps {
  mediaDevices?: Pick<MediaDevices, 'getUserMedia'> | null;
  AudioContextCtor?: (new () => AudioContext) | null;
  now: () => number;
  setInterval: (fn: () => void, ms: number) => number;
  clearInterval: (id: number) => void;
  vad?: VadConfig;
}

export function defaultMicSessionDeps(): MicSessionDeps {
  const w = typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>) : {};
  const Ctor = (w.AudioContext || w.webkitAudioContext) as (new () => AudioContext) | undefined;
  return {
    mediaDevices: typeof navigator !== 'undefined' && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function' ? navigator.mediaDevices : null,
    AudioContextCtor: Ctor ?? null,
    now: () => Date.now(),
    setInterval: (fn, ms) => window.setInterval(fn, ms),
    clearInterval: (id) => window.clearInterval(id),
  };
}

export type SpeechListener = (event: 'start' | 'activity' | 'end', at: number) => void;

/** Count of currently open microphone streams across the page (diagnostics and tests). */
let openStreams = 0;
export function openMicStreamCount(): number {
  return openStreams;
}

export class MicSession {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private pending: Promise<MicStatus> | null = null;
  private released = false;
  private timer: number | null = null;
  private vadState: VadState = createVadState();
  private interviewerSpeaking = false;
  private echoGuardUntil = 0;
  private lastActivityEmit = 0;
  private listener: SpeechListener | null = null;
  status: MicStatus = 'unknown';
  /** False when the mic works but no AudioContext exists (recognition still works; only the VAD is missing). */
  vadAvailable = false;

  constructor(private readonly deps: MicSessionDeps) {}

  onSpeech(listener: SpeechListener | null) {
    this.listener = listener;
  }

  setInterviewerSpeaking(speaking: boolean) {
    if (this.interviewerSpeaking && !speaking) {
      this.echoGuardUntil = this.deps.now() + (this.deps.vad ?? DEFAULT_VAD_CONFIG).echoGuardMs;
    }
    this.interviewerSpeaking = speaking;
  }

  acquire(): Promise<MicStatus> {
    if (this.released) return Promise.resolve(this.status);
    if (this.stream) return Promise.resolve('granted');
    if (this.pending) return this.pending;
    const md = this.deps.mediaDevices;
    if (!md) {
      this.status = 'unavailable';
      return Promise.resolve(this.status);
    }
    this.status = 'requesting';
    this.pending = md
      .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
      .then((stream) => {
        if (this.released) {
          stream.getTracks().forEach((t) => t.stop());
          return this.status;
        }
        this.stream = stream;
        openStreams += 1;
        this.status = 'granted';
        this.startVad(stream);
        return this.status;
      })
      .catch((err: { name?: string }) => {
        const name = err?.name;
        this.status = name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError' ? 'denied' : 'unavailable';
        return this.status;
      })
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }

  release() {
    this.released = true;
    if (this.timer != null) this.deps.clearInterval(this.timer);
    this.timer = null;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
      openStreams = Math.max(0, openStreams - 1);
    }
    if (this.context) {
      void this.context.close().catch(() => undefined);
      this.context = null;
    }
    this.listener = null;
  }

  get isReleased() {
    return this.released;
  }

  private startVad(stream: MediaStream) {
    const Ctor = this.deps.AudioContextCtor;
    if (!Ctor) return;
    try {
      const context = new Ctor();
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      this.context = context;
      this.vadAvailable = true;
      const buffer = new Float32Array(analyser.fftSize);
      const cfg = this.deps.vad ?? DEFAULT_VAD_CONFIG;
      // setInterval, not requestAnimationFrame: rAF stops in background tabs.
      this.timer = this.deps.setInterval(() => {
        analyser.getFloatTimeDomainData(buffer);
        let sum = 0;
        for (let i = 0; i < buffer.length; i += 1) sum += buffer[i] * buffer[i];
        this.frame(Math.sqrt(sum / buffer.length), cfg);
      }, cfg.frameMs);
    } catch {
      this.vadAvailable = false;
    }
  }

  /** One analysis frame (public for tests that feed levels directly). */
  frame(rms: number, cfg: VadConfig = this.deps.vad ?? DEFAULT_VAD_CONFIG) {
    const now = this.deps.now();
    const strict = this.interviewerSpeaking || now < this.echoGuardUntil;
    const { state, event } = vadStep(this.vadState, rms, strict, cfg);
    this.vadState = state;
    if (!event || !this.listener) return;
    if (event === 'activity') {
      if (now - this.lastActivityEmit < 250) return;
      this.lastActivityEmit = now;
    }
    this.listener(event, now);
  }
}
