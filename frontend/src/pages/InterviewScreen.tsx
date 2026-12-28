import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { InterviewerAvatar } from '../components/InterviewerAvatar';
import { useSpeechInterview } from '../hooks/useSpeechInterview';
import { useAudioPlaybackQueue } from '../hooks/useAudioPlaybackQueue';
import { interviewApi, ConversationPresentationPlan } from '../api/interviewApi';
import { getInterviewPhrase } from '../config/interviewPhrases';
import {
  useInterviewPresentationState,
  presentationStateToLegacyPhase,
  type LegacyInterviewPhase as InterviewPhase,
} from '../hooks/useInterviewPresentationState';
import { useAvatarPresentationController } from '../hooks/useAvatarPresentationController';
import { useAvatarReactionManager } from '../features/interview/avatar/avatarReactionManager';
import {
  derivePredictiveBranches,
  matchPreparedBranch,
  type PredictiveBranch,
  type PredictiveBranchQuestionContext,
} from '../utils/predictiveBranches';
import { buildAudioPlan, splitLeadInAndQuestion, type AudioPlanItem } from '../utils/audioPlanBuilder';
import { useClientTelemetry } from '../hooks/useClientTelemetry';
import { useConversationEngine } from '../features/interview/conversation/useConversationEngine';
import { CAPTURE_PHASES, type PlaybackKind } from '../features/interview/conversation/conversationMachine';
import { ConversationalAvatarStage, deriveConversationalVideoState } from '../features/interview/avatar/ConversationalAvatarStage';
import { deriveQuestionVisualIntent } from '../features/interview/avatar/avatarReactionManager';
import { CONVERSATION_UI_TEXT, getConversationPhrase, getReminderPhrase } from '../config/conversationPhrases';
import type { InterviewAudioSegment, InterviewConversationSettings } from '../types/interviewConversation';
import { getLatencyTier } from '../config/latencyTiers';
import BrandMark from '../components/BrandMark';
import {
  PlayCircle,
  Mic,
  Square,
  Loader2,
  Volume2,
  CheckCircle2,
  Lightbulb,
  Keyboard,
  AlertCircle,
  X,
} from 'lucide-react';

interface LocationState {
  interview?: any;
}

export /**
 * UI-3: the interview room always renders as the dark "Night Room", whatever the
 * user's saved theme. `dark` on the page wrapper (never on <html>) switches the
 * theme tokens for this subtree only; the wrapper also sets its own bg/text
 * because `dark:` variants apply to descendants, not to the element itself.
 */
const NIGHT_ROOM = 'dark min-h-screen bg-mentor-bg text-mentor-text';

const InterviewScreen: React.FC = () => {
  const { interviewId } = useParams<{ interviewId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const locationState = location.state as LocationState;

  const [interviewData, setInterviewData] = useState<any>(locationState?.interview || null);
  const [currentQuestion, setCurrentQuestion] = useState<string>('');
  const [currentQuestionNumber, setCurrentQuestionNumber] = useState<number>(0);
  const [currentQuestionContext, setCurrentQuestionContext] = useState<PredictiveBranchQuestionContext>({});
  const [totalQuestions, setTotalQuestions] = useState<number>(0);
  const [isProcessing, setIsProcessing] = useState(false);
  const [interviewStarted, setInterviewStarted] = useState(false);
  const [loadError, setLoadError] = useState<string>('');
  const [submissionError, setSubmissionError] = useState<string>('');
  const [typedAnswer, setTypedAnswer] = useState('');
  const [useTypedAnswer, setUseTypedAnswer] = useState(false);

  // Phase 11 (11A) — the optional, presentation-only warm-up exchange
  // before question 1. `isWarmUpTurn`/`warmUpDisplayText` are deliberately
  // NOT routed through the `useInterviewPresentationState` machine (per the
  // master design: "no need to route it through the full
  // ConversationPresentationPlan machinery") — they only borrow the
  // existing mic/typed-answer UI (`showQuestion` below) and the existing
  // `handleAnswerCompleteRef` capture path, exactly like a normal question
  // turn, but this turn's answer goes to the separate `warmup-answer`
  // endpoint, never to `submitAnswer` — it never touches `questions[]`/
  // `currentQuestion`/`totalQuestions`.
  const [isWarmUpTurn, setIsWarmUpTurn] = useState(false);
  const [warmUpDisplayText, setWarmUpDisplayText] = useState('');

  // Phase 7A — single source of truth for "what is the avatar/UI doing
  // right now". `phase` (legacy JSX branching) and `avatarState` (the
  // InterviewAvatar video/chip) below are both PURE derivations of this one
  // state machine — there is no second, independently-mutated copy of
  // either, which is what previously let the avatar's own overlay chip
  // (driven by a separately-managed avatarState) show "Speaking" while the
  // badge below it (driven by a separately-managed phase) simultaneously
  // said "Preparing next question".
  const {
    presentationState,
    sessionGeneration,
    isRequestCurrent,
    isQuestionCurrent,
    startInterview: presentationStartInterview,
    beginAsking,
    questionSpoken: presentationQuestionSpoken,
    beginAnswerFinalizing,
    beginRequest,
    submitSucceededNextQuestion,
    submitSucceededCompleted,
    questionTextAvailable,
    submitFailed,
    resetToPreStart,
    closingSpoken,
  } = useInterviewPresentationState();

  const phase: InterviewPhase = presentationStateToLegacyPhase(presentationState);
  const isQuestionCurrentRef = useRef(isQuestionCurrent);
  isQuestionCurrentRef.current = isQuestionCurrent;

  // Phase 7C — bounded, purely local speculative "branch" preparation,
  // derived from Phase 2's existing debounced `detectedConcepts` (see the
  // effect below) — never rendered, never sent anywhere; see
  // utils/predictiveBranches.ts for exactly what this can and cannot do.
  const predictiveBranchesRef = useRef<PredictiveBranch[]>([]);
  const matchedBranchRef = useRef<PredictiveBranch | null>(null);
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const handleQuestionSpoken = useCallback(() => undefined, []);
  const handleAnswerCompleteRef = React.useRef<(answer: string, duration: number, detectedConcepts?: string[]) => Promise<void>>();

  const speechHook = useSpeechInterview({
    onAnswerComplete: (answer, duration, concepts) => handleAnswerCompleteRef.current?.(answer, duration, concepts),
    onQuestionSpoken: handleQuestionSpoken,
    language: interviewData?.interviewLanguage,
    onSpeechResult: () => engineRef.current?.recognitionResult(),
  });
  const {
    isSpeaking,
    isListening,
    currentAnswer,
    detectedConcepts,
    speechSupported,
    speechError,
    clearSpeechError,
    speak,
    startListening,
    stopListening,
  } = speechHook;

  // Interview Experience 2.0 — the conversation engine. Active only when the server sent
  // `conversationSettings` (practice and institute interviews); without them the room
  // behaves exactly as before (legacy browser-voice flow).
  const submitSourceRef = useRef<'manual' | 'typed' | 'auto'>('manual');
  const submitInFlightRef = useRef(false);
  const conversationSettings: InterviewConversationSettings | undefined = interviewData?.conversationSettings;
  const engine = useConversationEngine({
    serverSettings: conversationSettings,
    interviewId,
    language: interviewData?.interviewLanguage || 'en-IN',
    recognitionSupported: speechSupported,
    onAutoSubmit: () => {
      // Never auto-submit an (almost) empty answer; the engine then keeps listening.
      if (speechHook.getCurrentAnswer().trim().length < 3) return false;
      submitSourceRef.current = 'auto';
      return speechHook.stopListening();
    },
    onPlaybackEvent: (event) => {
      if (event.type === 'audio:playing') telemetry.record('TTS_PLAYBACK_STARTED', { questionNumber: currentQuestionNumber || undefined, data: { source: event.source ?? 'audio' } });
      else if (event.type === 'audio:ended') telemetry.record('TTS_PLAYBACK_COMPLETED', { questionNumber: currentQuestionNumber || undefined });
      else if (event.type === 'audio:error') telemetry.record('TTS_BROWSER_FALLBACK', { questionNumber: currentQuestionNumber || undefined, data: { fallbackType: event.reason ?? 'audio_error' } });
    },
  });
  const engineRef = useRef(engine);
  engineRef.current = engine;
  const ix2 = engine.enabled;
  const conversational = ix2 && engine.state.mode === 'conversational';
  const enginePhase = engine.state.phase;
  const engineCapturing = ix2 && CAPTURE_PHASES.has(enginePhase);

  // Phase 9C — the single controlled queue that executes a presentation
  // plan's lead-in (ack/pause/transition) items; see speakPresentationSequence.
  const audioPlaybackQueue = useAudioPlaybackQueue();
  // Cancellation on unmount — extends useSpeechInterview's own unmount
  // cleanup (which already calls voiceService.stopSpeaking()) rather than
  // duplicating it: this additionally retires the queue's internal play
  // token immediately, so a pending inter-item pause can never resume and
  // speak after the component is gone.
  useEffect(() => () => audioPlaybackQueue.cancel(), [audioPlaybackQueue.cancel]);

  // Phase 10A — the CURRENT question turn's presentation flavour
  // (`ConversationPresentationPlan.presentationType`), set right before
  // playing that turn's lead-in/question audio (see speakPresentationSequence
  // below) and left in place through the subsequent LISTENING for that same
  // question — purely presentation-only, read only by the micro-behavior
  // scheduler's safety gate (utils/avatarSemanticState.ts) to suppress
  // cosmetic overlays during a probe/challenge/contradiction/closing turn.
  // Never sent anywhere, never read by any decision/scoring logic.
  const [currentPresentationType, setCurrentPresentationType] = useState<string | undefined>(undefined);

  // Phase 7A/10A/10C — the InterviewAvatar's video/chip and the phase badge
  // below it are both pure derivations of the single presentation state
  // machine; `isListening` (Phase 2/pre-existing, actual mic recording)
  // resolves the one genuine ambiguity the coarser 5-value AvatarState
  // can't express on its own (LISTENING presentation state covers both
  // "your turn, not recording yet" and "actively recording"). This is now
  // the ONE place resolving avatar state, extended (additively) to also
  // resolve the purely cosmetic `currentMicroBehavior` overlay — see
  // useAvatarPresentationController.ts's header for why this cannot desync
  // from or delay a real presentationState transition.
  const { avatarState, currentMicroBehavior } = useAvatarPresentationController({
    presentationState,
    isActivelyListening: isListening,
    sessionGeneration,
    currentPresentationType,
  });

  // Reusable interviewer-avatar video selection — visual only, derived from
  // the SAME existing signals as useAvatarPresentationController above
  // (never a second/competing state machine). Google/browser TTS above
  // remains the only interviewer audio; every avatar clip plays muted.
  const avatarVideo = useAvatarReactionManager({
    presentationState,
    isActivelyListening: isListening,
    currentPresentationType,
    currentMicroBehavior,
    sessionGeneration,
  });

  // Phase 13 (13B) — batched, fire-and-forget client telemetry. `record`
  // never blocks/throws into the interview flow (see useClientTelemetry.ts);
  // every call site below is purely observational.
  const telemetry = useClientTelemetry(interviewId);

  // Phase 13 (13B) — observes `useAvatarPresentationController`'s ALREADY-
  // computed `avatarState` (never a second derivation) purely to batch its
  // transitions as telemetry. Skips the very first render (avatarState
  // starts at its own initial value with nothing to compare against).
  const previousAvatarStateRef = useRef<typeof avatarState | undefined>(undefined);
  useEffect(() => {
    if (previousAvatarStateRef.current !== undefined && previousAvatarStateRef.current !== avatarState) {
      telemetry.record('AVATAR_STATE_CHANGED', {
        questionNumber: currentQuestionNumber || undefined,
        data: { from: String(previousAvatarStateRef.current), to: String(avatarState) },
      });
    }
    previousAvatarStateRef.current = avatarState;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [avatarState]);

  // Phase 7C — recompute bounded speculative branches whenever Phase 2's
  // already-debounced detectedConcepts (or the current question's known
  // expectedPoints/followUpTopics) change. No new debounce/timer is added
  // here — this effect just reacts to state Phase 2 already produces.
  useEffect(() => {
    predictiveBranchesRef.current = derivePredictiveBranches(detectedConcepts, currentQuestionContext, Date.now());
  }, [detectedConcepts, currentQuestionContext]);

  useEffect(() => {
    if (!speechSupported) setUseTypedAnswer(true);
  }, [speechSupported]);

  // QA-BL-320: id of the interview whose fresh start response setup handed over in router state.
  const handedOverInterviewIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!interviewId) {
      navigate('/setup');
      return;
    }

    if (locationState?.interview) {
      const interview = locationState.interview;
      setInterviewData(interview);
      setCurrentQuestion(interview.currentQuestion?.questionText || '');
      setCurrentQuestionNumber(interview.currentQuestion?.questionNumber || 1);
      setCurrentQuestionContext({});
      setTotalQuestions(interview.totalQuestions || 5);
      resetToPreStart();
      setCurrentPresentationType(undefined);
      setIsWarmUpTurn(false);
      setWarmUpDisplayText('');
      // QA-BL-320: the hand-over is one-time. Router state survives a browser reload, so leaving it in the
      // history entry made a reload mid-interview reopen question 1 (already answered) instead of asking the
      // server where the session is. Drop it now; the re-run of this effect keeps the room as it is.
      handedOverInterviewIdRef.current = interviewId;
      navigate(location.pathname, { replace: true, state: null });
      return;
    }

    if (handedOverInterviewIdRef.current === interviewId) return;

    let cancelled = false;
    (async () => {
      try {
        const response = await interviewApi.getInterviewSession(interviewId);
        if (cancelled) return;
        const session = response.data;

        if (session.status === 'completed' || session.status === 'evaluated') {
          navigate(`/report/${interviewId}`, { replace: true });
          return;
        }

        if (!session.resumable || !session.currentQuestion) {
          setLoadError('This interview session cannot be resumed. Please start a new interview.');
          return;
        }

        setInterviewData({
          topic: session.topic,
          difficulty: session.difficulty,
          interviewLanguage: session.interviewLanguage,
          conversationSettings: session.conversationSettings,
        });
        setCurrentQuestion(session.currentQuestion.questionText);
        setCurrentQuestionNumber(session.currentQuestionIndex + 1);
        setCurrentQuestionContext({ expectedPoints: session.currentQuestion.expectedPoints });
        setTotalQuestions(session.totalQuestions);
        resetToPreStart();
        setCurrentPresentationType(undefined);
        // A resumed session never carries a fresh `warmUpPrompt` (the
        // InterviewSession DTO doesn't include one) — the warm-up turn only
        // ever happens once, immediately after a fresh startInterview.
        setIsWarmUpTurn(false);
        setWarmUpDisplayText('');
      } catch (err: any) {
        if (!cancelled) setLoadError(err.message || 'Failed to load interview. Please return to setup and try again.');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [interviewId, locationState?.interview, navigate]);

  // Phase 7D: this always speaks a question that is ALREADY visible in the
  // UI (the caller sets currentQuestion/currentQuestionNumber before ever
  // invoking this) — the text is never gated behind this call. Guarded by
  // a question-generation token so a slow/late-cancelled utterance can
  // never fire a LISTENING transition for a question the candidate has
  // since moved past (retry/exit) — see useInterviewPresentationState.ts.
  // Interview Experience 2.0 — one call for every interviewer line: server audio through the
  // engine's single playback controller when conversation settings are present, otherwise the
  // legacy browser voice. `segment` names what the server should voice (never free text).
  const say = useCallback(
    async (kind: PlaybackKind, text: string, segment?: InterviewAudioSegment) => {
      if (!engineRef.current.enabled) {
        await speak(text);
        return;
      }
      await engineRef.current.play({ kind, text, segment });
    },
    [speak]
  );

  const askCurrentQuestion = useCallback(async (questionText?: string, opts: { questionNumber?: number; warmUp?: boolean } = {}) => {
    const question = questionText || currentQuestion;
    if (!question) return;
    const questionGeneration = beginAsking();
    if (engineRef.current.enabled) {
      const turnId = engineRef.current.ask();
      const questionNumber = opts.questionNumber ?? currentQuestionNumber;
      // The warm-up prompt is not a stored question, so it has no server segment (browser voice).
      const segment: InterviewAudioSegment | undefined = opts.warmUp ? undefined : { kind: 'question', questionIndex: Math.max(0, questionNumber - 1) };
      try {
        await say('question', question, segment);
      } catch {
        // Never blocks the interview: the question text is on screen.
      }
      // Listening starts only after the question audio really ended (or failed to text-only).
      if (isMountedRef.current && isQuestionCurrentRef.current(questionGeneration)) {
        presentationQuestionSpoken(questionGeneration);
        engineRef.current.questionDone(turnId);
      }
      return;
    }
    try {
      await speak(question);
    } catch {
      // TTS is an enhancement; a failure must never block the interview.
    } finally {
      if (isMountedRef.current) presentationQuestionSpoken(questionGeneration);
    }
  }, [currentQuestion, currentQuestionNumber, speak, say, beginAsking, presentationQuestionSpoken]);

  // Phase 9C — executes the Conversation Humanizer's presentation plan
  // (acknowledgement -> pause -> transition -> pause -> spoken question)
  // WITHIN the same continuous ASKING_QUESTION span the caller already
  // entered via beginAsking() before this runs, via the typed
  // `buildAudioPlan` (utils/audioPlanBuilder.ts, pure) + the new
  // `useAudioPlaybackQueue` (extracted from Phase 8's inline sequential
  // `await voiceService.speak(...)` calls — same externally observable
  // behavior for en-IN, now a testable module instead of ad hoc inline
  // logic). `askCurrentQuestion` (the ONE place that mints the "final"
  // questionGeneration + calls presentationQuestionSpoken, per Phase 7) is
  // always the last step regardless of how the lead-in played, so the SAME
  // staleness guard Phase 7 already built still protects this too.
  // `presentation` is additive/optional (older cached responses simply omit
  // it): absent -> the exact pre-Phase-8 generic thank-you/transition
  // phrase fallback (unchanged, not part of buildAudioPlan's scope);
  // `silenceOnly` -> no lead-in at all, straight to the question (Phase 7's
  // existing fast path); otherwise -> the humanizer's own short, neutral
  // phrases, never the two combined.
  const speakPresentationSequence = useCallback(
    async (
      presentation: ConversationPresentationPlan | undefined,
      fallbackQuestionText: string,
      lang: string | undefined,
      requestGeneration: number,
      questionNumber?: number
    ) => {
      const isCurrent = () => isMountedRef.current && isRequestCurrent(requestGeneration);
      const ix2Active = engineRef.current.enabled;
      if (ix2Active && questionNumber) {
        // Warm the next question's audio while the lead-in plays.
        engineRef.current.prefetch({ kind: 'question', questionIndex: Math.max(0, questionNumber - 1) }, fallbackQuestionText);
      }

      if (!presentation && ix2Active) {
        try {
          await say('leadIn', "Moving to the next question.", { kind: 'phrase', phraseId: 'transition_next_question' });
        } catch {
          // Non-blocking.
        }
        if (!isCurrent()) return;
        await askCurrentQuestion(fallbackQuestionText, { questionNumber });
        return;
      }

      if (!presentation) {
        try {
          await speak(getInterviewPhrase('thankYou', lang));
        } catch {
          // Non-blocking — text is already visible.
        }
        if (!isCurrent()) return;
        try {
          await speak(getInterviewPhrase('nextQuestion', lang));
        } catch {
          // Non-blocking.
        }
        if (!isCurrent()) return;
        await askCurrentQuestion(fallbackQuestionText);
        return;
      }

      // Phase 10A — record this turn's flavour for the micro-behavior
      // scheduler's safety gate BEFORE any of its audio plays, and leave it
      // set through the subsequent LISTENING for this same question (only
      // overwritten by the NEXT turn's presentation plan, or cleared on a
      // fresh session below).
      setCurrentPresentationType(presentation.presentationType);

      const plan = buildAudioPlan(presentation, fallbackQuestionText, ix2Active ? { acknowledgement: 'asset', transition: 'asset' } : {});
      const { leadIn } = splitLeadInAndQuestion(plan);

      if (leadIn.length > 0) {
        // Phase 13 (13B) — observes useAudioPlaybackQueue's OWN existing
        // item-boundary hooks (never a second TTS-outcome classification).
        // `asset`/`dynamic_tts` items always honestly degrade to browser
        // speech internally (see AudioRoutingService.ts/executeAudioPlan's
        // own header — no real provider exists), so those are reported as
        // TTS_BROWSER_FALLBACK; a genuine `browser_tts` item (the routing
        // this app actually uses today) is reported as a real
        // started/completed pair.
        const describeItem = (item: AudioPlanItem): { eventType: 'TTS_PLAYBACK_STARTED' | 'TTS_PLAYBACK_COMPLETED' | 'TTS_BROWSER_FALLBACK' | null; data?: Record<string, string> } => {
          if (item.type === 'asset') return { eventType: 'TTS_BROWSER_FALLBACK', data: { fallbackType: 'asset_unavailable' } };
          if (item.type === 'dynamic_tts') return { eventType: 'TTS_BROWSER_FALLBACK', data: { fallbackType: 'no_dynamic_provider', cacheHit: 'false' } };
          if (item.type === 'browser_tts') return { eventType: 'TTS_PLAYBACK_STARTED' };
          return { eventType: null };
        };
        const outcome = await audioPlaybackQueue.play(leadIn, {
          isCurrent,
          speak: ix2Active ? (text: string) => say('leadIn', text) : speak,
          playAsset: ix2Active ? (item) => say('leadIn', item.fallbackText, { kind: 'phrase', phraseId: item.phraseId }) : undefined,
          locale: lang,
          onItemStart: (item) => {
            if (ix2Active) return; // the engine reports real playback events itself
            const described = describeItem(item);
            if (described.eventType) telemetry.record(described.eventType, { questionNumber: currentQuestionNumber || undefined, data: described.data });
          },
          onItemEnd: (item) => {
            if (ix2Active) return;
            if (item.type === 'browser_tts') telemetry.record('TTS_PLAYBACK_COMPLETED', { questionNumber: currentQuestionNumber || undefined });
          },
        });
        if (outcome === 'cancelled') {
          // Phase 13 (13B) — observes executeAudioPlan's OWN existing
          // isCurrent()-false early-return (a generation the candidate has
          // since moved past) — never a new staleness check of its own.
          telemetry.record('STALE_AUDIO_PLAN_DISCARDED', { questionNumber: currentQuestionNumber || undefined });
          return;
        }
      }
      if (!isCurrent()) return;

      await askCurrentQuestion(presentation.spokenQuestionText || fallbackQuestionText, { questionNumber });
    },
    [speak, say, askCurrentQuestion, isRequestCurrent, audioPlaybackQueue.play, telemetry.record, currentQuestionNumber]
  );

  // Phase 11 — `interviewData.presentation` is the server-driven welcome
  // greeting attached to the FIRST question (ConversationHumanizerService.
  // buildWelcomePresentationPlan, English-only). Additive/optional: absent
  // whenever the humanizer didn't run (non-English/legacy/failure, or a
  // resumed session that never carried it — see the resume-path load effect
  // above), in which case this falls back to the EXACT pre-Phase-11
  // hardcoded phrase sequence, unchanged. Extracted out of
  // `startWelcomeSequence` so the warm-up turn below can speak the SAME
  // greeting exactly once, ahead of either the warm-up prompt or question 1
  // — never both.
  const speakGreeting = useCallback(async (topic: string) => {
    const presentation: ConversationPresentationPlan | undefined = interviewData?.presentation;
    if (engineRef.current.enabled) {
      const greeting = getConversationPhrase('greeting', interviewData?.interviewLanguage);
      try {
        await say('greeting', presentation?.acknowledgementText || greeting.text, {
          kind: 'phrase',
          phraseId: presentation?.acknowledgementPhraseId || greeting.phraseId,
        });
      } catch {
        // The caller always proceeds.
      }
      return;
    }
    try {
      if (presentation?.acknowledgementText) {
        await speak(presentation.acknowledgementText);
      } else {
        const lang = interviewData?.interviewLanguage;
        await speak(getInterviewPhrase('welcome', lang, { topic }));
        await speak(getInterviewPhrase('intro', lang));
        await speak(getInterviewPhrase('instructions', lang));
        await speak(getInterviewPhrase('begin', lang));
      }
    } catch {
      // Fall through even when TTS is unavailable — the caller always
      // proceeds regardless.
    }
  }, [speak, say, interviewData]);

  const startWelcomeSequence = useCallback(async (topic: string, questionText: string) => {
    presentationStartInterview();
    await speakGreeting(topic);
    const presentation: ConversationPresentationPlan | undefined = interviewData?.presentation;
    if (isMountedRef.current) await askCurrentQuestion(presentation?.spokenQuestionText || questionText, { questionNumber: currentQuestionNumber });
  }, [speakGreeting, interviewData, askCurrentQuestion, presentationStartInterview, currentQuestionNumber]);

  // Phase 11 (11A) — the optional warm-up turn. Speaks the SAME greeting as
  // `startWelcomeSequence`, then the server-provided, deterministic
  // `warmUpPrompt` (a plain string — never routed through
  // `ConversationPresentationPlan`), then hands off to the existing mic/
  // typed-answer UI via `isWarmUpTurn`/`warmUpDisplayText`. The captured
  // answer is intercepted at the top of `handleAnswerCompleteRef` below and
  // sent to the separate warmup-answer endpoint — this function itself never
  // touches `questions[]`/`currentQuestion`/`totalQuestions`.
  const beginWarmUpTurn = useCallback(async (topic: string, warmUpPrompt: string) => {
    presentationStartInterview();
    await speakGreeting(topic);
    if (!isMountedRef.current) return;
    setIsWarmUpTurn(true);
    setWarmUpDisplayText(warmUpPrompt);
    // Reuses `askCurrentQuestion` (the SAME beginAsking -> speak ->
    // presentationQuestionSpoken sequence every real question already uses)
    // purely for its state-machine/staleness-guard mechanics — WELCOME ->
    // ASKING_QUESTION -> LISTENING is exactly the transition that already
    // surfaces the mic/typed-answer controls, so the warm-up turn needs no
    // new UI state of its own. `currentQuestion` state itself is left
    // untouched (still holds the real question 1 text) — only
    // `warmUpDisplayText`/`isWarmUpTurn` (read at the JSX render site) show
    // the prompt instead of the question while this turn is active.
    await askCurrentQuestion(warmUpPrompt, { warmUp: true });
  }, [speakGreeting, askCurrentQuestion, presentationStartInterview]);

  const handleStartInterview = useCallback(async () => {
    if (interviewStarted || !interviewData || !currentQuestion) return;
    setInterviewStarted(true);
    const eng = engineRef.current;
    if (eng.enabled) {
      eng.start();
      const lang = interviewData?.interviewLanguage;
      // Fixed phrases are reusable server audio: warm them once (reminders only play in conversational mode).
      const warm = eng.state.mode === 'conversational' ? [getReminderPhrase(0, lang), getReminderPhrase(1, lang)] : [];
      for (const p of [...warm, getConversationPhrase('closing', lang)]) {
        eng.prefetch({ kind: 'phrase', phraseId: p.phraseId }, p.text);
      }
      // Ask for the microphone inside this click (user gesture) without delaying the greeting.
      if (eng.state.mode === 'conversational' && eng.settings?.autoListen) void eng.acquireMic();
    }
    const warmUpPrompt: string | undefined = interviewData?.warmUpPrompt;
    if (warmUpPrompt) {
      await beginWarmUpTurn(interviewData.topic, warmUpPrompt);
    } else {
      await startWelcomeSequence(interviewData.topic, currentQuestion);
    }
  }, [interviewStarted, interviewData, currentQuestion, beginWarmUpTurn, startWelcomeSequence]);

  handleAnswerCompleteRef.current = async (answer: string, duration: number, submittedDetectedConcepts?: string[]) => {
    // IX2: a synchronous in-flight guard — `isProcessing` is render state, so two
    // submissions in the same tick (double click, auto-complete racing Stop) both saw false.
    if (!interviewId || isProcessing || submitInFlightRef.current) return;
    const submitSource = submitSourceRef.current;
    submitSourceRef.current = 'manual';
    const normalizedAnswer = answer.trim();
    if (normalizedAnswer.length < 3) {
      // Presentation state never left LISTENING/ERROR_RECOVERY for this
      // path — nothing to transition.
      setSubmissionError('Please provide a longer answer before submitting.');
      engineRef.current.submitRejected();
      return;
    }
    submitInFlightRef.current = true;
    const eng = engineRef.current;
    if (eng.enabled) eng.submitStarted(submitSource);

    // Phase 11 (11A) — the warm-up turn's answer never reaches
    // `submitAnswer`/the main presentation-state reducer at all: it goes to
    // the separate, best-effort `warmup-answer` endpoint, then hands off
    // straight into question 1 exactly as the no-warm-up path already does.
    // A failure here is non-critical (matches the endpoint's own best-effort
    // memory-extraction contract) — the interview always proceeds.
    if (isWarmUpTurn) {
      setSubmissionError('');
      setIsProcessing(true);
      try {
        await interviewApi.submitWarmUpAnswer({ interviewId, answer: normalizedAnswer, duration });
      } catch (error) {
        console.error('[InterviewScreen] Warm-up answer submission failed (non-critical):', error);
      } finally {
        submitInFlightRef.current = false;
        if (isMountedRef.current) setIsProcessing(false);
      }
      if (!isMountedRef.current) return;
      setIsWarmUpTurn(false);
      setWarmUpDisplayText('');
      setTypedAnswer('');
      clearSpeechError();
      if (eng.enabled) eng.submitSettled(true);
      // The greeting was already spoken once ahead of the warm-up prompt —
      // proceed straight into question 1 (already in `currentQuestion`
      // state), never re-greeting.
      await askCurrentQuestion(currentQuestion, { questionNumber: currentQuestionNumber });
      return;
    }

    setSubmissionError('');
    setIsProcessing(true);
    // A new submit attempt (first try OR a retry after a failed one) means
    // any still-playing/queued lead-in audio from a prior, now-abandoned
    // turn must stop immediately rather than linger into this one.
    audioPlaybackQueue.cancel();
    if (eng.enabled) eng.interruptAudio();
    beginAnswerFinalizing();
    // requestGeneration is this specific submit attempt's identity — every
    // async continuation below (including the bounded 409 retry loop) must
    // check it's still current before touching component state, so a
    // response for a submission the candidate has since abandoned (exit/
    // retry) can never resurrect stale UI. See useInterviewPresentationState.ts.
    const requestGeneration = beginRequest();

    // A concurrent submission for the same question (double-click, or a retry
    // racing the still-in-flight original) is rejected server-side with a
    // transient 409 ANSWER_PROCESSING_IN_PROGRESS rather than a hard failure.
    // Automatically retry a few times with a short delay so the user sees a
    // brief "still processing" state instead of an alarming error.
    const MAX_PROCESSING_RETRIES = 3;
    const PROCESSING_RETRY_DELAY_MS = 1500;

    const attemptSubmit = async (attempt: number): Promise<void> => {
      try {
        // Phase 13 (13B) — `performance.now()` (monotonic, client-only) on
        // both sides of the ONE opaque server round-trip; this deliberately
        // never attempts to attribute sub-durations inside the server call
        // (per the master prompt's "measure this whole span as ONE
        // client-side duration" rule) and never mixes this with any
        // server-reported timestamp.
        const roundTripStartedAt = performance.now();
        const response = await interviewApi.submitAnswer({
          interviewId,
          answer: normalizedAnswer,
          duration,
          questionNumber: currentQuestionNumber,
          detectedConcepts: submittedDetectedConcepts && submittedDetectedConcepts.length > 0 ? submittedDetectedConcepts : undefined,
        });
        const roundTripMs = performance.now() - roundTripStartedAt;
        telemetry.record('ANSWER_ROUND_TRIP_MEASURED', {
          questionNumber: currentQuestionNumber || undefined,
          data: { durationMs: Math.round(roundTripMs), latencyTier: getLatencyTier(roundTripMs).tier, attempt },
        });

        if (!isMountedRef.current || !isRequestCurrent(requestGeneration)) return;

        setTypedAnswer('');
        clearSpeechError();

        const lang = interviewData?.interviewLanguage;
        const isCompleted = response.data.interview.isCompleted;

        if (eng.enabled) eng.submitSettled(true);
        if (isCompleted) {
          submitSucceededCompleted(requestGeneration);
        } else if (response.data.nextQuestion) {
          // Phase 7D — the ONLY point real question text ever exists (the
          // HTTP response IS decision+generation combined, per Phase 6).
          // Make it visible immediately: this happens BEFORE any TTS below,
          // not gated behind the "thank you"/transition phrases finishing.
          const nextQ = response.data.nextQuestion.question;
          const nextContext: PredictiveBranchQuestionContext = {
            expectedPoints: response.data.nextQuestion.expectedPoints,
            followUpTopics: response.data.nextQuestion.followUpTopics,
          };

          // 7C — bookkeeping only, see predictiveBranches.ts: comparing the
          // REAL next question against what was speculated while the
          // candidate was still answering. Recomputed once more here from
          // the final (post-stopListening) concept list so the very last
          // debounce window's concepts aren't missed, without adding a
          // second debounce timer.
          const branchesAtSubmit = derivePredictiveBranches(
            submittedDetectedConcepts && submittedDetectedConcepts.length > 0 ? submittedDetectedConcepts : detectedConcepts,
            currentQuestionContext,
            Date.now()
          );
          matchedBranchRef.current = matchPreparedBranch(branchesAtSubmit, {
            question: nextQ,
            expectedPoints: nextContext.expectedPoints,
            followUpTopics: nextContext.followUpTopics,
          });

          setCurrentQuestion(nextQ);
          setCurrentQuestionNumber(response.data.interview.currentQuestion);
          setCurrentQuestionContext(nextContext);

          const nextQuestionGeneration = submitSucceededNextQuestion(requestGeneration);
          questionTextAvailable(requestGeneration, nextQuestionGeneration);
          // Consolidate into one continuous "asking" presentation for the
          // filler phrase below through the real question — audio really is
          // playing back-to-back for this whole span, so this is a more
          // truthful single signal than showing "preparing" while the
          // avatar is already audibly speaking.
          beginAsking();
        } else {
          setSubmissionError('Your answer was saved, but the next question is not ready. Reload this interview to recover safely.');
          submitFailed(requestGeneration);
          if (eng.enabled) eng.submitSettled(false);
          return;
        }

        if (isCompleted) {
          // Phase 11 — the server-driven, mode-aware closing sign-off
          // (ConversationHumanizerService.buildClosingPresentationPlan,
          // English-only) replaces the old hardcoded thankYou/
          // congratulations/reportReady sequence whenever it's present.
          // Additive/optional: absent -> the EXACT pre-Phase-11 fallback
          // phrasing below, unchanged.
          const closing = response.data.presentation;
          if (eng.enabled) {
            eng.close();
            const closingPhrase = getConversationPhrase('closing', lang);
            try {
              await say('closing', closing?.spokenQuestionText || closingPhrase.text, {
                kind: 'phrase',
                phraseId: closing?.acknowledgementPhraseId || closingPhrase.phraseId,
              });
            } catch {
              // Navigation to the report is the important part.
            }
            if (isMountedRef.current) eng.closed();
          } else if (closing?.spokenQuestionText) {
            try {
              await speak(closing.spokenQuestionText);
            } catch {
              // Keep progressing even if voice output fails — text is already visible above.
            }
          } else {
            try {
              await speak(getInterviewPhrase('thankYou', lang));
            } catch {
              // Keep progressing even if voice output fails — text is already visible above.
            }
            try {
              await speak(getInterviewPhrase('congratulations', lang));
              await speak(getInterviewPhrase('reportReady', lang));
            } catch {
              // Navigation to the report is the important part.
            }
          }
          // Phase 10A — the closing narration has now genuinely finished:
          // advance CLOSING -> COMPLETED so the avatar's video/state (which
          // showed SPEAKING throughout the three phrases above, not the
          // static COMPLETED visual) settles back to idle before navigating
          // away. Generation-guarded like every other resumed-after-await
          // action here — a late/stale call is a silent no-op.
          if (isMountedRef.current && isRequestCurrent(requestGeneration)) closingSpoken(requestGeneration);
          // Phase 13 (13B) — flush any still-buffered telemetry before
          // navigating away; best-effort/fire-and-forget, never awaited.
          telemetry.flush();
          if (isMountedRef.current) window.setTimeout(() => navigate(`/report/${interviewId}`), 800);
          return;
        }

        if (response.data.nextQuestion) {
          if (!isMountedRef.current || !isRequestCurrent(requestGeneration)) return;
          // Phase 8 — presentation is additive/optional: absent means an
          // older/degraded response, which falls back to the EXACT
          // pre-Phase-8 generic thank-you + transition phrasing inside
          // speakPresentationSequence itself.
          await speakPresentationSequence(response.data.presentation, response.data.nextQuestion.question, lang, requestGeneration, response.data.interview.currentQuestion);
        }
      } catch (error: any) {
        if (error?.code === 'ANSWER_PROCESSING_IN_PROGRESS' && attempt < MAX_PROCESSING_RETRIES) {
          // Stay in the ACKNOWLEDGING/THINKING presentation — this is not a
          // failure, just a brief wait for the in-flight submission to
          // finish. The latency-tier tick loop (7B) may naturally escalate
          // the neutral "still thinking" treatment while this loop waits;
          // it never gates this loop's own timing.
          await new Promise((resolve) => window.setTimeout(resolve, PROCESSING_RETRY_DELAY_MS));
          if (!isMountedRef.current || !isRequestCurrent(requestGeneration)) return;
          await attemptSubmit(attempt + 1);
          return;
        }
        if (!isMountedRef.current || !isRequestCurrent(requestGeneration)) return;
        setSubmissionError(error?.message || 'We could not process your answer. Please try again.');
        submitFailed(requestGeneration);
        if (eng.enabled) eng.submitSettled(false);
      }
    };

    try {
      await attemptSubmit(1);
    } finally {
      submitInFlightRef.current = false;
      if (isMountedRef.current) setIsProcessing(false);
    }
  };

  const handleStartAnswer = () => {
    setSubmissionError('');
    setUseTypedAnswer(false);
    if (conversational && engine.state.micStatus === 'granted') {
      // Conversational mode: the engine opens the answer and starts recognition itself.
      engine.manualListen();
      return;
    }
    const started = startListening();
    if (!started) setUseTypedAnswer(true);
    else if (ix2) engine.manualListen();
  };

  const handleStopAnswer = () => {
    submitSourceRef.current = 'manual';
    stopListening();
  };

  const handleTypeInstead = () => {
    if (ix2) {
      speechHook.abortListening();
      engine.captureLost();
    }
    setUseTypedAnswer(true);
    setSubmissionError('');
  };

  const handleTypedSubmit = async () => {
    const normalized = typedAnswer.trim();
    if (normalized.length < 3) {
      setSubmissionError('Please type at least a few words before submitting.');
      return;
    }
    submitSourceRef.current = 'typed';
    await handleAnswerCompleteRef.current?.(normalized, 0, detectedConcepts);
  };

  // ---- Interview Experience 2.0: recognition follows the engine ---------------------------
  // Recognition runs only in an open conversational capture phase while NO interviewer audio
  // plays; it is suspended (not closed) during a reminder and resumed afterwards.
  const autoStartedRef = useRef(false);
  const recognitionShouldRun = engine.recognitionShouldRun && !useTypedAnswer;
  useEffect(() => {
    if (!conversational) return;
    if (recognitionShouldRun) {
      if (!speechHook.isListeningNow()) {
        const ok = speechHook.startListening({ keepAlive: true });
        if (ok) autoStartedRef.current = true;
        else engine.captureLost();
      } else {
        speechHook.resumeListening();
      }
    } else if (enginePhase === 'prompting') {
      speechHook.suspendListening();
    } else if ((enginePhase === 'manual' || enginePhase === 'exited') && autoStartedRef.current && speechHook.isListeningNow()) {
      // Mode switched / typing chosen before any answer: close without submitting.
      autoStartedRef.current = false;
      speechHook.abortListening();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversational, recognitionShouldRun, enginePhase]);

  // A new conversational turn listens again even if the previous answer was typed.
  useEffect(() => {
    if (conversational && enginePhase === 'listening' && useTypedAnswer && speechSupported) setUseTypedAnswer(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversational, enginePhase]);

  // Recognition ended for good (error, or Stop with too little speech) while capturing: manual controls take over.
  useEffect(() => {
    if (!ix2) return;
    if (!CAPTURE_PHASES.has(enginePhase)) {
      if (enginePhase !== 'manual') autoStartedRef.current = false;
      return;
    }
    if (!isListening && !speechHook.isListeningNow() && autoStartedRef.current) {
      autoStartedRef.current = false;
      engine.captureLost();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ix2, isListening, enginePhase]);

  const getPhaseLabel = (p: InterviewPhase): string => {
    switch (p) {
      case 'READY': return 'Ready';
      case 'WELCOME': return 'Welcoming you';
      case 'QUESTION': return 'Asking question';
      case 'LISTENING': return useTypedAnswer ? 'Waiting for your answer' : 'Listening';
      case 'PROCESSING': return 'Reviewing your answer';
      case 'NEXT_QUESTION': return 'Preparing next question';
      case 'COMPLETED': return 'Interview complete';
      default: return '';
    }
  };

  const getPhaseChipClass = (p: InterviewPhase): string => {
    if (p === 'LISTENING' || p === 'COMPLETED') return 'badge-success';
    if (p === 'PROCESSING') return 'badge-warning';
    return 'badge-info';
  };

  if (loadError) {
    return (
      <div className={`${NIGHT_ROOM} flex flex-col items-center justify-center px-4 text-center`}>
        <AlertCircle size={36} className="text-mentor-error mb-3" />
        <p className="text-base font-semibold text-mentor-text mb-1.5">Unable to load interview</p>
        <p className="text-sm text-mentor-text-secondary mb-5 max-w-sm">{loadError}</p>
        <div className="flex gap-3">
          <button onClick={() => window.location.reload()} className="btn btn-secondary">Try Again</button>
          <button onClick={() => navigate('/history')} className="btn btn-primary">Interview History</button>
        </div>
      </div>
    );
  }

  if (!interviewData || !currentQuestion) {
    return (
      <div className={`${NIGHT_ROOM} flex flex-col items-center justify-center px-4`}>
        <Loader2 className="w-10 h-10 text-future-violet animate-spin mb-4" />
        <p className="text-base font-semibold text-mentor-text mb-1">Loading interview...</p>
        <p className="text-sm text-mentor-text-secondary">Preparing your interview experience</p>
      </div>
    );
  }

  const showQuestion = phase !== 'READY' && phase !== 'WELCOME' && phase !== 'COMPLETED' && !!currentQuestion;
  const progressLabel = isWarmUpTurn ? 'Warm-up' : `Question ${currentQuestionNumber} of ${totalQuestions}`;
  const progressPercent = isWarmUpTurn ? 0 : totalQuestions ? (currentQuestionNumber / totalQuestions) * 100 : 0;
  const difficultyLabel = `${interviewData.difficulty?.charAt(0).toUpperCase() + interviewData.difficulty?.slice(1)} Level`;
  // IX2: "the interviewer is speaking" follows real playback events, not the legacy speak() promise.
  const interviewerSpeaking = ix2 ? engine.interviewerAudioActive && !engine.audioBlocked : isSpeaking;
  const showTypedAnswer = phase === 'LISTENING' && !isListening && !interviewerSpeaking && useTypedAnswer;
  const lang = interviewData.interviewLanguage;
  const reminderCaption = ix2 && (enginePhase === 'prompting' || enginePhase === 'silence') && engine.state.remindersPlayed > 0
    ? getReminderPhrase(engine.state.remindersPlayed - 1, lang).text
    : '';
  const recordAvatarTelemetry = (eventType: string, data?: Record<string, string | number | boolean>) =>
    telemetry.record(eventType as any, { questionNumber: currentQuestionNumber || undefined, data });
  const countdownSeconds = engine.countdownMsLeft != null ? Math.max(1, Math.ceil(engine.countdownMsLeft / 1000)) : null;
  const noticeText =
    engine.state.notice === 'mic_denied'
      ? CONVERSATION_UI_TEXT.micDenied
      : engine.state.notice === 'mic_unavailable'
        ? CONVERSATION_UI_TEXT.micUnavailable
        : engine.state.notice === 'recognition_unsupported'
          ? CONVERSATION_UI_TEXT.recognitionUnsupported
          : '';
  // Polite screen-reader announcements of the conversation's turn-taking.
  const liveAnnouncement = !ix2
    ? ''
    : engine.audioBlocked
      ? CONVERSATION_UI_TEXT.autoplayBlocked
      : enginePhase === 'autoSubmitCountdown' && countdownSeconds != null
        ? `Submitting your answer in ${countdownSeconds} seconds. Select I'm not finished to keep answering.`
        : interviewerSpeaking
          ? enginePhase === 'prompting' && reminderCaption
            ? `Interviewer: ${reminderCaption}`
            : 'Interviewer speaking'
          : enginePhase === 'candidateThinking' && engine.state.maybeFinished
            ? 'Paused. Keep talking, or select Stop Answer when you are finished.'
            : engineCapturing
              ? 'Listening'
              : enginePhase === 'submitting'
                ? 'Reviewing your answer'
                : '';
  const ix2VideoState = ix2
    ? deriveConversationalVideoState(engine.state, presentationState, deriveQuestionVisualIntent(currentPresentationType))
    : 'idle';
  const ix2AvatarLabel = !ix2
    ? ''
    : engine.interviewerSpeaking
      ? 'Speaking'
      : engine.state.playback
        ? 'Preparing'
        : engineCapturing
          ? 'Listening'
          : enginePhase === 'submitting' || enginePhase === 'nextQuestion'
            ? 'Thinking'
            : enginePhase === 'completed'
              ? 'Completed'
              : 'Ready';
  const ix2AvatarDot =
    ix2AvatarLabel === 'Listening' ? 'bg-green-400' : ix2AvatarLabel === 'Thinking' ? 'bg-yellow-400' : ix2AvatarLabel === 'Speaking' ? 'bg-future-violet' : 'bg-gray-400';
  const confirmExit = () => {
    if (window.confirm('Exit this interview? Your saved progress will remain in Interview History so you can resume later.')) {
      if (ix2) {
        // Stop the interviewer, close the answer without submitting and release the microphone.
        engine.exit();
        speechHook.abortListening();
      }
      navigate('/history');
    }
  };

  return (
    <div className={`${NIGHT_ROOM} flex flex-col`}>
      {/* Header: brand, interview title and progress, with Exit in the same row (never overlapping the question count). */}
      <header className="w-full bg-future-header border-b border-mentor-border shrink-0">
        <div className="max-w-[1440px] mx-auto px-4 md:px-8 py-3 md:py-4 flex items-center gap-3 md:gap-5">
          <div className="hidden md:flex items-center gap-4 shrink-0">
            <BrandMark size="md" />
            <span className="h-6 w-px bg-mentor-border" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="text-[15px] md:text-lg font-bold text-mentor-text tracking-tight truncate">{interviewData.topic} Interview</h1>
            <p className="text-xs md:text-sm text-mentor-text-secondary truncate">
              <span>{difficultyLabel}</span>
              <span aria-hidden="true"> · </span>
              <span>{progressLabel}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={confirmExit}
            className="btn btn-secondary shrink-0 px-3 md:px-4 py-2 text-xs md:text-sm"
          >
            <X size={16} aria-hidden="true" />
            Exit Interview
          </button>
        </div>
        <div className="h-1 w-full bg-mentor-surface" role="progressbar" aria-label="Interview progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progressPercent)}>
          <div className="h-1 bg-future-violet transition-all duration-500" style={{ width: `${progressPercent}%` }} />
        </div>
      </header>

      <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 md:px-8 py-4 md:py-6 grid grid-cols-1 lg:grid-cols-[minmax(0,2fr)_minmax(320px,1fr)] gap-5 md:gap-6">
        {/* Interviewer and question */}
        <section className="flex flex-col gap-5 min-w-0">
          <div className="relative rounded-2xl md:rounded-3xl overflow-hidden bg-mentor-card border border-mentor-border aspect-[4/3] sm:aspect-video">
            {ix2 ? (
              <ConversationalAvatarStage
                videoState={ix2VideoState}
                label={ix2AvatarLabel}
                dotClass={ix2AvatarDot}
                onTelemetryEvent={recordAvatarTelemetry}
              />
            ) : (
              <InterviewerAvatar
                video={avatarVideo}
                onTelemetryEvent={recordAvatarTelemetry}
              />
            )}
            {/* Solid night backing keeps the phase label readable over any video frame. */}
            <span className="absolute top-3 left-3 md:top-4 md:left-4 rounded-full bg-future-bg/90 p-0.5 shadow-sm">
              <span className={`badge ${getPhaseChipClass(phase)}`} role="status">{getPhaseLabel(phase)}</span>
            </span>
          </div>

          <div className="min-h-[120px]">
            {phase === 'READY' && (
              <div className="flex flex-col items-start gap-3">
                <h2 className="text-xl md:text-2xl font-bold text-mentor-text">Ready to begin?</h2>
                <p className="text-sm md:text-base text-mentor-text-secondary leading-relaxed max-w-2xl">Click Start Interview when you're ready. Your AI interviewer will introduce the session and ask {totalQuestions} questions.</p>
                {conversational && <p className="text-sm text-mentor-text-secondary leading-relaxed max-w-2xl">{CONVERSATION_UI_TEXT.autoListenIntro}</p>}
                <button onClick={handleStartInterview} className="btn btn-accent min-h-[48px] px-6 text-base"><PlayCircle size={18} />Start Interview</button>
              </div>
            )}
            {phase === 'WELCOME' && <div className="flex items-center gap-3"><Loader2 size={22} className="text-future-violet animate-spin" /><p className="text-base font-medium text-mentor-text-secondary">Your interviewer is getting started...</p></div>}
            {phase === 'COMPLETED' && <div className="flex items-center gap-3"><CheckCircle2 size={28} className="text-mentor-success" /><div><h2 className="text-xl font-bold text-mentor-text">Interview complete</h2><p className="text-sm text-mentor-text-secondary">Opening your feedback...</p></div></div>}
            {showQuestion && (
              <div key={isWarmUpTurn ? 'warmup' : `question-${currentQuestionNumber}`}>
                <p className="text-xs font-bold uppercase tracking-[0.08em] text-future-violet mb-2">{isWarmUpTurn ? 'Before we begin' : progressLabel}</p>
                <p className="text-[20px] md:text-[26px] font-bold text-mentor-text leading-snug tracking-[-0.01em]">{isWarmUpTurn ? warmUpDisplayText : currentQuestion}</p>
              </div>
            )}
          </div>
        </section>

        {/* Answer panel */}
        <aside className="flex flex-col gap-4 min-w-0">
          <div className="card p-5 flex-1 min-h-[180px] flex flex-col">
            <div className="flex items-center justify-between gap-3 mb-3">
              <h2 className="text-sm font-bold text-mentor-text">Your answer</h2>
              {isListening && <span className="text-xs font-semibold text-mentor-text-secondary flex items-center gap-1.5"><Mic size={12} className="text-mentor-error" />Live transcript</span>}
            </div>
            {showTypedAnswer ? (
              <div className="flex flex-col flex-1">
                <label htmlFor="typedInterviewAnswer" className="sr-only">Your answer</label>
                <textarea
                  id="typedInterviewAnswer"
                  value={typedAnswer}
                  onChange={(e) => setTypedAnswer(e.target.value)}
                  rows={6}
                  maxLength={5000}
                  placeholder="Type your answer here..."
                  className="input w-full resize-y flex-1 min-h-[140px] text-base"
                  disabled={isProcessing}
                />
                <span className="text-xs text-mentor-text-muted mt-2">{typedAnswer.length}/5000</span>
              </div>
            ) : isListening && currentAnswer ? (
              <p className="text-base text-mentor-text leading-relaxed whitespace-pre-wrap">{currentAnswer}</p>
            ) : (
              <p className="text-sm text-mentor-text-secondary leading-relaxed">
                {isListening ? 'Listening... start speaking and your words will appear here.' : 'Your spoken answer appears here while you talk. You can also type your answer.'}
              </p>
            )}
          </div>

          {ix2 && engine.settings && (engine.settings.allowModeSwitch || engine.settings.autoSubmitAllowed) && (
            <div className="surface-muted p-4 shrink-0 flex flex-col gap-3">
              {engine.settings.allowModeSwitch && (
                <div className="flex items-center justify-between gap-3">
                  <span id="ix2-mode-label" className="text-sm font-semibold text-mentor-text">Hands-free conversation</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={conversational}
                    aria-labelledby="ix2-mode-label"
                    onClick={() => {
                      const next = conversational ? 'manual' : 'conversational';
                      engine.setMode(next);
                      if (next === 'conversational' && engine.state.micStatus === 'unknown' && interviewStarted) void engine.acquireMic();
                    }}
                    className={`btn ${conversational ? 'btn-primary' : 'btn-secondary'} min-h-[36px] px-3 py-1 text-xs`}
                  >
                    {conversational ? 'On' : 'Off'}
                  </button>
                </div>
              )}
              {engine.settings.autoSubmitAllowed && (
                <div className="flex items-center justify-between gap-3">
                  <span id="ix2-autosubmit-label" className="text-sm font-semibold text-mentor-text">Submit automatically when I stop talking</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={engine.settings.autoSubmit}
                    aria-labelledby="ix2-autosubmit-label"
                    onClick={() => engine.setAutoSubmit(!engine.settings!.autoSubmit)}
                    className={`btn ${engine.settings.autoSubmit ? 'btn-primary' : 'btn-secondary'} min-h-[36px] px-3 py-1 text-xs`}
                  >
                    {engine.settings.autoSubmit ? 'On' : 'Off'}
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="surface-muted p-4 shrink-0">
            <div className="flex items-center gap-2 mb-1.5"><Lightbulb size={16} className="text-future-violet" /><p className="text-sm font-semibold text-mentor-text">Take your time</p></div>
            <p className="text-xs text-mentor-text-secondary leading-relaxed">Structure your answer clearly. Use the microphone or type if speech recognition is unavailable.</p>
          </div>
        </aside>
      </main>

      {/* Controls */}
      <div className="w-full max-w-[1440px] mx-auto px-4 md:px-8 pb-6 md:pb-8 shrink-0" data-conversation-phase={ix2 ? enginePhase : undefined}>
        {(speechError || submissionError) && phase === 'LISTENING' && (
          <div className="alert alert-danger mb-3" role="alert">
            <AlertCircle size={16} className="mt-0.5 shrink-0" />
            <p className="m-0">{submissionError || speechError}</p>
          </div>
        )}

        {ix2 && <p className="sr-only" aria-live="polite" aria-atomic="true">{liveAnnouncement}</p>}
        {ix2 && noticeText && phase === 'LISTENING' && (
          <div className="alert alert-warning mb-3">
            <AlertCircle size={16} className="mt-0.5 shrink-0" />
            <p className="m-0">{noticeText}</p>
          </div>
        )}
        {ix2 && engine.audioBlocked && (
          <div className="flex items-center justify-center flex-wrap gap-3 mb-3">
            <span className="text-sm text-mentor-text-secondary">{CONVERSATION_UI_TEXT.autoplayBlocked}</span>
            <button type="button" onClick={() => engine.resumeBlockedAudio()} className="btn btn-accent min-h-[44px] px-5"><Volume2 size={16} />Tap to hear the interviewer</button>
            <button type="button" onClick={() => engine.skipBlockedAudio()} className="btn btn-secondary min-h-[44px] px-5">Continue without audio</button>
          </div>
        )}
        {reminderCaption && enginePhase === 'prompting' && (
          <p className="text-sm text-center text-mentor-text-secondary mb-2">“{reminderCaption}”</p>
        )}

        <div className="min-h-[56px] flex items-center justify-center">
          {phase === 'LISTENING' && !isListening && !interviewerSpeaking && !useTypedAnswer && !(conversational && engineCapturing) && (
            <div className="flex items-center justify-center flex-wrap gap-3">
              <button onClick={() => { setUseTypedAnswer(true); setSubmissionError(''); }} disabled={isProcessing} className="btn btn-secondary min-h-[48px] px-5"><Keyboard size={17} />Type Answer</button>
              <button onClick={handleStartAnswer} disabled={isProcessing} className="btn btn-accent min-h-[48px] px-7 text-base"><Mic size={18} />Start Answer</button>
            </div>
          )}

          {showTypedAnswer && (
            <div className="flex items-center justify-center flex-wrap gap-3">
              {speechSupported && <button type="button" onClick={() => { setUseTypedAnswer(false); clearSpeechError(); setSubmissionError(''); }} className="btn btn-secondary min-h-[48px]"><Mic size={16} />Use Microphone</button>}
              <button type="button" onClick={handleTypedSubmit} disabled={isProcessing || typedAnswer.trim().length < 3} className="btn btn-accent min-h-[48px] px-7 text-base">Submit Answer</button>
            </div>
          )}

          {isListening && enginePhase === 'autoSubmitCountdown' && countdownSeconds != null && (
            <div className="flex flex-col items-center gap-2">
              <p className="text-sm font-semibold text-mentor-text">Submitting your answer in {countdownSeconds} s</p>
              <div className="flex items-center justify-center flex-wrap gap-3">
                <button type="button" onClick={() => engine.cancelAutoSubmit()} className="btn btn-secondary min-h-[48px] px-5">I'm not finished</button>
                <button onClick={handleStopAnswer} className="btn btn-danger min-h-[48px] px-7"><Square size={16} />Stop Answer</button>
              </div>
            </div>
          )}
          {isListening && !(enginePhase === 'autoSubmitCountdown' && countdownSeconds != null) && (
            <div className="flex flex-col items-center gap-2">
              <div className="flex items-center justify-center flex-wrap gap-3">
                {conversational && <button type="button" onClick={handleTypeInstead} className="btn btn-secondary min-h-[48px] px-5"><Keyboard size={17} />Type Instead</button>}
                <button onClick={handleStopAnswer} disabled={isProcessing} className="btn btn-danger min-h-[48px] px-7"><Square size={16} />Stop Answer</button>
              </div>
              <span className="text-xs text-mentor-text-secondary flex items-center gap-1.5">
                <Mic size={12} className="text-mentor-error" />
                {ix2 && enginePhase === 'candidateThinking' && engine.state.maybeFinished
                  ? 'Finished? Select Stop Answer, or keep talking.'
                  : enginePhase === 'prompting'
                    ? 'Your interviewer is prompting you...'
                    : 'Listening...'}
              </span>
            </div>
          )}
          {phase === 'PROCESSING' && <div className="inline-flex items-center gap-2.5 px-6 py-2.5 rounded-full bg-mentor-surface text-mentor-text-secondary text-sm font-medium"><Loader2 size={16} className="animate-spin" />Reviewing your answer...</div>}
          {interviewerSpeaking && !isListening && phase !== 'PROCESSING' && <div className="inline-flex items-center gap-2 text-sm font-medium text-future-violet"><Volume2 size={16} />Interviewer is speaking</div>}
          {phase === 'READY' && <p className="text-sm text-mentor-text-secondary text-center">Click Start Interview above to begin.</p>}
        </div>
      </div>
    </div>
  );
};

export default InterviewScreen;
