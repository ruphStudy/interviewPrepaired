import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http } from 'msw';
import { CONCEPT_REGISTRY, detectConcepts } from '../../utils/conceptRegistry';
import { MAX_PREDICTIVE_BRANCHES, derivePredictiveBranches, matchPreparedBranch, withFinalConceptPass } from '../../utils/predictiveBranches';
import { createTelemetryBuffer, DEFAULT_TELEMETRY_BUFFER_MAX_SIZE, type ClientTelemetryEvent } from '../../utils/clientTelemetry';
import { useClientTelemetry } from '../../hooks/useClientTelemetry';
import { API, SESSIONS, bearerOf, fail, ok, server } from '../../test/fakeBackend';
import { INTERVIEW_ID } from './helpers';
import type { ClientTelemetryEventPayload } from '../../api/interviewApi';

describe('local concept detection (no network, no AI)', () => {
  it('[TC-FE-VOICE-042] detects aliases case-insensitively on word boundaries, including multi-word and punctuated aliases', () => {
    expect(detectConcepts('We moved to K8S and added a Load Balancer with CI/CD').sort()).toEqual(['cicd', 'kubernetes', 'loadBalancing']);
    expect(detectConcepts('Our reactive pipeline is nodelike')).toEqual([]);
    expect(detectConcepts('React, react and REACT')).toEqual(['react']);
  });

  it('[TC-FE-VOICE-043] empty or whitespace input yields nothing; every registry key has a label and at least one alias', () => {
    expect(detectConcepts('')).toEqual([]);
    expect(detectConcepts('   \n ')).toEqual([]);
    for (const [key, entry] of Object.entries(CONCEPT_REGISTRY)) {
      expect(entry.label, key).toBeTruthy();
      expect(entry.aliases.length, key).toBeGreaterThan(0);
    }
  });
});

describe('predictive branches (local bookkeeping only)', () => {
  it('[TC-FE-VOICE-044] keeps at most three branches, most recent first, with probe-type hints by concept family', () => {
    const branches = derivePredictiveBranches(['redis', 'docker', 'react', 'authentication'], undefined, 42);
    expect(MAX_PREDICTIVE_BRANCHES).toBe(3);
    expect(branches.map((b) => b.conceptKey)).toEqual(['authentication', 'react', 'docker']);
    expect(branches[0]).toMatchObject({ likelyProbeTypes: ['edge-cases', 'failure-handling'], sourcePartialConcept: 'Authentication', preparedAt: 42, competencyKey: undefined });
    expect(branches[1].likelyProbeTypes).toEqual(['deeper-example']);
    expect(branches[2].likelyProbeTypes).toEqual(['operational-detail', 'tradeoffs']);
    expect(derivePredictiveBranches([], undefined, 1)).toEqual([]);
    expect(derivePredictiveBranches(['redis'], undefined, 1, 0)).toEqual([]);
  });

  it('[TC-FE-VOICE-045] a concept that continues the current question context gains +0.2 confidence; ties go to the most recent concept', () => {
    const plain = derivePredictiveBranches(['redis', 'docker'], undefined, 1);
    expect(plain.map((b) => [b.conceptKey, Number(b.confidence.toFixed(2))])).toEqual([['docker', 0.8], ['redis', 0.6]]);
    const withContext = derivePredictiveBranches(['redis', 'docker'], { expectedPoints: ['Explain Redis eviction'] }, 1);
    expect(withContext.map((b) => [b.conceptKey, Number(b.confidence.toFixed(2))])).toEqual([['docker', 0.8], ['redis', 0.8]]);
    const boosted = derivePredictiveBranches(['redis', 'kafka', 'docker', 'mysql'], { followUpTopics: ['docker networking'] }, 1);
    expect(boosted.map((b) => b.conceptKey)).toEqual(['docker', 'mysql', 'kafka']);
    expect(boosted[0].confidence).toBeLessThanOrEqual(1);
  });

  it('[TC-FE-VOICE-046] matches the real next question to the best prepared branch, or null when nothing matches', () => {
    const branches = derivePredictiveBranches(['kafka', 'redis'], undefined, 1);
    expect(matchPreparedBranch(branches, { question: 'How would Kafka and Redis interact?' })?.conceptKey).toBe('redis');
    expect(matchPreparedBranch(branches, { question: 'Tell me about yourself', followUpTopics: ['kafka partitions'] })?.conceptKey).toBe('kafka');
    expect(matchPreparedBranch(branches, { question: 'Tell me about yourself' })).toBeNull();
    expect(matchPreparedBranch(branches, null)).toBeNull();
    expect(matchPreparedBranch([], { question: 'Redis?' })).toBeNull();
    expect(matchPreparedBranch(branches, { question: '   ' })).toBeNull();
  });

  it('[TC-FE-VOICE-047] the final concept pass adds concepts mentioned only at the end, without duplicates', () => {
    expect(withFinalConceptPass(['redis'], 'Redis plus GraphQL at the end')).toEqual(['redis', 'graphql']);
  });
});

describe('client telemetry buffer', () => {
  const ev = (n: number): ClientTelemetryEvent => ({ eventType: 'AVATAR_STATE_CHANGED', occurredAt: n });

  it('[TC-FE-VOICE-048] signals a flush exactly when the bound is reached and drains in FIFO order', () => {
    const buffer = createTelemetryBuffer(3);
    expect(buffer.push(ev(1))).toBe(false);
    expect(buffer.push(ev(2))).toBe(false);
    expect(buffer.push(ev(3))).toBe(true);
    expect(buffer.drain().map((e) => e.occurredAt)).toEqual([1, 2, 3]);
    expect(buffer.size()).toBe(0);
    expect(buffer.drain()).toEqual([]);
  });

  it('[TC-FE-VOICE-049] if not drained it keeps only the newest events up to the bound; a bound below 1 becomes 1', () => {
    const buffer = createTelemetryBuffer(2);
    [1, 2, 3, 4].forEach((n) => buffer.push(ev(n)));
    expect(buffer.drain().map((e) => e.occurredAt)).toEqual([3, 4]);
    const tiny = createTelemetryBuffer(0);
    expect(tiny.push(ev(1))).toBe(true);
    expect(DEFAULT_TELEMETRY_BUFFER_MAX_SIZE).toBe(20);
  });
});

describe('useClientTelemetry (batched, fire-and-forget)', () => {
  function telemetryBackend(status = 200) {
    const batches: Array<{ id: string; auth: string | null; events: ClientTelemetryEventPayload[] }> = [];
    server.use(
      http.post(`${API}/interview/:id/client-telemetry`, async ({ params, request }) => {
        const body = (await request.json()) as { events: ClientTelemetryEventPayload[] };
        batches.push({ id: String(params.id), auth: bearerOf(request), events: body.events });
        return status === 200 ? ok({}) : fail(status, 'telemetry rejected');
      })
    );
    return batches;
  }

  it('[TC-FE-VOICE-050] events are batched: nothing is sent until the 20th event, which sends all 20 in one request', async () => {
    const { token } = SESSIONS.INDIVIDUAL_USER();
    const batches = telemetryBackend();
    const { result } = renderHook(() => useClientTelemetry(INTERVIEW_ID));
    for (let i = 0; i < 19; i += 1) result.current.record('AVATAR_STATE_CHANGED', { questionNumber: 1, data: { from: 'IDLE', to: 'SPEAKING' } });
    await new Promise((r) => setTimeout(r, 30));
    expect(batches).toHaveLength(0);
    result.current.record('TTS_PLAYBACK_STARTED', { questionNumber: 2 });
    await waitFor(() => expect(batches).toHaveLength(1));
    expect(batches[0]).toMatchObject({ id: INTERVIEW_ID, auth: token });
    expect(batches[0].events).toHaveLength(20);
    expect(batches[0].events[19]).toMatchObject({ eventType: 'TTS_PLAYBACK_STARTED', questionNumber: 2 });
    expect(typeof batches[0].events[0].occurredAt).toBe('number');
  });

  it('[TC-FE-VOICE-051] buffered events are flushed every 15 s and on unmount; an empty buffer sends nothing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    SESSIONS.INDIVIDUAL_USER();
    const batches = telemetryBackend();
    const { result, unmount } = renderHook(() => useClientTelemetry(INTERVIEW_ID));
    result.current.record('STALE_AUDIO_PLAN_DISCARDED');
    await act(async () => void (await vi.advanceTimersByTimeAsync(15_000)));
    await waitFor(() => expect(batches).toHaveLength(1));
    await act(async () => void (await vi.advanceTimersByTimeAsync(15_000)));
    expect(batches).toHaveLength(1);
    result.current.record('MICRO_BEHAVIOR_TRIGGERED', { data: { type: 'BLINK' } });
    unmount();
    await waitFor(() => expect(batches).toHaveLength(2));
    expect(batches[1].events.map((e) => e.eventType)).toEqual(['MICRO_BEHAVIOR_TRIGGERED']);
  });

  it('[TC-FE-VOICE-052] without an interview id nothing is sent, and an explicit flush drains the buffer', async () => {
    SESSIONS.INDIVIDUAL_USER();
    const batches = telemetryBackend();
    const { result, rerender } = renderHook((p: { id?: string }) => useClientTelemetry(p.id), { initialProps: { id: undefined as string | undefined } });
    result.current.record('AVATAR_FALLBACK_USED');
    result.current.flush();
    await new Promise((r) => setTimeout(r, 30));
    expect(batches).toHaveLength(0);
    rerender({ id: INTERVIEW_ID });
    result.current.record('AVATAR_FALLBACK_USED');
    result.current.flush();
    await waitFor(() => expect(batches).toHaveLength(1));
    expect(batches[0].events).toHaveLength(1);
  });

  it('[TC-FE-VOICE-053] a telemetry request failure is swallowed (no throw, no unhandled rejection)', async () => {
    SESSIONS.INDIVIDUAL_USER();
    const batches = telemetryBackend(500);
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const { result } = renderHook(() => useClientTelemetry(INTERVIEW_ID));
      result.current.record('AVATAR_VIDEO_LOAD_FAILED', { data: { clipId: 'script1' } });
      expect(() => result.current.flush()).not.toThrow();
      await waitFor(() => expect(batches).toHaveLength(1));
      await new Promise((r) => setTimeout(r, 30));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});
