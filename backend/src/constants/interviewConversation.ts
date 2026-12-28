/**
 * Interview Experience 2.0 — conversation settings (contract §1, mirrored by
 * frontend/src/types/interviewConversation.ts).
 *
 * Server defaults below, with OPTIONAL env overrides that are validated and
 * clamped (a malformed value falls back to the default, an out-of-range value
 * is clamped into range — never NaN, never a negative timer). Env is read at
 * call time so a deployment change needs no code change.
 *
 * Assessment policy:
 * - practice (no organizationId): conversational, allowModeSwitch, autoSubmit off by default;
 * - institute assignment: optional template `conversationPolicy`
 *   ({ defaultMode?, allowModeSwitch?, allowAutoSubmit? }); absent = the practice defaults;
 * - employer hiring assessment: never returned on that flow (text-only); resolved defensively as manual.
 * When `allowAutoSubmit` is false, `autoSubmit` is always false.
 */

export const INTERVIEW_CONVERSATION_MODE_VALUES = ['conversational', 'manual'] as const;
export type InterviewConversationMode = (typeof INTERVIEW_CONVERSATION_MODE_VALUES)[number];

export interface InterviewConversationSettings {
  mode: InterviewConversationMode;
  allowModeSwitch: boolean;
  autoListen: boolean;
  thinkingGraceMs: number;
  reminderDelaysMs: number[];
  maxReminders: number;
  endOfSpeechSilenceMs: number;
  autoSubmit: boolean;
  autoSubmitSilenceMs: number;
  minSpeechMsForAutoSubmit: number;
  /** Additive: whether the policy permits autoSubmit at all (bounds a stored per-user preference). */
  allowAutoSubmit: boolean;
}

/** Institute template policy (API-settable only, no UI). Every field optional. */
export interface InterviewConversationPolicy {
  defaultMode?: InterviewConversationMode;
  allowModeSwitch?: boolean;
  allowAutoSubmit?: boolean;
}

export const DEFAULT_INTERVIEW_CONVERSATION_SETTINGS: Readonly<InterviewConversationSettings> = Object.freeze({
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
});

/** Inclusive bounds for every numeric setting (env overrides are clamped into these). */
export const INTERVIEW_CONVERSATION_BOUNDS = Object.freeze({
  thinkingGraceMs: { min: 3000, max: 120000 },
  reminderDelayMs: { min: 3000, max: 180000 },
  reminderDelaysMaxCount: 5,
  maxReminders: { min: 0, max: 5 },
  endOfSpeechSilenceMs: { min: 1000, max: 15000 },
  autoSubmitSilenceMs: { min: 4000, max: 60000 },
  minSpeechMsForAutoSubmit: { min: 500, max: 30000 },
});

type Env = Record<string, string | undefined>;

function clampInt(raw: string | undefined, fallback: number, bounds: { min: number; max: number }): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(bounds.max, Math.max(bounds.min, Math.round(value)));
}

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  const v = raw.trim().toLowerCase();
  if (v === 'true' || v === '1' || v === 'yes') return true;
  if (v === 'false' || v === '0' || v === 'no') return false;
  return fallback;
}

function parseMode(raw: string | undefined, fallback: InterviewConversationMode): InterviewConversationMode {
  const v = raw?.trim().toLowerCase();
  return v === 'conversational' || v === 'manual' ? v : fallback;
}

function parseDelays(raw: string | undefined, fallback: number[]): number[] {
  if (raw === undefined || raw.trim() === '') return [...fallback];
  const parts = raw
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map(Number);
  if (parts.length === 0 || parts.some((n) => !Number.isFinite(n))) return [...fallback];
  const { min, max } = INTERVIEW_CONVERSATION_BOUNDS.reminderDelayMs;
  return parts.slice(0, INTERVIEW_CONVERSATION_BOUNDS.reminderDelaysMaxCount).map((n) => Math.min(max, Math.max(min, Math.round(n))));
}

/**
 * Platform-wide base settings: defaults + validated/clamped env overrides.
 * Env: INTERVIEW_CONVERSATION_DEFAULT_MODE, INTERVIEW_AUTO_LISTEN,
 * INTERVIEW_THINKING_GRACE_MS, INTERVIEW_REMINDER_DELAYS_MS (comma list),
 * INTERVIEW_MAX_REMINDERS, INTERVIEW_END_OF_SPEECH_SILENCE_MS,
 * INTERVIEW_AUTO_SUBMIT_DEFAULT, INTERVIEW_AUTO_SUBMIT_SILENCE_MS,
 * INTERVIEW_MIN_SPEECH_MS_FOR_AUTO_SUBMIT.
 */
export function getBaseConversationSettings(env: Env = process.env): InterviewConversationSettings {
  const d = DEFAULT_INTERVIEW_CONVERSATION_SETTINGS;
  const b = INTERVIEW_CONVERSATION_BOUNDS;
  return {
    mode: parseMode(env.INTERVIEW_CONVERSATION_DEFAULT_MODE, d.mode),
    allowModeSwitch: d.allowModeSwitch,
    autoListen: parseBool(env.INTERVIEW_AUTO_LISTEN, d.autoListen),
    thinkingGraceMs: clampInt(env.INTERVIEW_THINKING_GRACE_MS, d.thinkingGraceMs, b.thinkingGraceMs),
    reminderDelaysMs: parseDelays(env.INTERVIEW_REMINDER_DELAYS_MS, d.reminderDelaysMs),
    maxReminders: clampInt(env.INTERVIEW_MAX_REMINDERS, d.maxReminders, b.maxReminders),
    endOfSpeechSilenceMs: clampInt(env.INTERVIEW_END_OF_SPEECH_SILENCE_MS, d.endOfSpeechSilenceMs, b.endOfSpeechSilenceMs),
    autoSubmit: parseBool(env.INTERVIEW_AUTO_SUBMIT_DEFAULT, d.autoSubmit),
    autoSubmitSilenceMs: clampInt(env.INTERVIEW_AUTO_SUBMIT_SILENCE_MS, d.autoSubmitSilenceMs, b.autoSubmitSilenceMs),
    minSpeechMsForAutoSubmit: clampInt(env.INTERVIEW_MIN_SPEECH_MS_FOR_AUTO_SUBMIT, d.minSpeechMsForAutoSubmit, b.minSpeechMsForAutoSubmit),
    allowAutoSubmit: d.allowAutoSubmit,
  };
}

export type ConversationSettingsContext =
  | { kind: 'practice' }
  | { kind: 'institute'; policy?: InterviewConversationPolicy | null }
  | { kind: 'employer' };

/** Pure: base settings narrowed by the assessment policy. Never widens beyond the base. */
export function resolveConversationSettings(
  context: ConversationSettingsContext,
  env: Env = process.env
): InterviewConversationSettings {
  const base = getBaseConversationSettings(env);

  if (context.kind === 'employer') {
    // Defensive only: the employer candidate assessment is a typed, text-only flow.
    return { ...base, mode: 'manual', allowModeSwitch: false, autoListen: false, autoSubmit: false, allowAutoSubmit: false };
  }

  if (context.kind === 'institute' && context.policy) {
    const policy = context.policy;
    const allowAutoSubmit = policy.allowAutoSubmit !== false;
    return {
      ...base,
      mode: policy.defaultMode ?? base.mode,
      allowModeSwitch: policy.allowModeSwitch ?? base.allowModeSwitch,
      allowAutoSubmit,
      autoSubmit: allowAutoSubmit ? base.autoSubmit : false,
    };
  }

  return base;
}

/** Normalizes an API-supplied policy object (already shape-validated by the route). Returns undefined for "no policy". */
export function normalizeConversationPolicy(input: unknown): InterviewConversationPolicy | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const raw = input as Record<string, unknown>;
  const policy: InterviewConversationPolicy = {};
  if (raw.defaultMode === 'conversational' || raw.defaultMode === 'manual') policy.defaultMode = raw.defaultMode;
  if (typeof raw.allowModeSwitch === 'boolean') policy.allowModeSwitch = raw.allowModeSwitch;
  if (typeof raw.allowAutoSubmit === 'boolean') policy.allowAutoSubmit = raw.allowAutoSubmit;
  return Object.keys(policy).length > 0 ? policy : undefined;
}
