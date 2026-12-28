/**
 * Interview Experience 2.0 — the turn-taking state machine of the
 * conversational interview room. PURE: no timers, no Date.now(), no browser
 * APIs. Time enters only through the `now` carried by events (TICK, SPEECH,
 * AUDIO ...), so every transition is reproducible in a unit test.
 *
 * Phases (brief names in brackets):
 *   idle -> greeting [greeting] -> asking [asking] -> listening [listening]
 *   listening --thinkingGraceMs without speech--> prompting [prompting: a reminder plays]
 *   prompting --reminder audio ended--> silence [silence: waiting again, next reminder armed]
 *   listening|silence --speech--> candidateSpeaking --pause--> candidateThinking [thinking pause]
 *   candidateThinking --autoSubmit && enough speech && long silence--> autoSubmitCountdown --> submitting [evaluation]
 *   submitting --> nextQuestion --> asking ... --> closing --> completed [completion]
 *   manual    : waiting for the candidate's own Start Answer / typed answer
 *   paused    : tab hidden while waiting; clocks restart on resume (nothing fires while hidden)
 *   exited    : terminal; every later event is ignored
 *   error     : submit failed or similar; the manual controls take over
 *
 * Staleness: interviewer audio events carry the `playbackId` of the playback
 * they belong to, and turn-scoped events (QUESTION_DONE, SPEECH, SUBMIT_*)
 * carry the `turnId` they were produced for. An event whose id is not the
 * current one returns the SAME state object (a no-op).
 *
 * Safety rules enforced here (not by convention):
 *  - nothing is ever submitted automatically unless settings.autoSubmit and at
 *    least minSpeechMsForAutoSubmit of speech was heard and the candidate has
 *    been silent for autoSubmitSilenceMs, after a visible countdown;
 *  - a pause after speech only ever sets `maybeFinished` (a UI hint);
 *  - speech heard while interviewer audio is playing is ignored unless it is
 *    flagged `genuine` (a strict detector) and the audio is a reminder (which
 *    it then interrupts); the question itself is never barged into;
 *  - at most one submission is in flight (`submitInFlight`).
 */

export type ConversationMode = 'conversational' | 'manual';

export type ConversationPhase =
  | 'idle'
  | 'greeting'
  | 'asking'
  | 'listening'
  | 'silence'
  | 'prompting'
  | 'candidateSpeaking'
  | 'candidateThinking'
  | 'autoSubmitCountdown'
  | 'submitting'
  | 'nextQuestion'
  | 'closing'
  | 'completed'
  | 'manual'
  | 'paused'
  | 'exited'
  | 'error';

export type PlaybackKind = 'greeting' | 'leadIn' | 'question' | 'reminder' | 'closing';

export type InterviewerAudioStatus = 'loading' | 'playing' | 'buffering' | 'paused' | 'blocked';

export type MicStatus = 'unknown' | 'requesting' | 'granted' | 'denied' | 'unavailable' | 'unsupported';

export type AudioEventType =
  | 'audio:loading'
  | 'audio:playing'
  | 'audio:waiting'
  | 'audio:paused'
  | 'audio:ended'
  | 'audio:error'
  | 'audio:interrupted';

export type ConversationNotice = 'mic_denied' | 'mic_unavailable' | 'recognition_unsupported' | null;

export interface ConversationTiming {
  autoListen: boolean;
  thinkingGraceMs: number;
  reminderDelaysMs: number[];
  maxReminders: number;
  endOfSpeechSilenceMs: number;
  autoSubmit: boolean;
  autoSubmitSilenceMs: number;
  minSpeechMsForAutoSubmit: number;
}

/** No speech pulse for this long ends a speech segment (covers recognition-only input with no VAD end event). */
export const SPEECH_HANGOVER_MS = 900;
/** Length of the visible "submitting in N s" countdown before an automatic submission. */
export const AUTO_SUBMIT_COUNTDOWN_MS = 3000;

export interface ActivePlayback {
  id: string;
  kind: PlaybackKind;
  status: InterviewerAudioStatus;
}

export interface ConversationState {
  phase: ConversationPhase;
  mode: ConversationMode;
  turnId: number;
  playback: ActivePlayback | null;
  /** Set when genuine speech should stop the playing reminder; the hook performs the interruption. */
  interruptPlaybackId: string | null;
  micStatus: MicStatus;
  notice: ConversationNotice;
  remindersPlayed: number;
  /** Start of the current silence (question end, reminder end, or end of the last speech segment). */
  silenceSince: number | null;
  /** Start of the current speech segment, or null while silent. */
  speechSince: number | null;
  lastSpeechAt: number | null;
  /** Speech accumulated in finished segments this turn. */
  speechMs: number;
  hasSpeech: boolean;
  /** UI hint only: the candidate paused for endOfSpeechSilenceMs after speaking. Never submits by itself. */
  maybeFinished: boolean;
  countdownEndsAt: number | null;
  /** Set by "I'm not finished" (cancel) or a rejected auto-submit; cleared by new speech. */
  autoSubmitHeld: boolean;
  submitInFlight: boolean;
  submitSource: 'manual' | 'typed' | 'auto' | null;
  /** True between an automatic countdown finishing and the hook handing the answer over. */
  pendingAutoSubmit: boolean;
  pausedFrom: ConversationPhase | null;
  /** The candidate chose manual controls this turn (typed answer / stopped listening): no automatic re-listen. */
  manualChosen: boolean;
}

export type ConversationEvent =
  | { type: 'START' }
  | { type: 'ASK'; turnId: number }
  | { type: 'PLAYBACK_STARTED'; playbackId: string; kind: PlaybackKind }
  | { type: 'AUDIO'; event: AudioEventType; playbackId: string; now: number; reason?: string }
  | { type: 'QUESTION_DONE'; turnId: number; now: number; canListen: boolean }
  | { type: 'MANUAL_LISTEN'; now: number }
  | { type: 'CAPTURE_LOST' }
  | { type: 'SPEECH'; turnId: number; now: number; genuine: boolean }
  | { type: 'SPEECH_END'; turnId: number; now: number }
  | { type: 'TICK'; now: number }
  | { type: 'CANCEL_AUTO_SUBMIT'; now: number }
  | { type: 'AUTO_SUBMIT_DISPATCHED' }
  | { type: 'SUBMIT'; source: 'manual' | 'typed' | 'auto' }
  | { type: 'SUBMIT_REJECTED'; now: number }
  | { type: 'SUBMIT_SETTLED'; ok: boolean }
  | { type: 'CLOSE' }
  | { type: 'CLOSED' }
  | { type: 'SET_MODE'; mode: ConversationMode; now: number; canListen: boolean }
  | { type: 'MIC_STATUS'; status: MicStatus; now?: number }
  | { type: 'NOTICE'; notice: ConversationNotice }
  | { type: 'PAUSE' }
  | { type: 'RESUME'; now: number }
  | { type: 'EXIT' }
  | { type: 'RESET' };

/** Phases in which the candidate's answer is being captured (mic open, automation possible). */
export const CAPTURE_PHASES: ReadonlySet<ConversationPhase> = new Set<ConversationPhase>([
  'listening',
  'silence',
  'prompting',
  'candidateSpeaking',
  'candidateThinking',
  'autoSubmitCountdown',
]);

/** Phases whose time-based transitions are driven by TICK. */
const TIMED_PHASES: ReadonlySet<ConversationPhase> = new Set<ConversationPhase>([
  'listening',
  'silence',
  'candidateSpeaking',
  'candidateThinking',
  'autoSubmitCountdown',
]);

const SPEECH_ACCEPTING: ReadonlySet<ConversationPhase> = new Set<ConversationPhase>([
  'listening',
  'silence',
  'candidateSpeaking',
  'candidateThinking',
  'autoSubmitCountdown',
]);

export function createInitialConversationState(mode: ConversationMode = 'conversational'): ConversationState {
  return {
    phase: 'idle',
    mode,
    turnId: 0,
    playback: null,
    interruptPlaybackId: null,
    micStatus: 'unknown',
    notice: null,
    remindersPlayed: 0,
    silenceSince: null,
    speechSince: null,
    lastSpeechAt: null,
    speechMs: 0,
    hasSpeech: false,
    maybeFinished: false,
    countdownEndsAt: null,
    autoSubmitHeld: false,
    submitInFlight: false,
    submitSource: null,
    pendingAutoSubmit: false,
    pausedFrom: null,
    manualChosen: false,
  };
}

function resetTurn(state: ConversationState): ConversationState {
  return {
    ...state,
    remindersPlayed: 0,
    silenceSince: null,
    speechSince: null,
    lastSpeechAt: null,
    speechMs: 0,
    hasSpeech: false,
    maybeFinished: false,
    countdownEndsAt: null,
    autoSubmitHeld: false,
    pendingAutoSubmit: false,
    interruptPlaybackId: null,
    manualChosen: false,
  };
}

/** Delay before reminder number `remindersPlayed` (0-based) may play, measured from the current silence start. */
export function reminderDelayFor(remindersPlayed: number, timing: ConversationTiming): number {
  if (remindersPlayed <= 0) return timing.thinkingGraceMs;
  const delays = timing.reminderDelaysMs.length > 0 ? timing.reminderDelaysMs : [timing.thinkingGraceMs];
  return delays[Math.min(remindersPlayed - 1, delays.length - 1)];
}

/** Silence after which the auto-submit countdown starts (so the submission itself happens at autoSubmitSilenceMs). */
export function countdownStartSilenceMs(timing: ConversationTiming): number {
  return Math.max(timing.endOfSpeechSilenceMs, timing.autoSubmitSilenceMs - AUTO_SUBMIT_COUNTDOWN_MS);
}

function closeSpeechSegment(state: ConversationState, endAt: number): ConversationState {
  const segment = state.speechSince != null ? Math.max(0, endAt - state.speechSince) : 0;
  return {
    ...state,
    phase: 'candidateThinking',
    speechMs: state.speechMs + segment,
    speechSince: null,
    silenceSince: endAt,
    maybeFinished: false,
  };
}

export function conversationReducer(
  state: ConversationState,
  event: ConversationEvent,
  timing: ConversationTiming
): ConversationState {
  if (state.phase === 'exited' && event.type !== 'RESET') return state;

  switch (event.type) {
    case 'START': {
      if (state.phase !== 'idle') return state;
      return { ...state, phase: 'greeting' };
    }

    case 'ASK': {
      if (state.phase === 'completed' || state.phase === 'closing') return state;
      return { ...resetTurn(state), phase: 'asking', turnId: event.turnId, submitInFlight: false, submitSource: null };
    }

    case 'PLAYBACK_STARTED': {
      return { ...state, playback: { id: event.playbackId, kind: event.kind, status: 'loading' } };
    }

    case 'AUDIO': {
      const playback = state.playback;
      if (!playback || playback.id !== event.playbackId) return state; // stale playback
      switch (event.event) {
        case 'audio:loading':
          return { ...state, playback: { ...playback, status: 'loading' } };
        case 'audio:playing':
          return { ...state, playback: { ...playback, status: 'playing' } };
        case 'audio:waiting':
          return { ...state, playback: { ...playback, status: 'buffering' } };
        case 'audio:paused':
          return {
            ...state,
            playback: { ...playback, status: event.reason === 'autoplay_blocked' ? 'blocked' : 'paused' },
          };
        case 'audio:error':
          // The controller falls back (browser voice, then text only) under the SAME playbackId; not terminal.
          return { ...state, playback: { ...playback, status: 'loading' } };
        case 'audio:ended':
        case 'audio:interrupted': {
          const next: ConversationState = {
            ...state,
            playback: null,
            interruptPlaybackId: state.interruptPlaybackId === playback.id ? null : state.interruptPlaybackId,
          };
          if (playback.kind === 'reminder' && state.phase === 'prompting') {
            return { ...next, phase: 'silence', silenceSince: event.now };
          }
          return next;
        }
        default:
          return state;
      }
    }

    case 'QUESTION_DONE': {
      if (state.phase !== 'asking' || event.turnId !== state.turnId) return state;
      if (state.mode === 'conversational' && event.canListen) {
        return { ...state, phase: 'listening', silenceSince: event.now };
      }
      return { ...state, phase: 'manual' };
    }

    case 'MANUAL_LISTEN': {
      if (!(state.phase === 'manual' || state.phase === 'error' || state.phase === 'listening' || state.phase === 'silence')) {
        return state;
      }
      return { ...resetTurn(state), phase: 'listening', silenceSince: event.now, submitInFlight: false, submitSource: null };
    }

    case 'CAPTURE_LOST': {
      // Recognition stopped for good (error, "type instead", empty stop): the manual controls take over.
      if (!CAPTURE_PHASES.has(state.phase)) return state;
      return {
        ...state,
        phase: 'manual',
        manualChosen: true,
        countdownEndsAt: null,
        interruptPlaybackId: state.phase === 'prompting' && state.playback ? state.playback.id : state.interruptPlaybackId,
      };
    }

    case 'SPEECH': {
      if (event.turnId !== state.turnId) return state;
      if (state.phase === 'prompting') {
        // Only a genuine (strictly detected) voice may cut a reminder short.
        if (!event.genuine || !state.playback || state.playback.kind !== 'reminder') return state;
        return {
          ...state,
          phase: 'candidateSpeaking',
          interruptPlaybackId: state.playback.id,
          speechSince: event.now,
          lastSpeechAt: event.now,
          hasSpeech: true,
          maybeFinished: false,
          countdownEndsAt: null,
          autoSubmitHeld: false,
        };
      }
      if (!SPEECH_ACCEPTING.has(state.phase)) return state;
      if (state.playback && state.playback.status !== 'blocked') return state; // interviewer audio audible: never the answer
      return {
        ...state,
        phase: 'candidateSpeaking',
        speechSince: state.phase === 'candidateSpeaking' && state.speechSince != null ? state.speechSince : event.now,
        lastSpeechAt: event.now,
        hasSpeech: true,
        maybeFinished: false,
        countdownEndsAt: null,
        autoSubmitHeld: false,
      };
    }

    case 'SPEECH_END': {
      if (event.turnId !== state.turnId || state.phase !== 'candidateSpeaking') return state;
      return closeSpeechSegment(state, state.lastSpeechAt ?? event.now);
    }

    case 'TICK': {
      if (!TIMED_PHASES.has(state.phase)) return state;
      if (state.mode === 'manual') {
        // Manual mode keeps the classic behaviour: no reminders, no hints, no automatic submission.
        if (state.phase === 'candidateSpeaking' && state.lastSpeechAt != null && event.now - state.lastSpeechAt >= SPEECH_HANGOVER_MS) {
          return closeSpeechSegment(state, state.lastSpeechAt);
        }
        return state;
      }
      const now = event.now;
      switch (state.phase) {
        case 'listening':
        case 'silence': {
          if (state.silenceSince == null) return { ...state, silenceSince: now };
          if (state.remindersPlayed >= timing.maxReminders) return state;
          if (now - state.silenceSince < reminderDelayFor(state.remindersPlayed, timing)) return state;
          return { ...state, phase: 'prompting', remindersPlayed: state.remindersPlayed + 1 };
        }
        case 'candidateSpeaking': {
          if (state.lastSpeechAt == null || now - state.lastSpeechAt < SPEECH_HANGOVER_MS) return state;
          return closeSpeechSegment(state, state.lastSpeechAt);
        }
        case 'candidateThinking': {
          const silenceMs = state.silenceSince == null ? 0 : now - state.silenceSince;
          const maybeFinished = silenceMs >= timing.endOfSpeechSilenceMs;
          const autoEligible =
            timing.autoSubmit &&
            !state.autoSubmitHeld &&
            !state.submitInFlight &&
            state.speechMs >= timing.minSpeechMsForAutoSubmit &&
            silenceMs >= countdownStartSilenceMs(timing);
          if (autoEligible) {
            const remaining = Math.max(0, timing.autoSubmitSilenceMs - silenceMs);
            return { ...state, phase: 'autoSubmitCountdown', maybeFinished: true, countdownEndsAt: now + Math.min(remaining, AUTO_SUBMIT_COUNTDOWN_MS) };
          }
          if (maybeFinished === state.maybeFinished) return state;
          return { ...state, maybeFinished };
        }
        case 'autoSubmitCountdown': {
          if (!timing.autoSubmit) {
            return { ...state, phase: 'candidateThinking', countdownEndsAt: null, autoSubmitHeld: true };
          }
          if (state.countdownEndsAt == null || now < state.countdownEndsAt) return state;
          if (state.submitInFlight) return state;
          return {
            ...state,
            phase: 'submitting',
            countdownEndsAt: null,
            submitInFlight: true,
            submitSource: 'auto',
            pendingAutoSubmit: true,
          };
        }
        default:
          return state;
      }
    }

    case 'CANCEL_AUTO_SUBMIT': {
      if (state.phase !== 'autoSubmitCountdown') return state;
      return { ...state, phase: 'candidateThinking', countdownEndsAt: null, autoSubmitHeld: true, silenceSince: event.now, maybeFinished: false };
    }

    case 'AUTO_SUBMIT_DISPATCHED': {
      if (!state.pendingAutoSubmit) return state;
      return { ...state, pendingAutoSubmit: false };
    }

    case 'SUBMIT': {
      if (state.submitInFlight) return state; // duplicate submission: idempotent no-op
      if (state.phase === 'completed' || state.phase === 'closing' || state.phase === 'idle' || state.phase === 'greeting') return state;
      return { ...state, phase: 'submitting', submitInFlight: true, submitSource: event.source, countdownEndsAt: null, pendingAutoSubmit: false };
    }

    case 'SUBMIT_REJECTED': {
      if (!state.submitInFlight) return state;
      if (state.submitSource === 'auto') {
        return { ...state, phase: 'candidateThinking', submitInFlight: false, submitSource: null, pendingAutoSubmit: false, autoSubmitHeld: true, silenceSince: event.now };
      }
      return { ...state, phase: 'manual', submitInFlight: false, submitSource: null, pendingAutoSubmit: false };
    }

    case 'SUBMIT_SETTLED': {
      if (!state.submitInFlight) return state;
      return { ...state, submitInFlight: false, pendingAutoSubmit: false, phase: event.ok ? 'nextQuestion' : 'error' };
    }

    case 'CLOSE': {
      return { ...resetTurn(state), phase: 'closing', submitInFlight: false };
    }

    case 'CLOSED': {
      if (state.phase !== 'closing') return state;
      return { ...state, phase: 'completed' };
    }

    case 'SET_MODE': {
      if (event.mode === state.mode) return state;
      const next = { ...state, mode: event.mode };
      if (event.mode === 'manual') {
        if (state.phase === 'listening' || state.phase === 'silence' || state.phase === 'prompting') {
          return {
            ...next,
            phase: 'manual',
            interruptPlaybackId: state.phase === 'prompting' && state.playback ? state.playback.id : state.interruptPlaybackId,
          };
        }
        if (state.phase === 'autoSubmitCountdown') return { ...next, phase: 'candidateThinking', countdownEndsAt: null };
        return next;
      }
      if (state.phase === 'manual' && event.canListen) {
        return { ...resetTurn(next), phase: 'listening', silenceSince: event.now };
      }
      return next;
    }

    case 'MIC_STATUS': {
      if (event.status === state.micStatus) return state;
      const next = { ...state, micStatus: event.status };
      const lost = event.status === 'denied' || event.status === 'unavailable' || event.status === 'unsupported';
      if (lost && (state.phase === 'listening' || state.phase === 'silence') && !state.hasSpeech) {
        return { ...next, phase: 'manual' };
      }
      // The permission prompt was answered only after the question ended: start listening now.
      if (
        event.status === 'granted' &&
        state.phase === 'manual' &&
        state.mode === 'conversational' &&
        timing.autoListen &&
        !state.submitInFlight &&
        !state.manualChosen &&
        event.now != null
      ) {
        return { ...resetTurn(next), phase: 'listening', silenceSince: event.now };
      }
      return next;
    }

    case 'NOTICE': {
      if (event.notice === state.notice) return state;
      return { ...state, notice: event.notice };
    }

    case 'PAUSE': {
      if (!(state.phase === 'listening' || state.phase === 'silence' || state.phase === 'candidateThinking' || state.phase === 'autoSubmitCountdown')) {
        return state;
      }
      return { ...state, phase: 'paused', pausedFrom: state.phase, countdownEndsAt: null };
    }

    case 'RESUME': {
      if (state.phase !== 'paused' || !state.pausedFrom) return state;
      const resumed = state.pausedFrom === 'autoSubmitCountdown' ? 'candidateThinking' : state.pausedFrom;
      // Time spent hidden never counts: the silence clock restarts.
      return { ...state, phase: resumed, pausedFrom: null, silenceSince: event.now, maybeFinished: false };
    }

    case 'EXIT': {
      return { ...state, phase: 'exited', countdownEndsAt: null, pendingAutoSubmit: false };
    }

    case 'RESET': {
      return createInitialConversationState(state.mode);
    }

    default:
      return state;
  }
}

/** True while interviewer audio is (or is about to be) audible. */
export function isInterviewerAudioActive(state: ConversationState): boolean {
  return !!state.playback && state.playback.status !== 'blocked';
}

/**
 * Whether speech recognition should be running for the conversational answer
 * right now: an open capture phase in conversational mode, and NO interviewer
 * audio playing (so the interviewer can never be transcribed as the answer).
 */
export function shouldRecognitionRun(state: ConversationState): boolean {
  if (state.mode !== 'conversational') return false;
  if (!CAPTURE_PHASES.has(state.phase) || state.phase === 'prompting') return false;
  return !isInterviewerAudioActive(state);
}
