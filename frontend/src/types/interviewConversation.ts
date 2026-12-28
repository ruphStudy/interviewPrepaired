/**
 * Interview Experience 2.0 — shared contract types between the backend
 * conversation settings / interviewer-audio endpoint (X1) and the frontend
 * conversation engine (X2). Mirrors backend/src/constants/interviewConversation.ts
 * and backend/src/services/InterviewAudioService.ts field-for-field.
 */

export type InterviewConversationMode = 'conversational' | 'manual';

export interface InterviewConversationSettings {
  /** Default mode for this interview. */
  mode: InterviewConversationMode;
  /** Candidate may switch conversational <-> manual. */
  allowModeSwitch: boolean;
  /** Enter listening automatically after interviewer audio ends (needs mic permission). */
  autoListen: boolean;
  /** Silence allowed after the question before the first reminder (default 12000). */
  thinkingGraceMs: number;
  /** Further reminder delays after the first (default [20000]). */
  reminderDelaysMs: number[];
  /** Default 2. */
  maxReminders: number;
  /** Pause after speech that counts as "maybe finished" (default 3500); never submits by itself. */
  endOfSpeechSilenceMs: number;
  /** Optional automatic answer completion (default false). When the policy forbids it this is always false. */
  autoSubmit: boolean;
  /** Continuous silence after speech before auto-complete when autoSubmit (default 7000, min 4000). */
  autoSubmitSilenceMs: number;
  /** Auto-complete only after at least this much detected speech (default 2000). */
  minSpeechMsForAutoSubmit: number;
  /**
   * Whether the assessment policy permits autoSubmit at all. Additive helper so a
   * stored per-user preference can be honoured only within what the policy allows.
   * Optional: absent means "only if autoSubmit is already true".
   */
  allowAutoSubmit?: boolean;
}

/** Client-side defaults, identical to the backend defaults. Used only when the server omits settings (older backend). */
export const DEFAULT_INTERVIEW_CONVERSATION_SETTINGS: InterviewConversationSettings = {
  mode: 'conversational',
  allowModeSwitch: true,
  autoListen: true,
  thinkingGraceMs: 12000,
  reminderDelaysMs: [20000],
  maxReminders: 2,
  endOfSpeechSilenceMs: 3500,
  autoSubmit: false,
  autoSubmitSilenceMs: 7000,
  minSpeechMsForAutoSubmit: 2000,
  allowAutoSubmit: true,
};

/**
 * Fixed reminder phrases (backend PHRASE_LIBRARY category REMINDER), in the
 * order the engine should use them. Request them as
 * `{ kind: 'phrase', phraseId }`; the server returns the localized text.
 */
export const INTERVIEW_REMINDER_PHRASE_IDS = [
  'reminder_take_your_time',
  'reminder_im_listening',
  'reminder_start_familiar_part',
  'reminder_type_if_preferred',
] as const;

/**
 * `questionIndex` is 0-based into the interview's questions (the session's
 * `currentQuestionIndex`). The server refuses an index beyond the current
 * question, so only the current (or an earlier) question can be prefetched.
 */
export type InterviewAudioSegment =
  | { kind: 'question'; questionIndex: number }
  | { kind: 'phrase'; phraseId: string };

export type InterviewAudioSource = 'cache' | 'generated' | 'asset' | 'browser_fallback';

export interface ResolvedInterviewAudio {
  source: InterviewAudioSource;
  /** Browser-fetchable signed URL; absent for browser_fallback. */
  url?: string;
  mimeType?: string;
  voice?: string;
  language: string;
  durationMs?: number;
  /** The exact text the audio speaks (for captions and the speechSynthesis fallback). */
  text: string;
  /** Why browser_fallback was chosen (provider_disabled, provider_error, budget_exceeded, network_error, ...). */
  reason?: string;
}
