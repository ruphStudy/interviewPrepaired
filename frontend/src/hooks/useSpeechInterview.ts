import { useState, useCallback, useRef, useEffect } from 'react';
import { AvatarState } from '../components/InterviewAvatar/AvatarState';
import { voiceService } from '../services/voice.service';
import { DEFAULT_LANGUAGE_CODE } from '../config/languages';
import { detectConcepts } from '../utils/conceptRegistry';

interface UseSpeechInterviewProps {
  onAnswerComplete: (answer: string, duration: number, detectedConcepts: string[]) => void;
  onQuestionSpoken: () => void;
  language?: string;
  /** Interview Experience 2.0 — called for every non-empty recognition result of the open answer (speech evidence for the conversation engine). */
  onSpeechResult?: () => void;
}

export interface StartListeningOptions {
  /**
   * Interview Experience 2.0 (conversational mode): keep the answer open across
   * the browser's own recognition restarts (Chrome ends a session after a
   * silence or "no-speech"), accumulating the transcript, until stopListening/
   * abortListening. Omitted = the classic single-session behaviour.
   */
  keepAlive?: boolean;
}

const RECOGNITION_RESTART_DELAY_MS = 250;

// While-speaking concept detection (2C) is debounced so a local, offline
// scan of the registry doesn't run on every single interim speech-result
// event — only after the transcript has been quiet for this long.
const CONCEPT_DETECTION_DEBOUNCE_MS = 450;

export const useSpeechInterview = ({ onAnswerComplete, onQuestionSpoken, language, onSpeechResult }: UseSpeechInterviewProps) => {
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [currentAnswer, setCurrentAnswer] = useState('');
  const [avatarState, setAvatarState] = useState<AvatarState>(AvatarState.IDLE);
  const [speechSupported, setSpeechSupported] = useState(true);
  const [speechError, setSpeechError] = useState<string | null>(null);
  // Accumulated, deduplicated canonical concept keys detected locally (no
  // AI, no network call) from the interim/final transcript as the
  // candidate speaks. Never stores raw partial transcript text — only the
  // deduplicated concept-key list leaves the browser (on final submit).
  const [detectedConcepts, setDetectedConcepts] = useState<string[]>([]);

  const recognitionRef = useRef<any>(null);
  const startTimeRef = useRef<number>(0);
  const conceptDetectionTimerRef = useRef<number | null>(null);
  const detectedConceptsRef = useRef<string[]>([]);
  const resolvedLanguage = language || DEFAULT_LANGUAGE_CODE;

  // Interview Experience 2.0 — synchronous mirrors (async callers such as the
  // conversation engine must not read a stale render's state) and the
  // keep-alive / suspend bookkeeping for the conversational answer.
  const isListeningRef = useRef(false);
  const currentAnswerRef = useRef('');
  const keepAliveRef = useRef(false);
  const suspendedRef = useRef(false);
  const recognitionRunningRef = useRef(false);
  const committedTranscriptRef = useRef('');
  const sessionTranscriptRef = useRef('');
  const restartTimerRef = useRef<number | null>(null);
  const onSpeechResultRef = useRef(onSpeechResult);
  onSpeechResultRef.current = onSpeechResult;

  const setListening = (value: boolean) => {
    isListeningRef.current = value;
    setIsListening(value);
  };
  const setAnswer = (value: string) => {
    currentAnswerRef.current = value;
    setCurrentAnswer(value);
  };
  const commitSessionTranscript = () => {
    const session = sessionTranscriptRef.current.trim();
    if (session) committedTranscriptRef.current = `${committedTranscriptRef.current} ${session}`.trim();
    sessionTranscriptRef.current = '';
  };
  const clearRestartTimer = () => {
    if (restartTimerRef.current !== null) window.clearTimeout(restartTimerRef.current);
    restartTimerRef.current = null;
  };

  useEffect(() => {
    const hasRecognition = 'webkitSpeechRecognition' in window || 'SpeechRecognition' in window;
    setSpeechSupported(hasRecognition);
    setSpeechError(hasRecognition ? null : 'Speech recognition is not supported in this browser. You can type your answer instead.');

    if (hasRecognition) {
      const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      const recognition = new SpeechRecognition();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = resolvedLanguage;
      recognitionRef.current = recognition;

      recognition.onresult = (event: any) => {
        let transcript = '';
        for (let i = 0; i < event.results.length; i++) {
          transcript += `${event.results[i][0].transcript} `;
        }
        sessionTranscriptRef.current = transcript.trim();
        const full = `${committedTranscriptRef.current} ${sessionTranscriptRef.current}`.trim();
        setAnswer(full);
        if (sessionTranscriptRef.current) onSpeechResultRef.current?.();
      };

      recognition.onerror = (event: any) => {
        const error = event?.error;
        // Conversational keep-alive: Chrome reports "no-speech" after a silence and
        // "aborted" for our own suspend; neither ends the answer (onend restarts it).
        if (keepAliveRef.current && isListeningRef.current && (error === 'no-speech' || error === 'aborted')) {
          return;
        }
        let message = 'We could not capture your answer. Please try the microphone again or type your answer.';
        if (error === 'not-allowed' || error === 'service-not-allowed') {
          message = 'Microphone permission is blocked or was dismissed. Allow microphone access or type your answer instead.';
        } else if (error === 'audio-capture') {
          message = 'No microphone was found, or it is being used by another app. Check your microphone or type your answer instead.';
        } else if (error === 'no-speech') {
          message = 'No speech was detected. Please try again or type your answer.';
        } else if (error === 'network') {
          message = 'Speech recognition is temporarily unavailable. You can type your answer instead.';
        } else if (error === 'aborted') {
          // Fired by our own stop()/cleanup in some browsers — not a real
          // failure, so no error banner; state is still reset below.
          keepAliveRef.current = false;
          setListening(false);
          setAvatarState(AvatarState.IDLE);
          return;
        }
        keepAliveRef.current = false;
        setSpeechError(message);
        setListening(false);
        setAvatarState(AvatarState.IDLE);
      };

      recognition.onend = () => {
        recognitionRunningRef.current = false;
        if (isListeningRef.current && (keepAliveRef.current || suspendedRef.current)) {
          // Conversational answer still open: keep what was heard and, unless the
          // engine suspended recognition (interviewer audio), restart it.
          commitSessionTranscript();
          if (suspendedRef.current) return;
          clearRestartTimer();
          restartTimerRef.current = window.setTimeout(() => {
            restartTimerRef.current = null;
            if (!isListeningRef.current || suspendedRef.current || recognitionRunningRef.current || recognitionRef.current !== recognition) return;
            try {
              recognition.start();
              recognitionRunningRef.current = true;
            } catch {
              // Could not restart: the answer stays open with what was captured; Stop still submits it.
            }
          }, RECOGNITION_RESTART_DELAY_MS);
          return;
        }
        setListening(false);
        setAvatarState(AvatarState.IDLE);
      };
    }

    return () => {
      clearRestartTimer();
      keepAliveRef.current = false;
      recognitionRunningRef.current = false;
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // Already stopped.
        }
        recognitionRef.current = null;
      }
      voiceService.stopSpeaking();
    };
  }, [resolvedLanguage]);

  // Debounced (~450ms) local concept detection over the accumulating
  // interim/final transcript — resets on every currentAnswer change rather
  // than firing on each character/interim event. Purely local (no network,
  // no AI); only the deduplicated canonical concept keys are kept.
  useEffect(() => {
    if (conceptDetectionTimerRef.current !== null) {
      window.clearTimeout(conceptDetectionTimerRef.current);
    }
    if (!currentAnswer.trim()) return;

    conceptDetectionTimerRef.current = window.setTimeout(() => {
      const found = detectConcepts(currentAnswer);
      if (found.length === 0) return;
      setDetectedConcepts((prev) => {
        const merged = Array.from(new Set([...prev, ...found]));
        detectedConceptsRef.current = merged;
        return merged;
      });
    }, CONCEPT_DETECTION_DEBOUNCE_MS);

    return () => {
      if (conceptDetectionTimerRef.current !== null) {
        window.clearTimeout(conceptDetectionTimerRef.current);
      }
    };
  }, [currentAnswer]);

  // Phase 9D — `options` is additive/optional and passed straight through to
  // `voiceService.speak`; every pre-Phase-9 call site omits it, so behavior
  // is unchanged unless a caller (the new audio playback queue) explicitly
  // opts in to a bounded rate/pitch preset.
  const speak = useCallback((text: string, onEnd?: () => void, options?: { rate?: number; pitch?: number }) => {
    return new Promise<void>((resolve) => {
      setIsSpeaking(true);
      setAvatarState(AvatarState.SPEAKING);

      voiceService.speak(text, () => {
        setIsSpeaking(false);
        setAvatarState(AvatarState.IDLE);
        if (onEnd) onEnd();
        onQuestionSpoken();
        resolve();
      }, resolvedLanguage, options);
    });
  }, [resolvedLanguage, onQuestionSpoken]);

  const startListening = useCallback((options?: StartListeningOptions): boolean => {
    setSpeechError(null);
    if (!recognitionRef.current) {
      setSpeechSupported(false);
      setSpeechError('Speech recognition is not supported in this browser. You can type your answer instead.');
      return false;
    }
    if (isListening || isListeningRef.current) return false;

    keepAliveRef.current = !!options?.keepAlive;
    suspendedRef.current = false;
    committedTranscriptRef.current = '';
    sessionTranscriptRef.current = '';
    clearRestartTimer();
    setAnswer('');
    // Reuse the same "new question started" reset point for detected
    // concepts — startListening already resets currentAnswer per question,
    // so accumulated concepts should not carry over from the previous one.
    setDetectedConcepts([]);
    detectedConceptsRef.current = [];
    startTimeRef.current = Date.now();
    try {
      setListening(true);
      setAvatarState(AvatarState.LISTENING);
      recognitionRef.current.start();
      recognitionRunningRef.current = true;
      return true;
    } catch {
      keepAliveRef.current = false;
      setListening(false);
      setAvatarState(AvatarState.IDLE);
      setSpeechError('The microphone could not start. Please try again or type your answer instead.');
      return false;
    }
  }, [isListening]);

  const stopListening = useCallback((): boolean => {
    if (!recognitionRef.current || !(isListening || isListeningRef.current)) return false;

    keepAliveRef.current = false;
    suspendedRef.current = false;
    clearRestartTimer();
    try {
      recognitionRef.current.stop();
    } catch {
      // A browser can auto-stop recognition first; the captured transcript is
      // still valid and handled below.
    }
    setListening(false);
    setAvatarState(AvatarState.THINKING);

    const answer = (currentAnswerRef.current || currentAnswer).trim();
    if (answer.length < 3) {
      setAvatarState(AvatarState.IDLE);
      setSpeechError('We did not capture enough of your answer. Please try again or type it instead.');
      return false;
    }

    const duration = Math.max(0, Math.floor((Date.now() - startTimeRef.current) / 1000));
    setSpeechError(null);
    // Also run one last synchronous detection pass over the final transcript
    // so a concept mentioned only in the last debounce window isn't lost.
    const finalConcepts = Array.from(new Set([...detectedConceptsRef.current, ...detectConcepts(answer)]));
    onAnswerComplete(answer, duration, finalConcepts);
    setAnswer('');
    committedTranscriptRef.current = '';
    sessionTranscriptRef.current = '';
    return true;
  }, [isListening, currentAnswer, onAnswerComplete]);

  /**
   * Interview Experience 2.0 — pause recognition while interviewer audio plays
   * (a reminder) without closing the answer: what was heard so far is kept.
   */
  const suspendListening = useCallback(() => {
    if (!isListeningRef.current || suspendedRef.current) return;
    suspendedRef.current = true;
    clearRestartTimer();
    try {
      recognitionRef.current?.stop();
    } catch {
      // Already stopped.
    }
  }, []);

  /** Resumes a suspended answer (after the reminder ended or was interrupted). */
  const resumeListening = useCallback(() => {
    if (!isListeningRef.current || !suspendedRef.current) return;
    suspendedRef.current = false;
    if (recognitionRunningRef.current || !recognitionRef.current) return; // onend will restart it
    try {
      recognitionRef.current.start();
      recognitionRunningRef.current = true;
    } catch {
      // Still stopping: onend restarts it.
    }
  }, []);

  /** Closes the answer WITHOUT submitting it (exit, mode switch, interview end). */
  const abortListening = useCallback(() => {
    keepAliveRef.current = false;
    suspendedRef.current = false;
    clearRestartTimer();
    if (isListeningRef.current) {
      try {
        const recognition = recognitionRef.current;
        if (recognition && typeof recognition.abort === 'function') recognition.abort();
        else recognition?.stop();
      } catch {
        // Already stopped.
      }
    }
    recognitionRunningRef.current = false;
    committedTranscriptRef.current = '';
    sessionTranscriptRef.current = '';
    setAnswer('');
    setListening(false);
    setAvatarState(AvatarState.IDLE);
  }, []);

  const stopSpeaking = useCallback(() => {
    voiceService.stopSpeaking();
    setIsSpeaking(false);
    setAvatarState(AvatarState.IDLE);
  }, []);

  const clearSpeechError = useCallback(() => setSpeechError(null), []);

  return {
    isSpeaking,
    isListening,
    currentAnswer,
    detectedConcepts,
    avatarState,
    setAvatarState,
    speechSupported,
    speechError,
    clearSpeechError,
    speak,
    startListening,
    stopListening,
    stopSpeaking,
    suspendListening,
    resumeListening,
    abortListening,
    /** Synchronous read of the open answer's transcript (for async callers). */
    getCurrentAnswer: () => currentAnswerRef.current,
    isListeningNow: () => isListeningRef.current,
  };
};