import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  PresentationState as S,
  createInitialPresentationState,
  presentationReducer,
  presentationStateToAvatarState,
  presentationStateToLegacyPhase,
  useInterviewPresentationState,
  type PresentationReducerState,
} from '../../hooks/useInterviewPresentationState';
import { AvatarState } from '../../components/InterviewAvatar/AvatarState';
import { getLatencyTier, LATENCY_TIER_THRESHOLDS_MS } from '../../config/latencyTiers';

const at = (presentationState: S, extra: Partial<PresentationReducerState> = {}): PresentationReducerState => ({
  ...createInitialPresentationState(),
  presentationState,
  ...extra,
});

describe('presentationReducer — the interview presentation state machine', () => {
  it('[TC-FE-AVTR-005] walks the full happy path PRE_START -> ... -> CLOSING -> COMPLETED', () => {
    let s = createInitialPresentationState();
    const step = (action: Parameters<typeof presentationReducer>[1]) => (s = presentationReducer(s, action));
    step({ type: 'START_INTERVIEW' });
    expect(s.presentationState).toBe(S.WELCOME);
    step({ type: 'BEGIN_ASKING', questionGeneration: 1 });
    expect(s.presentationState).toBe(S.ASKING_QUESTION);
    step({ type: 'QUESTION_SPOKEN', questionGeneration: 1 });
    expect(s.presentationState).toBe(S.LISTENING);
    step({ type: 'BEGIN_ANSWER_FINALIZING', questionGeneration: 1 });
    expect(s.presentationState).toBe(S.ANSWER_FINALIZING);
    step({ type: 'BEGIN_REQUEST', requestGeneration: 1, questionGeneration: 1, now: 1000 });
    expect(s).toMatchObject({ presentationState: S.ACKNOWLEDGING, waitStartedAt: 1000, elapsedMs: 0, requestGeneration: 1 });
    step({ type: 'SUBMIT_SUCCEEDED', requestGeneration: 1, questionGeneration: 2, outcome: 'next-question' });
    expect(s).toMatchObject({ presentationState: S.PREPARING_QUESTION, questionGeneration: 2, waitStartedAt: null });
    step({ type: 'QUESTION_TEXT_AVAILABLE', requestGeneration: 1, questionGeneration: 2 });
    expect(s.presentationState).toBe(S.QUESTION_READY);
    step({ type: 'BEGIN_ASKING', questionGeneration: 3 });
    step({ type: 'QUESTION_SPOKEN', questionGeneration: 3 });
    step({ type: 'BEGIN_REQUEST', requestGeneration: 2, questionGeneration: 3, now: 2000 });
    step({ type: 'SUBMIT_SUCCEEDED', requestGeneration: 2, questionGeneration: 3, outcome: 'completed' });
    expect(s.presentationState).toBe(S.CLOSING);
    step({ type: 'CLOSING_SPOKEN', requestGeneration: 2 });
    expect(s.presentationState).toBe(S.COMPLETED);
  });

  it('[TC-FE-AVTR-006] START_INTERVIEW is accepted only from PRE_START (a second start is a no-op)', () => {
    const welcome = at(S.WELCOME);
    expect(presentationReducer(welcome, { type: 'START_INTERVIEW' })).toBe(welcome);
    const listening = at(S.LISTENING);
    expect(presentationReducer(listening, { type: 'START_INTERVIEW' })).toBe(listening);
  });

  it('[TC-FE-AVTR-007] a stale TTS onEnd (old question generation) never opens the mic for the new question', () => {
    const asking = at(S.ASKING_QUESTION, { questionGeneration: 5 });
    expect(presentationReducer(asking, { type: 'QUESTION_SPOKEN', questionGeneration: 4 })).toBe(asking);
    const listening = at(S.LISTENING, { questionGeneration: 5 });
    expect(presentationReducer(listening, { type: 'QUESTION_SPOKEN', questionGeneration: 5 })).toBe(listening);
  });

  it('[TC-FE-AVTR-008] BEGIN_ASKING is refused once COMPLETED but accepted from any other state, adopting the new generation', () => {
    const done = at(S.COMPLETED);
    expect(presentationReducer(done, { type: 'BEGIN_ASKING', questionGeneration: 9 })).toBe(done);
    for (const from of [S.PRE_START, S.WELCOME, S.QUESTION_READY, S.ERROR_RECOVERY, S.CLOSING]) {
      expect(presentationReducer(at(from), { type: 'BEGIN_ASKING', questionGeneration: 9 })).toMatchObject({ presentationState: S.ASKING_QUESTION, questionGeneration: 9 });
    }
  });

  it('[TC-FE-AVTR-009] answer finalizing is allowed from LISTENING and ERROR_RECOVERY (retry) only, for the current question', () => {
    expect(presentationReducer(at(S.ERROR_RECOVERY, { questionGeneration: 2 }), { type: 'BEGIN_ANSWER_FINALIZING', questionGeneration: 2 }).presentationState).toBe(S.ANSWER_FINALIZING);
    const asking = at(S.ASKING_QUESTION, { questionGeneration: 2 });
    expect(presentationReducer(asking, { type: 'BEGIN_ANSWER_FINALIZING', questionGeneration: 2 })).toBe(asking);
    const listening = at(S.LISTENING, { questionGeneration: 2 });
    expect(presentationReducer(listening, { type: 'BEGIN_ANSWER_FINALIZING', questionGeneration: 1 })).toBe(listening);
  });

  it('[TC-FE-AVTR-010] BEGIN_REQUEST starts from finalizing, typed LISTENING or a retry, never for an abandoned question', () => {
    for (const from of [S.ANSWER_FINALIZING, S.LISTENING, S.ERROR_RECOVERY]) {
      expect(presentationReducer(at(from, { questionGeneration: 3 }), { type: 'BEGIN_REQUEST', requestGeneration: 7, questionGeneration: 3, now: 50 }).presentationState).toBe(S.ACKNOWLEDGING);
    }
    const stale = at(S.LISTENING, { questionGeneration: 3 });
    expect(presentationReducer(stale, { type: 'BEGIN_REQUEST', requestGeneration: 7, questionGeneration: 2, now: 50 })).toBe(stale);
    const welcome = at(S.WELCOME);
    expect(presentationReducer(welcome, { type: 'BEGIN_REQUEST', requestGeneration: 7, questionGeneration: 0, now: 50 })).toBe(welcome);
  });

  it('[TC-FE-AVTR-011] TICK escalates the wait forward only (ACK -> THINKING_SHORT -> THINKING_LONG) and never to QUESTION_READY', () => {
    const ack = at(S.ACKNOWLEDGING, { requestGeneration: 1, waitStartedAt: 0 });
    expect(presentationReducer(ack, { type: 'TICK', requestGeneration: 1, elapsedMs: 200 })).toMatchObject({ presentationState: S.ACKNOWLEDGING, elapsedMs: 200 });
    expect(presentationReducer(ack, { type: 'TICK', requestGeneration: 1, elapsedMs: 3000 }).presentationState).toBe(S.THINKING_SHORT);
    const long = presentationReducer(ack, { type: 'TICK', requestGeneration: 1, elapsedMs: 5000 });
    expect(long.presentationState).toBe(S.THINKING_LONG);
    expect(presentationReducer(long, { type: 'TICK', requestGeneration: 1, elapsedMs: 100 }).presentationState).toBe(S.THINKING_LONG);
  });

  it('[TC-FE-AVTR-012] TICK from an abandoned request, outside a wait, or with an unchanged elapsed time is a no-op (same object)', () => {
    const ack = at(S.ACKNOWLEDGING, { requestGeneration: 2, elapsedMs: 300 });
    expect(presentationReducer(ack, { type: 'TICK', requestGeneration: 1, elapsedMs: 9000 })).toBe(ack);
    expect(presentationReducer(ack, { type: 'TICK', requestGeneration: 2, elapsedMs: 300 })).toBe(ack);
    const listening = at(S.LISTENING, { requestGeneration: 2 });
    expect(presentationReducer(listening, { type: 'TICK', requestGeneration: 2, elapsedMs: 9000 })).toBe(listening);
  });

  it('[TC-FE-AVTR-013] a stale submit success or failure (older request generation) is ignored', () => {
    const waiting = at(S.THINKING_SHORT, { requestGeneration: 4 });
    expect(presentationReducer(waiting, { type: 'SUBMIT_SUCCEEDED', requestGeneration: 3, questionGeneration: 9, outcome: 'next-question' })).toBe(waiting);
    expect(presentationReducer(waiting, { type: 'SUBMIT_FAILED', requestGeneration: 3 })).toBe(waiting);
    const listening = at(S.LISTENING, { requestGeneration: 4 });
    expect(presentationReducer(listening, { type: 'SUBMIT_SUCCEEDED', requestGeneration: 4, questionGeneration: 9, outcome: 'completed' })).toBe(listening);
  });

  it('[TC-FE-AVTR-014] SUBMIT_FAILED moves finalizing, waiting and preparing states to ERROR_RECOVERY, but not LISTENING', () => {
    for (const from of [S.ANSWER_FINALIZING, S.ACKNOWLEDGING, S.THINKING_SHORT, S.THINKING_LONG, S.PREPARING_QUESTION]) {
      expect(presentationReducer(at(from, { requestGeneration: 1, waitStartedAt: 10 }), { type: 'SUBMIT_FAILED', requestGeneration: 1 })).toMatchObject({ presentationState: S.ERROR_RECOVERY, waitStartedAt: null });
    }
    const listening = at(S.LISTENING, { requestGeneration: 1 });
    expect(presentationReducer(listening, { type: 'SUBMIT_FAILED', requestGeneration: 1 })).toBe(listening);
  });

  it('[TC-FE-AVTR-015] QUESTION_TEXT_AVAILABLE requires PREPARING_QUESTION and matching request and question generations', () => {
    const preparing = at(S.PREPARING_QUESTION, { requestGeneration: 1, questionGeneration: 2 });
    expect(presentationReducer(preparing, { type: 'QUESTION_TEXT_AVAILABLE', requestGeneration: 0, questionGeneration: 2 })).toBe(preparing);
    expect(presentationReducer(preparing, { type: 'QUESTION_TEXT_AVAILABLE', requestGeneration: 1, questionGeneration: 1 })).toBe(preparing);
    const thinking = at(S.THINKING_LONG, { requestGeneration: 1, questionGeneration: 2 });
    expect(presentationReducer(thinking, { type: 'QUESTION_TEXT_AVAILABLE', requestGeneration: 1, questionGeneration: 2 })).toBe(thinking);
  });

  it('[TC-FE-AVTR-016] CLOSING_SPOKEN finishes only the current closing; RESET_FOR_QUESTION and RESET_TO_PRE_START always apply', () => {
    const closing = at(S.CLOSING, { requestGeneration: 3 });
    expect(presentationReducer(closing, { type: 'CLOSING_SPOKEN', requestGeneration: 2 })).toBe(closing);
    const asking = at(S.ASKING_QUESTION, { requestGeneration: 3 });
    expect(presentationReducer(asking, { type: 'CLOSING_SPOKEN', requestGeneration: 3 })).toBe(asking);
    expect(presentationReducer(at(S.THINKING_LONG, { elapsedMs: 5000, waitStartedAt: 1 }), { type: 'RESET_FOR_QUESTION', questionGeneration: 8 })).toMatchObject({
      presentationState: S.LISTENING,
      questionGeneration: 8,
      elapsedMs: 0,
      waitStartedAt: null,
    });
    const reset = presentationReducer(at(S.COMPLETED, { sessionGeneration: 4, requestGeneration: 9 }), { type: 'RESET_TO_PRE_START' });
    expect(reset).toEqual({ ...createInitialPresentationState(), sessionGeneration: 5 });
  });

  it('[TC-FE-AVTR-017] maps every presentation state to the avatar state, with LISTENING split by real mic activity', () => {
    const expected: Record<S, AvatarState> = {
      [S.PRE_START]: AvatarState.IDLE,
      [S.WELCOME]: AvatarState.SPEAKING,
      [S.ASKING_QUESTION]: AvatarState.SPEAKING,
      [S.LISTENING]: AvatarState.IDLE,
      [S.ANSWER_FINALIZING]: AvatarState.THINKING,
      [S.ACKNOWLEDGING]: AvatarState.THINKING,
      [S.THINKING_SHORT]: AvatarState.THINKING,
      [S.THINKING_LONG]: AvatarState.THINKING,
      [S.PREPARING_QUESTION]: AvatarState.THINKING,
      [S.QUESTION_READY]: AvatarState.IDLE,
      [S.ERROR_RECOVERY]: AvatarState.IDLE,
      [S.CLOSING]: AvatarState.SPEAKING,
      [S.COMPLETED]: AvatarState.COMPLETED,
    };
    for (const state of Object.values(S)) expect(presentationStateToAvatarState(state, false)).toBe(expected[state]);
    expect(presentationStateToAvatarState(S.LISTENING, true)).toBe(AvatarState.LISTENING);
    expect(presentationStateToAvatarState('BOGUS' as S, false)).toBe(AvatarState.IDLE);
  });

  it('[TC-FE-AVTR-018] maps every presentation state to the legacy screen phase (ERROR_RECOVERY reuses LISTENING, CLOSING shows COMPLETED)', () => {
    expect(Object.values(S).map((st) => [st, presentationStateToLegacyPhase(st)])).toEqual([
      [S.PRE_START, 'READY'],
      [S.WELCOME, 'WELCOME'],
      [S.ASKING_QUESTION, 'QUESTION'],
      [S.LISTENING, 'LISTENING'],
      [S.ANSWER_FINALIZING, 'PROCESSING'],
      [S.ACKNOWLEDGING, 'PROCESSING'],
      [S.THINKING_SHORT, 'PROCESSING'],
      [S.THINKING_LONG, 'PROCESSING'],
      [S.PREPARING_QUESTION, 'NEXT_QUESTION'],
      [S.QUESTION_READY, 'NEXT_QUESTION'],
      [S.ERROR_RECOVERY, 'LISTENING'],
      [S.CLOSING, 'COMPLETED'],
      [S.COMPLETED, 'COMPLETED'],
    ]);
    expect(presentationStateToLegacyPhase('BOGUS' as S)).toBe('READY');
  });
});

describe('useInterviewPresentationState hook', () => {
  it('[TC-FE-AVTR-019] mints monotonic generations and reports which request/question is current', () => {
    const { result } = renderHook(() => useInterviewPresentationState());
    act(() => result.current.startInterview());
    let q1 = 0;
    act(() => void (q1 = result.current.beginAsking()));
    expect(result.current.isQuestionCurrent(q1)).toBe(true);
    act(() => result.current.questionSpoken(q1));
    expect(result.current.presentationState).toBe(S.LISTENING);
    let r1 = 0;
    act(() => void (r1 = result.current.beginRequest()));
    expect(result.current.isRequestCurrent(r1)).toBe(true);
    let q2 = 0;
    act(() => void (q2 = result.current.submitSucceededNextQuestion(r1)));
    expect(q2).toBeGreaterThan(q1);
    expect(result.current.isQuestionCurrent(q1)).toBe(false);
    act(() => result.current.questionTextAvailable(r1, q2));
    expect(result.current.presentationState).toBe(S.QUESTION_READY);
    expect(result.current.currentQuestionGeneration()).toBe(q2);
    expect(result.current.currentRequestGeneration()).toBe(r1);
  });

  it('[TC-FE-AVTR-020] while waiting, the tick loop escalates to THINKING_SHORT after 3 s and THINKING_LONG after 5 s; a response stops it', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useInterviewPresentationState());
    act(() => {
      result.current.startInterview();
      result.current.questionSpoken(result.current.beginAsking());
    });
    let r = 0;
    act(() => void (r = result.current.beginRequest()));
    expect(result.current.presentationState).toBe(S.ACKNOWLEDGING);
    await act(async () => void vi.advanceTimersByTime(3100));
    expect(result.current.presentationState).toBe(S.THINKING_SHORT);
    await act(async () => void vi.advanceTimersByTime(2000));
    expect(result.current.presentationState).toBe(S.THINKING_LONG);
    expect(result.current.elapsedMs).toBeGreaterThanOrEqual(5000);
    act(() => result.current.submitFailed(r));
    expect(result.current.presentationState).toBe(S.ERROR_RECOVERY);
    const elapsed = result.current.elapsedMs;
    await act(async () => void vi.advanceTimersByTime(5000));
    expect(result.current.elapsedMs).toBe(elapsed);
  });

  it('[TC-FE-AVTR-021] resetToPreStart retires every outstanding generation and bumps the session; unmount retires them too', () => {
    const { result, unmount } = renderHook(() => useInterviewPresentationState());
    let r = 0;
    let q = 0;
    act(() => {
      result.current.startInterview();
      q = result.current.beginAsking();
      result.current.questionSpoken(q);
      r = result.current.beginRequest();
    });
    const session = result.current.sessionGeneration;
    act(() => result.current.resetToPreStart());
    expect(result.current.presentationState).toBe(S.PRE_START);
    expect(result.current.sessionGeneration).toBe(session + 1);
    expect(result.current.isRequestCurrent(r)).toBe(false);
    expect(result.current.isQuestionCurrent(q)).toBe(false);

    let r2 = 0;
    act(() => {
      result.current.startInterview();
      result.current.questionSpoken(result.current.beginAsking());
      r2 = result.current.beginRequest();
    });
    const check = result.current.isRequestCurrent;
    expect(check(r2)).toBe(true);
    unmount();
    expect(check(r2)).toBe(false);
  });

  it('[TC-FE-AVTR-022] resetForQuestion returns to LISTENING with a fresh question generation (retry after error)', () => {
    const { result } = renderHook(() => useInterviewPresentationState());
    let r = 0;
    act(() => {
      result.current.startInterview();
      result.current.questionSpoken(result.current.beginAsking());
      r = result.current.beginRequest();
    });
    act(() => result.current.submitFailed(r));
    let q = 0;
    act(() => void (q = result.current.resetForQuestion()));
    expect(result.current.presentationState).toBe(S.LISTENING);
    expect(result.current.isQuestionCurrent(q)).toBe(true);
  });
});

describe('latency tiers', () => {
  it('[TC-FE-AVTR-023] tier boundaries: <1 s instant, 1-3 s short, 3-5 s medium, >=5 s long', () => {
    const t = LATENCY_TIER_THRESHOLDS_MS;
    expect([0, 999, 1000, 2999, 3000, 4999, 5000, 60000].map((ms) => getLatencyTier(ms).tier)).toEqual([
      'INSTANT', 'INSTANT', 'SHORT', 'SHORT', 'MEDIUM', 'MEDIUM', 'LONG', 'LONG',
    ]);
    expect(t).toEqual({ INSTANT_CEILING_MS: 1000, SHORT_CEILING_MS: 3000, MEDIUM_CEILING_MS: 5000 });
    expect(getLatencyTier(0)).toMatchObject({ presentationState: 'QUESTION_READY', canUseAcknowledgement: false, shouldUseLongThinking: false });
    expect(getLatencyTier(1500)).toMatchObject({ presentationState: 'ACKNOWLEDGING', canUseAcknowledgement: true });
    expect(getLatencyTier(4000).presentationState).toBe('THINKING_SHORT');
    expect(getLatencyTier(7000)).toMatchObject({ presentationState: 'THINKING_LONG', shouldUseLongThinking: true });
  });

  it('[TC-FE-AVTR-024] invalid elapsed values (negative, NaN, Infinity) are treated as 0 ms', () => {
    for (const bad of [-50, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(getLatencyTier(bad)).toMatchObject({ tier: 'INSTANT', elapsedMs: 0 });
    }
  });
});
