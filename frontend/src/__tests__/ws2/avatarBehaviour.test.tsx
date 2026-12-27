import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import { PresentationState as S } from '../../hooks/useInterviewPresentationState';
import { AvatarState } from '../../components/InterviewAvatar/AvatarState';
import {
  getPresentationStatePriority,
  isSafeForDistractedLook,
  isSafeForMicroBehavior,
  outranksOrTies,
} from '../../utils/avatarSemanticState';
import {
  DISTRACTED_LOOK_MAX_PER_SESSION,
  createMicroBehaviorSchedulerState,
  reconcileSchedulerSessionState,
  selectMicroBehavior,
  type MicroBehaviorRng,
} from '../../utils/microBehaviorScheduler';
import {
  AVATAR_VIDEO_POOLS,
  KNOWN_REPLACEMENTS,
  LOOPING_STATES,
  ONE_SHOT_FALLBACK_DURATION_MS,
  ONE_SHOT_STATES,
  PRELOAD_CLIP_IDS,
  QUESTION_INTENT_TO_VIDEO_STATE,
  getAllConfiguredClips,
  getDoubleNodSequence,
  getPoolForQuestionIntent,
  getPoolForState,
  type AvatarVideoState,
} from '../../features/interview/avatar/avatarVideoConfig';
import {
  deriveQuestionVisualIntent,
  deriveVideoState,
  useAvatarReactionManager,
  type AvatarReactionInput,
} from '../../features/interview/avatar/avatarReactionManager';
import { useAvatarPresentationController, type UseAvatarPresentationControllerArgs } from '../../hooks/useAvatarPresentationController';

const rngOf = (...values: number[]): MicroBehaviorRng => {
  let i = 0;
  return { next: () => values[Math.min(i++, values.length - 1)] };
};

const eligible = { isEligibleContext: true, isEligibleForDistraction: true, prefersReducedMotion: false };

function mockReducedMotion(reduce: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        matches: reduce && query === '(prefers-reduced-motion: reduce)',
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }) as MediaQueryList
  );
}

describe('avatar semantic priority and micro-behaviour safety', () => {
  it('[TC-FE-AVTR-025] priority order is ERROR_RECOVERY > CLOSING > ASKING/WELCOME > ACK > THINKING > LISTENING > QUESTION_READY > idle', () => {
    const order = [S.ERROR_RECOVERY, S.CLOSING, S.ASKING_QUESTION, S.ACKNOWLEDGING, S.THINKING_LONG, S.LISTENING, S.QUESTION_READY, S.PRE_START];
    for (let i = 0; i < order.length - 1; i += 1) {
      expect(getPresentationStatePriority(order[i])).toBeGreaterThan(getPresentationStatePriority(order[i + 1]));
    }
    expect(outranksOrTies(S.WELCOME, S.ASKING_QUESTION)).toBe(true);
    expect(outranksOrTies(S.LISTENING, S.CLOSING)).toBe(false);
    expect(getPresentationStatePriority('FUTURE_STATE' as S)).toBe(0);
  });

  it('[TC-FE-AVTR-026] micro-behaviours are never safe while speaking, thinking, recovering, or mid-speech', () => {
    for (const st of [S.WELCOME, S.ASKING_QUESTION, S.CLOSING, S.ACKNOWLEDGING, S.THINKING_SHORT, S.PREPARING_QUESTION, S.ERROR_RECOVERY]) {
      expect(isSafeForMicroBehavior({ presentationState: st, isActivelyListening: false, hasSpeechStartedThisTurn: true })).toBe(false);
    }
    expect(isSafeForMicroBehavior({ presentationState: S.LISTENING, isActivelyListening: true, hasSpeechStartedThisTurn: true })).toBe(false);
  });

  it('[TC-FE-AVTR-027] in LISTENING a nod is allowed only after the candidate has spoken this turn and paused', () => {
    expect(isSafeForMicroBehavior({ presentationState: S.LISTENING, isActivelyListening: false, hasSpeechStartedThisTurn: false })).toBe(false);
    expect(isSafeForMicroBehavior({ presentationState: S.LISTENING, isActivelyListening: false, hasSpeechStartedThisTurn: true })).toBe(true);
    expect(isSafeForDistractedLook({ presentationState: S.LISTENING, isActivelyListening: false, hasSpeechStartedThisTurn: true })).toBe(false);
    expect(isSafeForDistractedLook({ presentationState: S.QUESTION_READY, isActivelyListening: false })).toBe(true);
  });

  it('[TC-FE-AVTR-028] probe, challenge, contradiction and closing turns suppress every cosmetic overlay', () => {
    for (const presentationType of ['probe', 'challenge', 'contradiction_clarification', 'closing']) {
      expect(isSafeForMicroBehavior({ presentationState: S.QUESTION_READY, isActivelyListening: false, presentationType })).toBe(false);
      expect(isSafeForDistractedLook({ presentationState: S.QUESTION_READY, isActivelyListening: false, presentationType })).toBe(false);
    }
    expect(isSafeForMicroBehavior({ presentationState: S.QUESTION_READY, isActivelyListening: false, presentationType: 'direct' })).toBe(true);
  });
});

describe('micro-behaviour scheduler', () => {
  it('[TC-FE-AVTR-029] an ineligible context never selects, and a roll in the no-op band selects nothing without changing state', () => {
    const s = createMicroBehaviorSchedulerState(1);
    expect(selectMicroBehavior(s, { ...eligible, now: 0, isEligibleContext: false }, rngOf(0)).selected).toBeNull();
    const noop = selectMicroBehavior(s, { ...eligible, now: 0 }, rngOf(0.99));
    expect(noop.selected).toBeNull();
    expect(noop.state).toBe(s);
  });

  it('[TC-FE-AVTR-030] selection is weighted (BLINK, SMALL_NOD, DISTRACTED_LOOK) and records when it happened', () => {
    const s = createMicroBehaviorSchedulerState(1);
    const total = 0.5 + 0.35 + 0.05 + 3;
    expect(selectMicroBehavior(s, { ...eligible, now: 100 }, rngOf(0.1 / total)).selected).toBe('BLINK');
    expect(selectMicroBehavior(s, { ...eligible, now: 100 }, rngOf(0.6 / total)).selected).toBe('SMALL_NOD');
    const look = selectMicroBehavior(s, { ...eligible, now: 100 }, rngOf(0.87 / total));
    expect(look.selected).toBe('DISTRACTED_LOOK');
    expect(look.state).toMatchObject({ lastAnyAt: 100, distractedLookCountThisSession: 1 });
    expect(look.state.lastByType.DISTRACTED_LOOK).toBe(100);
    expect(s.lastAnyAt).toBeNull();
  });

  it('[TC-FE-AVTR-031] enforces an 8 s gap between any behaviours and a 6 s / 15 s gap for repeat blinks / nods', () => {
    const start = createMicroBehaviorSchedulerState(1);
    const blink = selectMicroBehavior(start, { ...eligible, now: 0 }, rngOf(0)).state;
    expect(selectMicroBehavior(blink, { ...eligible, now: 7_999 }, rngOf(0)).selected).toBeNull();
    expect(selectMicroBehavior(blink, { ...eligible, now: 8_000 }, rngOf(0)).selected).toBe('BLINK');
    const nod = selectMicroBehavior(start, { ...eligible, now: 0 }, rngOf(0.6 / 3.9)).state;
    // At 8 s only BLINK and DISTRACTED_LOOK remain candidates; the same roll that picked a nod now lands elsewhere.
    expect(selectMicroBehavior(nod, { ...eligible, now: 8_000, isEligibleForDistraction: false }, rngOf(0)).selected).toBe('BLINK');
    expect(selectMicroBehavior(nod, { ...eligible, now: 15_000, isEligibleForDistraction: false }, rngOf(0.6 / 3.85)).selected).toBe('SMALL_NOD');
  });

  it('[TC-FE-AVTR-032] the distracted look is limited to once per session and needs its own stricter eligibility', () => {
    expect(DISTRACTED_LOOK_MAX_PER_SESSION).toBe(1);
    const s = createMicroBehaviorSchedulerState(1);
    expect(selectMicroBehavior(s, { ...eligible, now: 0, isEligibleForDistraction: false }, rngOf(0.86 / 3.85)).selected).toBeNull();
    const used = { ...s, distractedLookCountThisSession: 1 };
    const res = selectMicroBehavior(used, { ...eligible, now: 0 }, rngOf(0.86 / 3.85));
    expect(res.selected).toBeNull();
    expect(res.state).toBe(used);
  });

  it('[TC-FE-AVTR-033] a new session resets cooldowns and budget; the same session keeps the exact state object', () => {
    const s = { ...createMicroBehaviorSchedulerState(1), lastAnyAt: 5, distractedLookCountThisSession: 1 };
    expect(reconcileSchedulerSessionState(s, 1)).toBe(s);
    expect(reconcileSchedulerSessionState(s, 2)).toEqual(createMicroBehaviorSchedulerState(2));
  });
});

describe('avatar video configuration', () => {
  it('[TC-FE-AVTR-034] every configured clip resolves to a real file in public/videos/avatar', () => {
    const publicDir = path.resolve(process.cwd(), 'public');
    const clips = getAllConfiguredClips();
    expect(clips.length).toBeGreaterThan(20);
    for (const c of clips) {
      expect(c.src).toBe(`/videos/avatar/${c.id}.mp4`);
      expect(fs.existsSync(path.join(publicDir, c.src))).toBe(true);
    }
  });

  it('[TC-FE-AVTR-035] the known problematic clips (script6, script75, script77) are never referenced; their substitutes are', () => {
    const ids = new Set(getAllConfiguredClips().map((c) => c.id));
    for (const banned of ['script6', 'script75', 'script77']) expect(ids.has(banned)).toBe(false);
    expect(KNOWN_REPLACEMENTS.reassurance.id).toBe('script57');
    expect(KNOWN_REPLACEMENTS.rightLook).toMatchObject({ id: 'script76', mirrored: true });
    const [a, b] = getDoubleNodSequence();
    expect(a).toBe(b);
    expect(a.id).toBe('script74');
  });

  it('[TC-FE-AVTR-036] every non-idle video state has clips and is either looping or one-shot (never both)', () => {
    const states = Object.keys(AVATAR_VIDEO_POOLS) as AvatarVideoState[];
    for (const st of states) {
      expect(getPoolForState(st).length).toBeGreaterThan(0);
      expect(LOOPING_STATES.has(st) !== ONE_SHOT_STATES.has(st)).toBe(true);
    }
    expect(getPoolForState('idle')).toEqual([]);
    expect(ONE_SHOT_FALLBACK_DURATION_MS).toBe(1500);
    for (const id of PRELOAD_CLIP_IDS) expect(getAllConfiguredClips().some((c) => c.id === id)).toBe(true);
    for (const [intent, st] of Object.entries(QUESTION_INTENT_TO_VIDEO_STATE)) {
      expect(getPoolForQuestionIntent(intent as keyof typeof QUESTION_INTENT_TO_VIDEO_STATE)).toEqual(getPoolForState(st));
    }
  });
});

describe('avatar reaction manager', () => {
  it('[TC-FE-AVTR-037] maps each server presentation type to a question visual intent', () => {
    expect(['probe', 'clarify', 'challenge', 'contradiction_clarification', 'callback', 'transition', 'direct', undefined].map(deriveQuestionVisualIntent)).toEqual([
      'followUp', 'clarification', 'challenge', 'callback', 'callback', 'topicChange', 'normal', 'normal',
    ]);
  });

  it('[TC-FE-AVTR-038] derives the video state for every presentation state, including intent-specific speaking clips', () => {
    const v = (presentationState: S, isActivelyListening = false, questionVisualIntent: Parameters<typeof deriveVideoState>[0]['questionVisualIntent'] = 'normal') =>
      deriveVideoState({ presentationState, isActivelyListening, questionVisualIntent });
    expect(v(S.PRE_START)).toBe('idle');
    expect(v(S.ERROR_RECOVERY)).toBe('idle');
    expect(v(S.WELCOME)).toBe('welcome');
    expect(v(S.ASKING_QUESTION)).toBe('normalQuestion');
    expect(v(S.ASKING_QUESTION, false, 'followUp')).toBe('probe');
    expect(v(S.ASKING_QUESTION, false, 'topicChange')).toBe('transition');
    expect(v(S.ASKING_QUESTION, false, 'clarification')).toBe('clarify');
    expect(v(S.ASKING_QUESTION, false, 'challenge')).toBe('challenge');
    expect(v(S.ASKING_QUESTION, false, 'callback')).toBe('callback');
    expect(v(S.LISTENING)).toBe('waiting');
    expect(v(S.LISTENING, true)).toBe('listening');
    expect(v(S.ANSWER_FINALIZING)).toBe('acknowledge');
    expect(v(S.ACKNOWLEDGING)).toBe('acknowledge');
    for (const st of [S.THINKING_SHORT, S.THINKING_LONG, S.PREPARING_QUESTION, S.QUESTION_READY]) expect(v(st)).toBe('thinking');
    expect(v(S.CLOSING)).toBe('closing');
    expect(v(S.COMPLETED)).toBe('closingNod');
  });

  const input = (overrides: Partial<AvatarReactionInput> = {}): AvatarReactionInput => ({
    presentationState: S.PRE_START,
    isActivelyListening: false,
    currentMicroBehavior: null,
    sessionGeneration: 1,
    ...overrides,
  });

  it('[TC-FE-AVTR-039] picks a clip from the state pool immediately and keeps it stable across re-renders in the same state', () => {
    const { result, rerender } = renderHook((p: AvatarReactionInput) => useAvatarReactionManager(p), { initialProps: input({ presentationState: S.WELCOME }) });
    const first = result.current.clip;
    expect(AVATAR_VIDEO_POOLS.welcome).toContainEqual(first);
    expect(result.current).toMatchObject({ videoState: 'welcome', loop: true, isOneShot: false });
    for (let i = 0; i < 5; i += 1) rerender(input({ presentationState: S.WELCOME }));
    expect(result.current.clip).toBe(first);
  });

  it('[TC-FE-AVTR-040] idle shows no clip; a challenge turn uses the challenge pool', () => {
    const { result, rerender } = renderHook((p: AvatarReactionInput) => useAvatarReactionManager(p), { initialProps: input() });
    expect(result.current).toMatchObject({ videoState: 'idle', clip: null, loop: false, isOneShot: false });
    rerender(input({ presentationState: S.ASKING_QUESTION, currentPresentationType: 'challenge' }));
    expect(result.current.videoState).toBe('challenge');
    expect(AVATAR_VIDEO_POOLS.challenge).toContainEqual(result.current.clip);
  });

  it('[TC-FE-AVTR-041] never repeats the previous clip of a state when an alternative exists', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    const { result, rerender } = renderHook((p: AvatarReactionInput) => useAvatarReactionManager(p), { initialProps: input({ presentationState: S.ASKING_QUESTION }) });
    const firstId = result.current.clip?.id;
    rerender(input({ presentationState: S.LISTENING, isActivelyListening: true }));
    rerender(input({ presentationState: S.ASKING_QUESTION }));
    expect(result.current.clip?.id).not.toBe(firstId);
    expect(random).toHaveBeenCalled();
  });

  it('[TC-FE-AVTR-042] a SMALL_NOD micro-behaviour while listening shows the one-shot nod clip', () => {
    const { result } = renderHook(() => useAvatarReactionManager(input({ presentationState: S.LISTENING, currentMicroBehavior: 'SMALL_NOD' })));
    expect(result.current).toMatchObject({ videoState: 'nod', isOneShot: true, loop: false });
    expect(result.current.clip?.id).toBe('script74');
    const outside = renderHook(() => useAvatarReactionManager(input({ presentationState: S.THINKING_SHORT, currentMicroBehavior: 'SMALL_NOD' })));
    expect(outside.result.current.videoState).toBe('thinking');
  });

  it('[TC-FE-AVTR-043] the completion nod plays once and settles back to idle after 1.5 s', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useAvatarReactionManager(input({ presentationState: S.COMPLETED })));
    expect(result.current).toMatchObject({ videoState: 'closingNod', isOneShot: true });
    expect(result.current.clip?.id).toBe('script80');
    act(() => void vi.advanceTimersByTime(1499));
    expect(result.current.videoState).toBe('closingNod');
    act(() => void vi.advanceTimersByTime(1));
    expect(result.current).toMatchObject({ videoState: 'idle', clip: null });
  });
});

describe('useAvatarPresentationController', () => {
  const args = (overrides: Partial<UseAvatarPresentationControllerArgs> = {}): UseAvatarPresentationControllerArgs => ({
    presentationState: S.LISTENING,
    isActivelyListening: false,
    sessionGeneration: 1,
    ...overrides,
  });

  it('[TC-FE-AVTR-044] avatarState is a synchronous derivation of the presentation state', () => {
    const { result, rerender } = renderHook((p: UseAvatarPresentationControllerArgs) => useAvatarPresentationController(p), { initialProps: args({ presentationState: S.ASKING_QUESTION }) });
    expect(result.current.avatarState).toBe(AvatarState.SPEAKING);
    rerender(args({ presentationState: S.LISTENING, isActivelyListening: true }));
    expect(result.current.avatarState).toBe(AvatarState.LISTENING);
    rerender(args({ presentationState: S.THINKING_LONG }));
    expect(result.current.avatarState).toBe(AvatarState.THINKING);
  });

  it('[TC-FE-AVTR-045] after the candidate has spoken, a scheduler tick (every 4 s) can show a blink that clears itself after 0.5 s', () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    mockReducedMotion(false);
    const { result, rerender } = renderHook((p: UseAvatarPresentationControllerArgs) => useAvatarPresentationController(p), { initialProps: args({ isActivelyListening: true }) });
    rerender(args({ isActivelyListening: false }));
    act(() => void vi.advanceTimersByTime(4000));
    expect(result.current.currentMicroBehavior).toBe('BLINK');
    act(() => void vi.advanceTimersByTime(500));
    expect(result.current.currentMicroBehavior).toBeNull();
  });

  it('[TC-FE-AVTR-046] before the candidate speaks this turn, no micro-behaviour is ever scheduled', () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    mockReducedMotion(false);
    const { result } = renderHook(() => useAvatarPresentationController(args()));
    act(() => void vi.advanceTimersByTime(40_000));
    expect(result.current.currentMicroBehavior).toBeNull();
  });

  it('[TC-FE-AVTR-047] with prefers-reduced-motion the controller never shows a micro-behaviour, even in an eligible moment', () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    mockReducedMotion(true);
    const { result, rerender } = renderHook((p: UseAvatarPresentationControllerArgs) => useAvatarPresentationController(p), { initialProps: args({ isActivelyListening: true }) });
    rerender(args({ isActivelyListening: false }));
    act(() => void vi.advanceTimersByTime(40_000));
    expect(result.current.currentMicroBehavior).toBeNull();
  });
});
