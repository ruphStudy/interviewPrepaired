import type { InterviewConversationMode, InterviewConversationSettings } from '../../../types/interviewConversation';
import { DEFAULT_INTERVIEW_CONVERSATION_SETTINGS } from '../../../types/interviewConversation';

/**
 * Interview Experience 2.0 — effective conversation settings for one
 * interview: the server's `conversationSettings` (the assessment policy,
 * authoritative) combined with the candidate's stored preference, which may
 * only choose WITHIN what the policy allows:
 *  - mode: the preference applies only when `allowModeSwitch`;
 *  - autoSubmit: never true when the policy forbids it (`allowAutoSubmit === false`,
 *    or absent with the server's `autoSubmit` false).
 * Numbers are re-clamped defensively (the server already validates them).
 */

export interface ConversationPreferences {
  mode?: InterviewConversationMode;
  autoSubmit?: boolean;
}

export interface EffectiveConversationSettings extends InterviewConversationSettings {
  /** Whether the candidate may turn automatic completion on or off. */
  autoSubmitAllowed: boolean;
}

const PREFERENCES_PREFIX = 'enterskill.interviewConversationPrefs.';

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function sanitizeConversationSettings(raw: Partial<InterviewConversationSettings> | null | undefined): InterviewConversationSettings {
  const d = DEFAULT_INTERVIEW_CONVERSATION_SETTINGS;
  const s = raw ?? {};
  const delays = Array.isArray(s.reminderDelaysMs) ? s.reminderDelaysMs : d.reminderDelaysMs;
  const reminderDelaysMs = delays.slice(0, 5).map((v) => clampNumber(v, 5000, 120000, 20000));
  return {
    mode: s.mode === 'manual' || s.mode === 'conversational' ? s.mode : d.mode,
    allowModeSwitch: typeof s.allowModeSwitch === 'boolean' ? s.allowModeSwitch : d.allowModeSwitch,
    autoListen: typeof s.autoListen === 'boolean' ? s.autoListen : d.autoListen,
    thinkingGraceMs: clampNumber(s.thinkingGraceMs, 3000, 120000, d.thinkingGraceMs),
    reminderDelaysMs: reminderDelaysMs.length > 0 ? reminderDelaysMs : [...d.reminderDelaysMs],
    maxReminders: clampNumber(s.maxReminders, 0, 5, d.maxReminders),
    endOfSpeechSilenceMs: clampNumber(s.endOfSpeechSilenceMs, 1000, 15000, d.endOfSpeechSilenceMs),
    autoSubmit: s.autoSubmit === true,
    autoSubmitSilenceMs: clampNumber(s.autoSubmitSilenceMs, 4000, 60000, d.autoSubmitSilenceMs),
    minSpeechMsForAutoSubmit: clampNumber(s.minSpeechMsForAutoSubmit, 0, 30000, d.minSpeechMsForAutoSubmit),
    allowAutoSubmit: typeof s.allowAutoSubmit === 'boolean' ? s.allowAutoSubmit : undefined,
  };
}

export function resolveEffectiveSettings(
  server: Partial<InterviewConversationSettings> | null | undefined,
  prefs: ConversationPreferences = {}
): EffectiveConversationSettings {
  const base = sanitizeConversationSettings(server);
  const mode = base.allowModeSwitch && prefs.mode ? prefs.mode : base.mode;
  // allowAutoSubmit absent: the policy permits it only if the server already enabled it.
  const autoSubmitAllowed = base.allowAutoSubmit === undefined ? base.autoSubmit : base.allowAutoSubmit;
  const autoSubmit = autoSubmitAllowed ? (typeof prefs.autoSubmit === 'boolean' ? prefs.autoSubmit : base.autoSubmit) : false;
  return { ...base, mode, autoSubmit, autoSubmitAllowed };
}

/** Per-user key: the signed-in user's id from the stored session token (no verification needed — it only namespaces a local preference). */
export function currentUserPreferenceKey(): string {
  try {
    const token = localStorage.getItem('authToken');
    const payload = token?.split('.')[1];
    if (payload) {
      const json = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { id?: unknown };
      if (typeof json.id === 'string' && json.id) return json.id;
    }
  } catch {
    // Malformed token: fall through to the shared key.
  }
  return 'anonymous';
}

export function readConversationPreferences(userKey: string = currentUserPreferenceKey()): ConversationPreferences {
  try {
    const raw = localStorage.getItem(PREFERENCES_PREFIX + userKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as ConversationPreferences;
    const prefs: ConversationPreferences = {};
    if (parsed.mode === 'conversational' || parsed.mode === 'manual') prefs.mode = parsed.mode;
    if (typeof parsed.autoSubmit === 'boolean') prefs.autoSubmit = parsed.autoSubmit;
    return prefs;
  } catch {
    return {};
  }
}

export function writeConversationPreferences(prefs: ConversationPreferences, userKey: string = currentUserPreferenceKey()): void {
  try {
    localStorage.setItem(PREFERENCES_PREFIX + userKey, JSON.stringify(prefs));
  } catch {
    // Storage full or disabled: the preference simply does not persist.
  }
}
