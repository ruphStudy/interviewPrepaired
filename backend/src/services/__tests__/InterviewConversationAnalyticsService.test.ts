/**
 * Phase 13 (13A) — unit tests for InterviewConversationAnalyticsService,
 * the ONE write path every call site (InterviewService,
 * InterviewAnswerOrchestratorService, the client-telemetry route) uses.
 *
 * Mongoose is mocked out entirely (plain jest.fn()s on the model), matching
 * the exact convention already established by
 * InterviewService.warmUp.test.ts / InterviewService.presentation.test.ts.
 * These tests deliberately focus on the properties the master prompt calls
 * out as highest-priority: `recordEvent`'s fail-open guarantee (a DB
 * failure — including the E11000 duplicate-key case for the idempotent
 * event types — never throws to the caller), `questionSource` reuse
 * (copied verbatim from the move, never re-derived), the
 * FOLLOW_UP_LIMIT_REACHED/REPETITION_GUARD_TRIGGERED/phase-transition
 * derivation rules, and warm-up events being structurally excluded from
 * "real question" aggregation.
 */

jest.mock('../../models/InterviewConversationEvent.model', () => {
  const create = jest.fn();
  const find = jest.fn();
  const aggregate = jest.fn();
  return {
    __esModule: true,
    default: { create, find, aggregate },
    INTERVIEW_CONVERSATION_EVENT_TYPE_VALUES: [],
  };
});

jest.mock('../../models/interview.model', () => {
  const findOne = jest.fn();
  return { __esModule: true, default: { findOne }, Interview: { findOne } };
});

import InterviewConversationEvent from '../../models/InterviewConversationEvent.model';
import Interview from '../../models/interview.model';
import { InterviewPhase } from '../../constants/interview';
import { INextInterviewMove } from '../../constants/nextQuestionDecision';
import {
  recordEvent,
  recordMoveDecisionEvents,
  getInterviewPathSummary,
  recordClientTelemetryBatch,
} from '../InterviewConversationAnalyticsService';

const mockCreate = InterviewConversationEvent.create as jest.Mock;
const mockFind = InterviewConversationEvent.find as jest.Mock;
const mockInterviewFindOne = Interview.findOne as jest.Mock;

const INTERVIEW_ID = '507f1f77bcf86cd799439011';
const USER_ID = '507f1f77bcf86cd799439012';

function baseMove(overrides: Partial<INextInterviewMove> = {}): INextInterviewMove {
  return {
    moveType: 'FOLLOW_UP',
    reasonCode: 'strong_followup_opportunity',
    priority: 700,
    difficultyIntent: 'same',
    remainingBudget: 3,
    questionSource: 'answer_followup',
    ...overrides,
  };
}

beforeEach(() => {
  mockCreate.mockReset();
  mockFind.mockReset();
  mockInterviewFindOne.mockReset();
});

describe('recordEvent — fail-open guarantee', () => {
  it('never throws when the underlying create() rejects with a generic error', async () => {
    mockCreate.mockRejectedValueOnce(new Error('connection reset'));
    await expect(
      recordEvent({ interviewId: INTERVIEW_ID, eventType: 'INTERVIEW_COMPLETED' })
    ).resolves.toBeUndefined();
  });

  it('treats an E11000 duplicate-key rejection as a silent no-op (idempotent event types)', async () => {
    const dupError: any = new Error('duplicate key');
    dupError.code = 11000;
    mockCreate.mockRejectedValueOnce(dupError);
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(
      recordEvent({ interviewId: INTERVIEW_ID, eventType: 'INTERVIEW_COMPLETED' })
    ).resolves.toBeUndefined();
    // The E11000 branch must not even log — it's an EXPECTED outcome, not an error.
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('is a no-op for an invalid interviewId rather than throwing', async () => {
    await expect(recordEvent({ interviewId: 'not-an-object-id', eventType: 'INTERVIEW_COMPLETED' })).resolves.toBeUndefined();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('persists the given fields, defaulting origin to server and occurredAt to now', async () => {
    mockCreate.mockResolvedValueOnce({});
    await recordEvent({
      interviewId: INTERVIEW_ID,
      eventType: 'WARM_UP_PRESENTED',
      mode: 'practice',
      phase: InterviewPhase.WELCOME,
      personality: 'PROFESSIONAL',
    });
    expect(mockCreate).toHaveBeenCalledTimes(1);
    const arg = mockCreate.mock.calls[0][0];
    expect(arg.eventType).toBe('WARM_UP_PRESENTED');
    expect(arg.origin).toBe('server');
    expect(arg.occurredAt).toBeInstanceOf(Date);
  });
});

describe('recordMoveDecisionEvents — questionSource reuse and move-type-specific events', () => {
  it('copies finalMove.questionSource verbatim — never re-derives it from question text', async () => {
    mockCreate.mockResolvedValue({});
    const move = baseMove({ moveType: 'CLAIM_PROBE', questionSource: 'claim_probe', reasonCode: 'unresolved_claim' });

    await recordMoveDecisionEvents({
      interviewId: INTERVIEW_ID,
      questionNumber: 4,
      mode: 'practice',
      finalMove: move,
      previousPhase: InterviewPhase.CORE,
      newPhase: InterviewPhase.DEEP_PROBING,
      history: [],
    });

    const moveEventCall = mockCreate.mock.calls.find((c) => c[0].eventType === 'CLAIM_PROBE_SELECTED');
    expect(moveEventCall).toBeDefined();
    expect(moveEventCall![0].questionSource).toBe('claim_probe');
  });

  it('emits the generic NEXT_MOVE_SELECTED for a move type with no specific mapping', async () => {
    mockCreate.mockResolvedValue({});
    const move = baseMove({ moveType: 'DEEPEN' });
    await recordMoveDecisionEvents({
      interviewId: INTERVIEW_ID,
      questionNumber: 2,
      mode: 'practice',
      finalMove: move,
      previousPhase: InterviewPhase.CORE,
      newPhase: InterviewPhase.CORE,
      history: [],
    });
    const eventTypes = mockCreate.mock.calls.map((c) => c[0].eventType);
    expect(eventTypes).toContain('NEXT_MOVE_SELECTED');
  });

  it('emits MEMORY_CALLBACK_SELECTED for a MEMORY_CALLBACK move', async () => {
    mockCreate.mockResolvedValue({});
    const move = baseMove({ moveType: 'MEMORY_CALLBACK', questionSource: 'memory_callback' });
    await recordMoveDecisionEvents({
      interviewId: INTERVIEW_ID,
      questionNumber: 5,
      mode: 'institute',
      finalMove: move,
      previousPhase: InterviewPhase.CORE,
      newPhase: InterviewPhase.DEEP_PROBING,
      history: [],
    });
    const eventTypes = mockCreate.mock.calls.map((c) => c[0].eventType);
    expect(eventTypes).toContain('MEMORY_CALLBACK_SELECTED');
    expect(eventTypes).not.toContain('NEXT_MOVE_SELECTED');
  });

  it('emits REPETITION_GUARD_TRIGGERED when the move reasonCode is repetition_penalty', async () => {
    mockCreate.mockResolvedValue({});
    const move = baseMove({ moveType: 'SWITCH_COMPETENCY', reasonCode: 'repetition_penalty', questionSource: 'coverage_gap' });
    await recordMoveDecisionEvents({
      interviewId: INTERVIEW_ID,
      questionNumber: 6,
      mode: 'practice',
      finalMove: move,
      previousPhase: InterviewPhase.CORE,
      newPhase: InterviewPhase.CORE,
      history: [],
    });
    const eventTypes = mockCreate.mock.calls.map((c) => c[0].eventType);
    expect(eventTypes).toContain('REPETITION_GUARD_TRIGGERED');
  });

  it('does NOT emit REPETITION_GUARD_TRIGGERED for an unrelated reasonCode', async () => {
    mockCreate.mockResolvedValue({});
    const move = baseMove({ reasonCode: 'blueprint_progression', moveType: 'CONTINUE_BLUEPRINT', questionSource: 'blueprint' });
    await recordMoveDecisionEvents({
      interviewId: INTERVIEW_ID,
      questionNumber: 6,
      mode: 'practice',
      finalMove: move,
      previousPhase: InterviewPhase.CORE,
      newPhase: InterviewPhase.CORE,
      history: [],
    });
    const eventTypes = mockCreate.mock.calls.map((c) => c[0].eventType);
    expect(eventTypes).not.toContain('REPETITION_GUARD_TRIGGERED');
  });

  it('emits FOLLOW_UP_LIMIT_REACHED when the consecutive follow-up streak is at the configured cap and the winning move fell through to a non-follow-up move', async () => {
    mockCreate.mockResolvedValue({});
    // Default maxFollowUpsPerQuestion is 2 — build a 2-long trailing streak
    // of follow-up-family decisions, mirroring exactly what
    // countConsecutiveFollowUpFamilyMoves (the engine's own exported
    // predicate) scans for.
    const history: any[] = [
      { decision: { moveType: 'FOLLOW_UP' } },
      { decision: { moveType: 'DEEPEN' } },
    ];
    const move = baseMove({ moveType: 'CONTINUE_BLUEPRINT', questionSource: 'blueprint', reasonCode: 'blueprint_progression' });

    await recordMoveDecisionEvents({
      interviewId: INTERVIEW_ID,
      questionNumber: 3,
      mode: 'practice',
      finalMove: move,
      previousPhase: InterviewPhase.CORE,
      newPhase: InterviewPhase.CORE,
      answerSignal: { followUpOpportunities: [{ type: 'deepen', topic: 'x', priority: 1 }] } as any,
      history,
    });

    const eventTypes = mockCreate.mock.calls.map((c) => c[0].eventType);
    expect(eventTypes).toContain('FOLLOW_UP_LIMIT_REACHED');
  });

  it('does NOT emit FOLLOW_UP_LIMIT_REACHED when the streak is below the cap', async () => {
    mockCreate.mockResolvedValue({});
    const history: any[] = [{ decision: { moveType: 'FOLLOW_UP' } }];
    const move = baseMove({ moveType: 'CONTINUE_BLUEPRINT', questionSource: 'blueprint', reasonCode: 'blueprint_progression' });

    await recordMoveDecisionEvents({
      interviewId: INTERVIEW_ID,
      questionNumber: 3,
      mode: 'practice',
      finalMove: move,
      previousPhase: InterviewPhase.CORE,
      newPhase: InterviewPhase.CORE,
      answerSignal: { followUpOpportunities: [{ type: 'deepen', topic: 'x', priority: 1 }] } as any,
      history,
    });

    const eventTypes = mockCreate.mock.calls.map((c) => c[0].eventType);
    expect(eventTypes).not.toContain('FOLLOW_UP_LIMIT_REACHED');
  });

  it('emits DEEP_PROBE_ENTERED when the phase transitions into DEEP_PROBING', async () => {
    mockCreate.mockResolvedValue({});
    const move = baseMove({ moveType: 'CLAIM_PROBE', questionSource: 'claim_probe' });
    await recordMoveDecisionEvents({
      interviewId: INTERVIEW_ID,
      questionNumber: 4,
      mode: 'practice',
      finalMove: move,
      previousPhase: InterviewPhase.CORE,
      newPhase: InterviewPhase.DEEP_PROBING,
      history: [],
    });
    const eventTypes = mockCreate.mock.calls.map((c) => c[0].eventType);
    expect(eventTypes).toContain('DEEP_PROBE_ENTERED');
    expect(eventTypes).not.toContain('INTERVIEW_PHASE_ENTERED');
  });

  it('emits DEEP_PROBE_EXITED when the phase transitions OUT of DEEP_PROBING', async () => {
    mockCreate.mockResolvedValue({});
    const move = baseMove({ moveType: 'SWITCH_COMPETENCY', questionSource: 'coverage_gap' });
    await recordMoveDecisionEvents({
      interviewId: INTERVIEW_ID,
      questionNumber: 5,
      mode: 'practice',
      finalMove: move,
      previousPhase: InterviewPhase.DEEP_PROBING,
      newPhase: InterviewPhase.CORE,
      history: [],
    });
    const eventTypes = mockCreate.mock.calls.map((c) => c[0].eventType);
    expect(eventTypes).toContain('DEEP_PROBE_EXITED');
  });

  it('emits the generic INTERVIEW_PHASE_ENTERED for any other real phase change', async () => {
    mockCreate.mockResolvedValue({});
    const move = baseMove({ moveType: 'CONTINUE_BLUEPRINT', questionSource: 'blueprint' });
    await recordMoveDecisionEvents({
      interviewId: INTERVIEW_ID,
      questionNumber: 2,
      mode: 'practice',
      finalMove: move,
      previousPhase: InterviewPhase.WELCOME,
      newPhase: InterviewPhase.CORE,
      history: [],
    });
    const eventTypes = mockCreate.mock.calls.map((c) => c[0].eventType);
    expect(eventTypes).toContain('INTERVIEW_PHASE_ENTERED');
  });

  it('emits NO phase-transition event at all when the phase did not change', async () => {
    mockCreate.mockResolvedValue({});
    const move = baseMove({ moveType: 'CONTINUE_BLUEPRINT', questionSource: 'blueprint' });
    await recordMoveDecisionEvents({
      interviewId: INTERVIEW_ID,
      questionNumber: 2,
      mode: 'practice',
      finalMove: move,
      previousPhase: InterviewPhase.CORE,
      newPhase: InterviewPhase.CORE,
      history: [],
    });
    const eventTypes = mockCreate.mock.calls.map((c) => c[0].eventType);
    expect(eventTypes).not.toContain('INTERVIEW_PHASE_ENTERED');
    expect(eventTypes).not.toContain('DEEP_PROBE_ENTERED');
    expect(eventTypes).not.toContain('DEEP_PROBE_EXITED');
  });

  it('never throws even when every underlying create() call rejects — the caller (e.g. InterviewService.submitAnswer) is never affected', async () => {
    mockCreate.mockRejectedValue(new Error('simulated DB outage'));
    const move = baseMove({ moveType: 'CLAIM_PROBE', reasonCode: 'repetition_penalty', questionSource: 'claim_probe' });
    await expect(
      recordMoveDecisionEvents({
        interviewId: INTERVIEW_ID,
        questionNumber: 4,
        mode: 'practice',
        finalMove: move,
        previousPhase: InterviewPhase.WELCOME,
        newPhase: InterviewPhase.DEEP_PROBING,
        answerSignal: { followUpOpportunities: [] } as any,
        history: [],
      })
    ).resolves.toBeUndefined();
  });
});

describe('getInterviewPathSummary — warm-up exclusion + move-type counting', () => {
  it('returns null for an invalid interviewId', async () => {
    await expect(getInterviewPathSummary('not-an-id')).resolves.toBeNull();
  });

  it('counts WARM_UP_PRESENTED as warmUpUsed=true but NEVER as a real question', async () => {
    const rows = [
      { eventType: 'WARM_UP_PRESENTED' },
      { eventType: 'NEXT_MOVE_SELECTED', moveType: 'CONTINUE_BLUEPRINT' },
      { eventType: 'SCENARIO_PROBE_SELECTED', moveType: 'SCENARIO' },
    ];
    mockFind.mockReturnValue({ select: () => ({ lean: () => Promise.resolve(rows) }) });

    const summary = await getInterviewPathSummary(INTERVIEW_ID);
    expect(summary).not.toBeNull();
    expect(summary!.warmUpUsed).toBe(true);
    // Only the two NEXT_MOVE_SELECTED-family rows count toward real questions — WARM_UP_PRESENTED is excluded by construction.
    expect(summary!.totalRealQuestions).toBe(2);
    expect(summary!.scenarioProbeCount).toBe(1);
  });

  it('reports warmUpUsed=false and totalRealQuestions=0 when there is no warm-up row (e.g. uploaded mode)', async () => {
    mockFind.mockReturnValue({ select: () => ({ lean: () => Promise.resolve([]) }) });
    const summary = await getInterviewPathSummary(INTERVIEW_ID);
    expect(summary!.warmUpUsed).toBe(false);
    expect(summary!.totalRealQuestions).toBe(0);
  });

  it('counts a NEXT_MOVE_SELECTED row with a follow-up-family moveType toward followUpCount', async () => {
    const rows = [
      { eventType: 'NEXT_MOVE_SELECTED', moveType: 'DEEPEN' },
      { eventType: 'NEXT_MOVE_SELECTED', moveType: 'CONTINUE_BLUEPRINT' },
    ];
    mockFind.mockReturnValue({ select: () => ({ lean: () => Promise.resolve(rows) }) });
    const summary = await getInterviewPathSummary(INTERVIEW_ID);
    expect(summary!.followUpCount).toBe(1);
    expect(summary!.totalRealQuestions).toBe(2);
  });
});

describe('recordClientTelemetryBatch — bounded, allowlisted, fail-open', () => {
  it('is a no-op when the interview does not belong to the calling user', async () => {
    mockInterviewFindOne.mockReturnValue({ select: () => ({ lean: () => Promise.resolve(null) }) });
    await recordClientTelemetryBatch({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      events: [{ eventType: 'TTS_PLAYBACK_STARTED', occurredAt: Date.now() }],
    });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('rejects an event whose eventType is not in the client allowlist (e.g. a server-only type)', async () => {
    mockInterviewFindOne.mockReturnValue({ select: () => ({ lean: () => Promise.resolve({ _id: INTERVIEW_ID }) }) });
    mockCreate.mockResolvedValue({});
    await recordClientTelemetryBatch({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      events: [{ eventType: 'INTERVIEW_COMPLETED', occurredAt: Date.now() } as any],
    });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('caps the batch at the maximum size rather than writing an unbounded number of rows', async () => {
    mockInterviewFindOne.mockReturnValue({ select: () => ({ lean: () => Promise.resolve({ _id: INTERVIEW_ID }) }) });
    mockCreate.mockResolvedValue({});
    const events = Array.from({ length: 200 }, () => ({ eventType: 'TTS_PLAYBACK_STARTED', occurredAt: Date.now() }));
    await recordClientTelemetryBatch({ interviewId: INTERVIEW_ID, userId: USER_ID, events });
    expect(mockCreate.mock.calls.length).toBeLessThanOrEqual(50);
  });

  it('never throws even when the interview lookup itself rejects', async () => {
    mockInterviewFindOne.mockImplementation(() => {
      throw new Error('simulated DB outage');
    });
    await expect(
      recordClientTelemetryBatch({ interviewId: INTERVIEW_ID, userId: USER_ID, events: [{ eventType: 'TTS_PLAYBACK_STARTED', occurredAt: Date.now() }] })
    ).resolves.toBeUndefined();
  });
});
