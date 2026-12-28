/**
 * Centralized reusable-avatar video configuration.
 *
 * Source video files live in `/Users/.../interviewPrepaired/videofiles`
 * (`script 1.mp4` ... `script 81.mp4`, space-separated). Vite cannot serve
 * files from outside the project, so a frontend-accessible copy of the
 * clips this MVP pool actually uses was copied (filename space removed, no
 * other change) into `frontend/public/videos/avatar/scriptN.mp4` — the
 * standard Vite "static public asset" convention, served as-is at
 * `/videos/avatar/scriptN.mp4`.
 *
 * This is the ONLY file that should ever reference a `scriptN` filename —
 * `InterviewerAvatar.tsx`/`avatarReactionManager.ts`/`InterviewScreen.tsx`
 * only ever deal with the typed `AvatarVideoState`/`QuestionVisualIntent`
 * values below, never a raw path.
 *
 * MVP pool is deliberately a small, reliable subset of the ~80 available
 * clips (per the master spec) — NOT every clip is wired up. Swapping to a
 * future avatar pack (e.g. a different interviewer persona) only requires
 * replacing the `src` values below; nothing else in the avatar system
 * needs to change.
 */

export type AvatarVideoState =
  | 'idle'
  | 'welcome'
  | 'normalQuestion'
  | 'listening'
  | 'waiting'
  | 'thinking'
  | 'acknowledge'
  | 'probe'
  | 'transition'
  | 'clarify'
  | 'challenge'
  | 'callback'
  | 'closing'
  | 'closingNod'
  | 'smile'
  | 'nod'
  /** Interview Experience 2.0 — the interviewer gently prompting a silent candidate (reminder audio playing). */
  | 'reminder';

/** Semantic classification of the CURRENT question, used only to pick which speaking pool to draw from (see QUESTION_INTENT_TO_VIDEO_STATE). Never sent anywhere, never affects question generation/evaluation. */
export type QuestionVisualIntent = 'normal' | 'followUp' | 'topicChange' | 'clarification' | 'challenge' | 'callback';

/**
 * Interview Experience 2.0 — source framing family of a clip, so the
 * conversational stage can show every clip with the SAME subject size and head
 * position (see computeClipFraming). Measured from extracted frames:
 * - squareClose : 1080x1080 @24fps head-and-shoulders close-up (questionspeaking, ready_check_01, script1);
 * - squareMedium: 1080x1080 @24fps upper body with desk (script2..20);
 * - wide        : 1920x1080 @30fps wider shot with a watermark bottom-right and
 *                 occasional door/glass edges at the sides (script21..81) — always cropped in.
 */
export type ClipFramingFamily = 'squareClose' | 'squareMedium' | 'wide';

export interface AvatarClip {
  id: string;
  src: string;
  /** Horizontally mirrors the clip (CSS `scaleX(-1)`) — used for the script76→"right look" substitution (see KNOWN_REPLACEMENTS below). */
  mirrored?: boolean;
  /** Interview Experience 2.0 — framing family used by the conversational stage to normalise camera framing. */
  framing?: ClipFramingFamily;
  /** Interview Experience 2.0 — the clip's own first frame (extracted locally), shown under the video so no blank frame is ever visible. */
  poster?: string;
  /** Interview Experience 2.0 — an optional asset that may not exist; a load/decode failure silently falls back to the next clip. */
  optional?: boolean;
  /**
   * QA-BL-510 — usable end of the clip in seconds: playback loops (or holds)
   * before this point. script57 turns solid white from 10.0 s to its end
   * (15.03 s), which the `waiting` loop previously showed every cycle.
   */
  endAt?: number;
}

/** QA-BL-510 — per-clip usable end, measured with ffmpeg signalstats (YAVG 235 = white) on the source files. */
const CLIP_END_AT: Readonly<Record<string, number>> = { script57: 9.9 };

function framingForScript(scriptNumber: number): ClipFramingFamily {
  if (scriptNumber === 1) return 'squareClose';
  return scriptNumber <= 20 ? 'squareMedium' : 'wide';
}

/** Clips whose first frame exists in public/videos/avatar/posters/<id>.jpg. */
const POSTER_CLIP_IDS: ReadonlySet<string> = new Set(
  ['questionspeaking', 'readycheck01'].concat(
    [1, 2, 7, 9, 11, 20, 21, 22, 23, 24, 27, 28, 29, 37, 39, 47, 48, 51, 53, 57, 63, 65, 67, 70, 71, 72, 73, 74, 78, 79, 80].map((n) => `script${n}`)
  )
);

function posterFor(id: string): string | undefined {
  return POSTER_CLIP_IDS.has(id) ? `/videos/avatar/posters/${id}.jpg` : undefined;
}

function clip(scriptNumber: number, mirrored?: boolean): AvatarClip {
  const id = `script${scriptNumber}`;
  return { id, src: `/videos/avatar/${id}.mp4`, mirrored, framing: framingForScript(scriptNumber), poster: posterFor(id), endAt: CLIP_END_AT[id] };
}

/** Interview Experience 2.0 — a named (non-script) clip. */
function namedClip(id: string, framing: ClipFramingFamily, optional?: boolean): AvatarClip {
  return { id, src: `/videos/avatar/${id}.mp4`, framing, poster: posterFor(id), optional };
}

/**
 * One pool per avatar video state that actually has video (`idle` renders
 * no video — the component's existing static-image fallback covers it).
 * Where a state has multiple clips, `avatarReactionManager` picks randomly
 * and avoids repeating the immediately-previous clip for that state.
 */
export const AVATAR_VIDEO_POOLS: Record<Exclude<AvatarVideoState, 'idle'>, AvatarClip[]> = {
  welcome: [clip(1), clip(2)],
  normalQuestion: [clip(20), clip(21), clip(23)],
  probe: [clip(22), clip(24), clip(27)], // follow-up questions
  transition: [clip(28), clip(29)], // topic change
  clarify: [clip(37), clip(39)],
  challenge: [clip(47), clip(48)],
  callback: [clip(51), clip(53)],
  listening: [clip(70), clip(71), clip(78)],
  thinking: [clip(72), clip(73)],
  acknowledge: [clip(7), clip(9), clip(11)],
  waiting: [clip(57)],
  closing: [clip(63), clip(65), clip(67)],
  closingNod: [clip(80)],
  smile: [clip(79)],
  nod: [clip(74)],
  reminder: [namedClip('readycheck01', 'squareClose')],
};

/**
 * Interview Experience 2.0 — optional dedicated talking loops supplied later by
 * the product owner. They are tried first for every speaking state; a missing
 * or undecodable file is skipped silently (the stage remembers the failure)
 * and the next clip is used: questionspeaking.mp4, then the existing speaking
 * clips of that state.
 */
export const OPTIONAL_TALKING_CLIPS: AvatarClip[] = [1, 2, 3].map((n) => namedClip(`interviewer_talking_0${n}`, 'squareClose', true));
export const CONTINUOUS_SPEAKING_CLIP: AvatarClip = namedClip('questionspeaking', 'squareClose');
/**
 * Optional seamless, closed-mouth listening loop (public/videos/avatar/interviewer_listening_01.mp4, square 1080x1080,
 * close-up framing like questionspeaking, ~10 s, matching first/last frames). Preferred while present; a missing
 * or failing file falls back silently to the existing listening pool (script71/script78).
 */
export const OPTIONAL_LISTENING_CLIP: AvatarClip = namedClip('interviewer_listening_01', 'squareClose', true);

const SPEAKING_STATES = ['normalQuestion', 'probe', 'transition', 'clarify', 'challenge', 'callback'] as const;

/**
 * Interview Experience 2.0 — the conversational room REUSES the existing pools
 * (welcome, listening, thinking, acknowledge, waiting, nod, closing ...).
 * Only speaking changes: [optional talking clips..., questionspeaking, existing
 * clips of that speaking state] as an ORDERED fallback chain (the stage plays
 * the first clip that loads). `reminder` uses ready_check_01 with the
 * continuous speaking chain as fallback.
 */
export const CONVERSATIONAL_VIDEO_POOLS: Record<Exclude<AvatarVideoState, 'idle'>, AvatarClip[]> = {
  ...AVATAR_VIDEO_POOLS,
  ...(Object.fromEntries(
    SPEAKING_STATES.map((st) => [st, [...OPTIONAL_TALKING_CLIPS, CONTINUOUS_SPEAKING_CLIP, ...AVATAR_VIDEO_POOLS[st]]])
  ) as Record<(typeof SPEAKING_STATES)[number], AvatarClip[]>),
  reminder: [namedClip('readycheck01', 'squareClose'), ...OPTIONAL_TALKING_CLIPS, CONTINUOUS_SPEAKING_CLIP],
  // Frame review: script70 shows visible lip movement in 4 of 12 sampled frames (it reads as the
  // interviewer talking over the candidate), has the worst loop seam (PSNR 19 dB) and a glass
  // edge at the side; the conversational listening loop keeps script71/script78 (closed mouth).
  listening: [OPTIONAL_LISTENING_CLIP, ...AVATAR_VIDEO_POOLS.listening.filter((c) => c.id !== 'script70')],
};

/** States whose conversational pool is an ordered fallback chain (play the first clip that works) rather than a random pick. */
export const ORDERED_FALLBACK_STATES: ReadonlySet<AvatarVideoState> = new Set<AvatarVideoState>([...SPEAKING_STATES, 'reminder']);

/** Clips the conversational stage warms up when it mounts (first clip of each high-frequency state; optional clips excluded). */
export const CONVERSATIONAL_PRELOAD_CLIP_IDS: ReadonlySet<string> = new Set<string>(['questionspeaking', 'script1', 'script78', 'script72', 'readycheck01']);

export function getConversationalPoolForState(state: AvatarVideoState): AvatarClip[] {
  if (state === 'idle') return [];
  return CONVERSATIONAL_VIDEO_POOLS[state] ?? [];
}

/**
 * Interview Experience 2.0 — measured framing of each family (fractions of the
 * SOURCE frame): shoulder width relative to source width, head top relative to
 * source height.
 */
export const FRAMING_FAMILIES: Record<ClipFramingFamily, { sourceAspect: number; subjectWidth: number; headTop: number }> = {
  squareClose: { sourceAspect: 1, subjectWidth: 0.86, headTop: 0.03 },
  squareMedium: { sourceAspect: 1, subjectWidth: 0.67, headTop: 0.12 },
  wide: { sourceAspect: 16 / 9, subjectWidth: 0.465, headTop: 0.1 },
};

/** Target on-screen framing: shoulders span this fraction of the stage width; the head top sits this far below the stage top. */
export const FRAMING_TARGET = { subjectWidth: 0.86, headTop: 0.05 } as const;

export interface ClipFramingStyle {
  objectPosition: string;
  transform: string;
  transformOrigin: string;
}

const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;

/**
 * Pure: the CSS (with `object-fit: cover` on the video) that renders a clip of
 * the given family at the target subject size and head position inside a stage
 * of `stageAspect` = height / width. Never zooms below 1, so the stage is always
 * covered (no bars); for wide clips the zoom also crops out the watermark and
 * the side edges.
 */
export function computeClipFraming(family: ClipFramingFamily | undefined, stageAspect: number): ClipFramingStyle {
  const a = Number.isFinite(stageAspect) && stageAspect > 0 ? stageAspect : 9 / 16;
  const f = FRAMING_FAMILIES[family ?? 'wide'];
  const target = FRAMING_TARGET;
  if (f.sourceAspect <= 1 / a) {
    // Source relatively narrower than the stage (square in 16:9 or 4:3): cover fits the width.
    const k = Math.max(1, target.subjectWidth / f.subjectWidth);
    const hiddenRange = Math.max(0, 1 - a);
    const y0 = (target.headTop * a) / k - f.headTop;
    const p = hiddenRange > 0 ? Math.min(1, Math.max(0, -y0 / hiddenRange)) : 0.5;
    return { objectPosition: `50% ${pct(p)}`, transform: `scale(${Math.round(k * 1000) / 1000})`, transformOrigin: '50% 0%' };
  }
  // Source wider than the stage: cover fits the height; zoom about a point that lands the head on target.
  const baselineWidth = f.subjectWidth * f.sourceAspect * a;
  const k = Math.max(1, target.subjectWidth / baselineWidth);
  const oy = k > 1 ? Math.min(1, Math.max(0, (f.headTop * k - target.headTop) / (k - 1))) : 0.5;
  return { objectPosition: '50% 50%', transform: `scale(${Math.round(k * 1000) / 1000})`, transformOrigin: `50% ${pct(oy)}` };
}

/** Maps the lightweight question-intent classification to the AvatarVideoState whose pool should be used while that question's TTS plays. */
export const QUESTION_INTENT_TO_VIDEO_STATE: Record<QuestionVisualIntent, AvatarVideoState> = {
  normal: 'normalQuestion',
  followUp: 'probe',
  topicChange: 'transition',
  clarification: 'clarify',
  challenge: 'challenge',
  callback: 'callback',
};

export function getPoolForState(state: AvatarVideoState): AvatarClip[] {
  if (state === 'idle') return [];
  return AVATAR_VIDEO_POOLS[state] ?? [];
}

export function getPoolForQuestionIntent(intent: QuestionVisualIntent): AvatarClip[] {
  return getPoolForState(QUESTION_INTENT_TO_VIDEO_STATE[intent]);
}

/** States whose video should LOOP for the duration it's shown — TTS duration is unpredictable and the avatar must never freeze while it's still speaking. */
export const LOOPING_STATES: ReadonlySet<AvatarVideoState> = new Set<AvatarVideoState>([
  'reminder',
  'listening',
  'waiting',
  'thinking',
  'welcome',
  'normalQuestion',
  'probe',
  'transition',
  'clarify',
  'challenge',
  'callback',
  'closing',
]);

/** One-shot states — play once, then the caller reverts to a resting state (listening/idle). */
export const ONE_SHOT_STATES: ReadonlySet<AvatarVideoState> = new Set<AvatarVideoState>([
  'acknowledge',
  'nod',
  'smile',
  'closingNod',
]);

/** Approximate one-shot clip duration used to schedule the return-to-resting-state when no `onEnded` event is wired (kept short/subtle, matches the source clips). */
export const ONE_SHOT_FALLBACK_DURATION_MS = 1500;

/**
 * Known problematic-clip substitutions (see master spec) — applied AT THE
 * SOURCE here so no caller ever needs to know script6/75/77 exist at all.
 * - script6 (reassurance) -> reuse script57 (already the `waiting` pool's only clip).
 * - script75 (double nod) -> reuse script74 twice in sequence (see
 *   `getDoubleNodSequence` below) rather than the original asset.
 * - script77 (look right) -> reuse script76 mirrored via CSS `scaleX(-1)`.
 */
export const KNOWN_REPLACEMENTS = {
  /** Substitutes script6 wherever a reassuring visual would be needed. */
  reassurance: AVATAR_VIDEO_POOLS.waiting[0],
  /** Substitutes script77 — available for a future "candidate distracted"/look-away trigger; not auto-fired by the MVP lifecycle today. */
  rightLook: clip(76, true),
} as const;

/** Plays the SAME nod clip twice (script75 replacement) — returns both entries; the caller (avatarReactionManager) re-triggers playback for the second entry once the first finishes. */
export function getDoubleNodSequence(): [AvatarClip, AvatarClip] {
  const nodClip = AVATAR_VIDEO_POOLS.nod[0];
  return [nodClip, nodClip];
}

/** Clips preloaded eagerly (small, high-frequency set) — everything else loads on first use. Mirrors the master spec's explicit preload list. */
export const PRELOAD_CLIP_IDS: ReadonlySet<string> = new Set<string>([
  'script1', // welcome
  'script20', // normal question
  'script70', // listening
  'script72', // thinking
  'script74', // nod
  'script63', // closing
]);

export function isPreloadClip(c: AvatarClip): boolean {
  return PRELOAD_CLIP_IDS.has(c.id);
}

/** Every clip this config references — used by InterviewerAvatar to build the preload set and by tests to assert "every configured id resolves to a real public file". */
export function getAllConfiguredClips(): AvatarClip[] {
  return [...Object.values(AVATAR_VIDEO_POOLS).flat(), KNOWN_REPLACEMENTS.rightLook, CONTINUOUS_SPEAKING_CLIP];
}

/** Interview Experience 2.0 — every clip the conversational stage may request, optional ones included. */
export function getAllConversationalClips(): AvatarClip[] {
  return Object.values(CONVERSATIONAL_VIDEO_POOLS).flat();
}
