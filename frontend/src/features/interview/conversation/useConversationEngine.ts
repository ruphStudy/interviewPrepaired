import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { InterviewAudioSegment, InterviewConversationSettings, ResolvedInterviewAudio } from '../../../types/interviewConversation';
import { resolveInterviewAudio as defaultResolveInterviewAudio } from '../../../services/interviewAudioClient';
import { voiceService } from '../../../services/voice.service';
import {
  conversationReducer,
  createInitialConversationState,
  isInterviewerAudioActive,
  shouldRecognitionRun,
  type ConversationEvent,
  type ConversationMode,
  type ConversationState,
  type ConversationTiming,
  type MicStatus,
  type PlaybackKind,
} from './conversationMachine';
import {
  readConversationPreferences,
  resolveEffectiveSettings,
  writeConversationPreferences,
  type ConversationPreferences,
  type EffectiveConversationSettings,
} from './conversationSettings';
import { InterviewerPlaybackController, type PlaybackEvent, type PlaybackOutcome } from './interviewerPlayback';
import { MicSession, defaultMicSessionDeps } from './micSession';
import { getReminderPhrase } from '../../../config/conversationPhrases';

/**
 * Interview Experience 2.0 — React wrapper around the pure conversation
 * machine. Owns the ONE interviewer playback controller and the ONE
 * microphone session of the room (both created lazily and released on exit /
 * unmount, so a StrictMode double mount never opens a second one), the
 * 250 ms tick that drives silence timers, tab-visibility pause, and the
 * candidate's stored mode / auto-submit preference.
 */

export interface PlaySpec {
  kind: PlaybackKind;
  /** Server-voiced segment; absent = the emergency browser voice speaks `text`. */
  segment?: InterviewAudioSegment;
  text: string;
}

export interface ConversationEngineDeps {
  resolveAudio?: (interviewId: string, segment: InterviewAudioSegment, language: string, options?: { fallbackText?: string }) => Promise<ResolvedInterviewAudio>;
  createController?: () => InterviewerPlaybackController;
  createMicSession?: () => MicSession;
  now?: () => number;
}

export interface UseConversationEngineOptions {
  serverSettings: InterviewConversationSettings | null | undefined;
  interviewId?: string;
  language: string;
  recognitionSupported: boolean;
  /** Called when an automatic completion is due. Return true if the answer was handed over. */
  onAutoSubmit: () => boolean;
  onPlaybackEvent?: (event: PlaybackEvent) => void;
  deps?: ConversationEngineDeps;
}

export function defaultPlaybackController(): InterviewerPlaybackController {
  return new InterviewerPlaybackController({
    createAudio: () => new Audio(),
    speech: {
      available: () => voiceService.isSynthesisAvailable(),
      speak: (text, language, handlers) => voiceService.speakWithEvents(text, language, handlers),
    },
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (id) => window.clearTimeout(id),
  });
}

const TICK_MS = 250;

function timingOf(settings: EffectiveConversationSettings | null): ConversationTiming {
  const s = settings ?? resolveEffectiveSettings(null);
  return {
    autoListen: s.autoListen,
    thinkingGraceMs: s.thinkingGraceMs,
    reminderDelaysMs: s.reminderDelaysMs,
    maxReminders: s.maxReminders,
    endOfSpeechSilenceMs: s.endOfSpeechSilenceMs,
    autoSubmit: s.autoSubmit,
    autoSubmitSilenceMs: s.autoSubmitSilenceMs,
    minSpeechMsForAutoSubmit: s.minSpeechMsForAutoSubmit,
  };
}

export function useConversationEngine(options: UseConversationEngineOptions) {
  const { serverSettings, deps } = options;
  const enabled = !!serverSettings;
  const now = deps?.now ?? Date.now;

  const [prefs, setPrefs] = useState<ConversationPreferences>(() => readConversationPreferences());
  const settings = useMemo(() => (serverSettings ? resolveEffectiveSettings(serverSettings, prefs) : null), [serverSettings, prefs]);
  const timingRef = useRef<ConversationTiming>(timingOf(settings));
  timingRef.current = timingOf(settings);

  const [state, dispatch] = useReducer(
    (s: ConversationState, e: ConversationEvent) => conversationReducer(s, e, timingRef.current),
    settings?.mode ?? 'conversational',
    createInitialConversationState
  );
  const stateRef = useRef(state);
  stateRef.current = state;

  const optionsRef = useRef(options);
  optionsRef.current = options;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  // The effective mode follows the settings once they arrive (or change).
  useEffect(() => {
    if (settings && settings.mode !== stateRef.current.mode) {
      dispatch({ type: 'SET_MODE', mode: settings.mode, now: now(), canListen: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings?.mode]);

  // ---- single playback controller -------------------------------------------------
  const controllerRef = useRef<InterviewerPlaybackController | null>(null);
  const micRef = useRef<MicSession | null>(null);

  const getController = useCallback(() => {
    if (!controllerRef.current) {
      const controller = deps?.createController?.() ?? defaultPlaybackController();
      controller.subscribe((event) => {
        micRef.current?.setInterviewerSpeaking(event.type === 'audio:playing' || event.type === 'audio:waiting' || event.type === 'audio:loading');
        if (event.type === 'audio:ended' || event.type === 'audio:interrupted' || event.type === 'audio:error') micRef.current?.setInterviewerSpeaking(false);
        dispatch({ type: 'AUDIO', event: event.type, playbackId: event.playbackId, now: now(), reason: event.reason });
        try {
          optionsRef.current.onPlaybackEvent?.(event);
        } catch {
          // Telemetry never affects playback.
        }
      });
      controllerRef.current = controller;
    }
    return controllerRef.current;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const play = useCallback(
    (spec: PlaySpec): Promise<PlaybackOutcome> => {
      if (stateRef.current.phase === 'exited') return Promise.resolve('interrupted');
      const { interviewId, language } = optionsRef.current;
      const resolveAudio = deps?.resolveAudio ?? defaultResolveInterviewAudio;
      const resolve = (): Promise<ResolvedInterviewAudio> =>
        spec.segment && interviewId
          ? resolveAudio(interviewId, spec.segment, language, { fallbackText: spec.text })
          : Promise.resolve({ source: 'browser_fallback', language, text: spec.text, reason: 'no_segment' });
      const { playbackId, done } = getController().play({ kind: spec.kind, resolve, fallbackText: spec.text, language });
      dispatch({ type: 'PLAYBACK_STARTED', playbackId, kind: spec.kind });
      return done;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [getController]
  );

  const prefetch = useCallback((segment: InterviewAudioSegment, text: string) => {
    const { interviewId, language } = optionsRef.current;
    if (!interviewId) return;
    const resolveAudio = deps?.resolveAudio ?? defaultResolveInterviewAudio;
    void resolveAudio(interviewId, segment, language, { fallbackText: text }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- single microphone session -------------------------------------------------
  const turnRef = useRef(0);
  const getMic = useCallback(() => {
    if (!micRef.current || micRef.current.isReleased) {
      const mic = deps?.createMicSession?.() ?? new MicSession(defaultMicSessionDeps());
      mic.onSpeech((evt, at) => {
        if (evt === 'end') dispatch({ type: 'SPEECH_END', turnId: turnRef.current, now: at });
        else dispatch({ type: 'SPEECH', turnId: turnRef.current, now: at, genuine: true });
      });
      micRef.current = mic;
    }
    return micRef.current;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Asks for the microphone (call from a click so the browser prompt is tied to a user gesture). */
  const acquireMic = useCallback(async (): Promise<MicStatus> => {
    if (!optionsRef.current.recognitionSupported) {
      dispatch({ type: 'MIC_STATUS', status: 'unsupported' });
      dispatch({ type: 'NOTICE', notice: 'recognition_unsupported' });
      return 'unsupported';
    }
    const mic = getMic();
    dispatch({ type: 'MIC_STATUS', status: 'requesting' });
    const status = await mic.acquire();
    if (mic.isReleased) return status;
    dispatch({ type: 'MIC_STATUS', status, now: now() });
    dispatch({ type: 'NOTICE', notice: status === 'denied' ? 'mic_denied' : status === 'unavailable' ? 'mic_unavailable' : null });
    return status;
  }, [getMic]);

  const releaseResources = useCallback(() => {
    controllerRef.current?.dispose();
    controllerRef.current = null;
    micRef.current?.release();
    micRef.current = null;
  }, []);

  // Unmount (and StrictMode's simulated unmount): release audio and the mic. Both are re-created lazily on demand.
  useEffect(() => () => releaseResources(), [releaseResources]);

  // ---- ticks, interruption, auto-submit, visibility --------------------------------
  const timed = state.phase === 'listening' || state.phase === 'silence' || state.phase === 'candidateSpeaking' || state.phase === 'candidateThinking' || state.phase === 'autoSubmitCountdown';
  const [countdownMsLeft, setCountdownMsLeft] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled || !timed) return undefined;
    const id = window.setInterval(() => {
      const t = now();
      dispatch({ type: 'TICK', now: t });
      const ends = stateRef.current.countdownEndsAt;
      setCountdownMsLeft(ends != null ? Math.max(0, ends - t) : null);
    }, TICK_MS);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, timed]);
  useEffect(() => {
    if (state.countdownEndsAt == null) setCountdownMsLeft(null);
    else setCountdownMsLeft(Math.max(0, state.countdownEndsAt - now()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.countdownEndsAt]);

  useEffect(() => {
    if (state.interruptPlaybackId) controllerRef.current?.interrupt(state.interruptPlaybackId);
  }, [state.interruptPlaybackId]);

  // Entering `prompting` means a reminder is due: voice it once per (turn, reminder number).
  const reminderPlayedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled || state.phase !== 'prompting' || state.playback) return;
    const key = `${state.turnId}:${state.remindersPlayed}`;
    if (reminderPlayedRef.current === key) return;
    reminderPlayedRef.current = key;
    const phrase = getReminderPhrase(state.remindersPlayed - 1, optionsRef.current.language);
    void play({ kind: 'reminder', segment: { kind: 'phrase', phraseId: phrase.phraseId }, text: phrase.text });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, state.phase, state.turnId, state.remindersPlayed, state.playback]);

  useEffect(() => {
    if (!state.pendingAutoSubmit) return;
    dispatch({ type: 'AUTO_SUBMIT_DISPATCHED' });
    let accepted = false;
    try {
      accepted = optionsRef.current.onAutoSubmit();
    } catch {
      accepted = false;
    }
    if (!accepted) dispatch({ type: 'SUBMIT_REJECTED', now: now() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.pendingAutoSubmit]);

  useEffect(() => {
    if (!enabled || typeof document === 'undefined') return undefined;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') dispatch({ type: 'PAUSE' });
      else dispatch({ type: 'RESUME', now: now() });
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  // ---- public API -------------------------------------------------------------------
  const canListen = useCallback(() => {
    const s = settingsRef.current;
    return !!s && s.autoListen && optionsRef.current.recognitionSupported && stateRef.current.micStatus === 'granted';
  }, []);

  const api = useMemo(
    () => ({
      start: () => dispatch({ type: 'START' }),
      ask: () => {
        const turnId = ++turnRef.current;
        dispatch({ type: 'ASK', turnId });
        return turnId;
      },
      questionDone: (turnId: number) => dispatch({ type: 'QUESTION_DONE', turnId, now: now(), canListen: canListen() }),
      manualListen: () => dispatch({ type: 'MANUAL_LISTEN', now: now() }),
      captureLost: () => dispatch({ type: 'CAPTURE_LOST' }),
      recognitionResult: () => dispatch({ type: 'SPEECH', turnId: turnRef.current, now: now(), genuine: false }),
      submitStarted: (source: 'manual' | 'typed' | 'auto') => dispatch({ type: 'SUBMIT', source }),
      submitRejected: () => dispatch({ type: 'SUBMIT_REJECTED', now: now() }),
      submitSettled: (ok: boolean) => dispatch({ type: 'SUBMIT_SETTLED', ok }),
      cancelAutoSubmit: () => dispatch({ type: 'CANCEL_AUTO_SUBMIT', now: now() }),
      close: () => dispatch({ type: 'CLOSE' }),
      closed: () => {
        dispatch({ type: 'CLOSED' });
        micRef.current?.release();
        micRef.current = null;
      },
      interruptAudio: () => controllerRef.current?.interrupt(),
      resumeBlockedAudio: () => controllerRef.current?.resumeBlocked() ?? false,
      skipBlockedAudio: () => controllerRef.current?.skipBlocked(),
      exit: () => {
        dispatch({ type: 'EXIT' });
        releaseResources();
      },
      reset: () => {
        turnRef.current += 1;
        dispatch({ type: 'RESET' });
      },
      setMode: (mode: ConversationMode) => {
        const s = settingsRef.current;
        if (!s || !s.allowModeSwitch) return;
        const nextPrefs = { ...readConversationPreferences(), mode };
        writeConversationPreferences(nextPrefs);
        setPrefs(nextPrefs);
        dispatch({ type: 'SET_MODE', mode, now: now(), canListen: canListen() });
      },
      setAutoSubmit: (value: boolean) => {
        const s = settingsRef.current;
        if (!s || !s.autoSubmitAllowed) return;
        const nextPrefs = { ...readConversationPreferences(), autoSubmit: value };
        writeConversationPreferences(nextPrefs);
        setPrefs(nextPrefs);
      },
      acquireMic,
      play,
      prefetch,
      currentTurn: () => turnRef.current,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [acquireMic, play, prefetch, releaseResources, canListen]
  );

  return {
    enabled,
    settings,
    state,
    countdownMsLeft,
    recognitionShouldRun: enabled && shouldRecognitionRun(state),
    interviewerAudioActive: isInterviewerAudioActive(state),
    interviewerSpeaking: !!state.playback && state.playback.status === 'playing',
    audioBlocked: !!state.playback && state.playback.status === 'blocked',
    ...api,
  };
}

export type ConversationEngine = ReturnType<typeof useConversationEngine>;
