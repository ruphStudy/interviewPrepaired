/**
 * Interview Experience 2.0 — resolves interviewer audio for one interview
 * segment (a stored question or a fixed PHRASE_LIBRARY phrase) through
 * POST /interview/:interviewId/audio.
 *
 * Contract (brief §2):
 * - never throws: any network/server error becomes `browser_fallback`, and the
 *   caller then speaks `text` with speechSynthesis (emergency fallback only);
 * - a small in-memory map per interview, keyed by `${segment}|${language}`, so
 *   the same item is never requested twice (concurrent callers share one
 *   in-flight request);
 * - `prefetchInterviewAudio` warms the next question without blocking.
 *
 * The server resolves the text itself; this client never sends text.
 */
import interviewApi from '../api/interviewApi';
import type { InterviewAudioSegment, ResolvedInterviewAudio } from '../types/interviewConversation';

export type { InterviewAudioSegment, ResolvedInterviewAudio } from '../types/interviewConversation';

export interface ResolveInterviewAudioOptions {
  /**
   * Text to speak if the request fails before the server answers (the
   * server's own `text` is always preferred). Typically the question text
   * already on screen.
   */
  fallbackText?: string;
}

/**
 * Signed URLs expire (storage TTL, default 15 min server-side), so a cached
 * entry is reused only for a conservative window shorter than that.
 */
const ENTRY_TTL_MS = 8 * 60 * 1000;
const MAX_ENTRIES_PER_INTERVIEW = 64;

interface CacheEntry {
  promise: Promise<ResolvedInterviewAudio>;
  createdAt: number;
}

const cacheByInterview = new Map<string, Map<string, CacheEntry>>();

export function segmentCacheKey(segment: InterviewAudioSegment, language: string): string {
  const segmentPart = segment.kind === 'question' ? `question:${segment.questionIndex}` : `phrase:${segment.phraseId}`;
  return `${segmentPart}|${language}`;
}

function browserFallback(language: string, text: string, reason: string): ResolvedInterviewAudio {
  return { source: 'browser_fallback', language, text, reason };
}

function isUsableResponse(value: unknown): value is ResolvedInterviewAudio {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<ResolvedInterviewAudio>;
  if (v.source !== 'cache' && v.source !== 'generated' && v.source !== 'asset' && v.source !== 'browser_fallback') return false;
  if (typeof v.text !== 'string') return false;
  if (v.source !== 'browser_fallback' && (typeof v.url !== 'string' || v.url.length === 0)) return false;
  return true;
}

async function requestAudio(
  interviewId: string,
  segment: InterviewAudioSegment,
  language: string,
  fallbackText: string,
): Promise<{ result: ResolvedInterviewAudio; cacheable: boolean }> {
  try {
    const data = await interviewApi.getInterviewAudio(interviewId, segment, language);
    if (!isUsableResponse(data)) {
      return { result: browserFallback(language, fallbackText, 'invalid_response'), cacheable: false };
    }
    return { result: { ...data, language: data.language || language }, cacheable: true };
  } catch {
    // Network error, 4xx/5xx, rate limit: never surface to the interview UI.
    return { result: browserFallback(language, fallbackText, 'network_error'), cacheable: false };
  }
}

function getInterviewMap(interviewId: string): Map<string, CacheEntry> {
  let map = cacheByInterview.get(interviewId);
  if (!map) {
    map = new Map();
    cacheByInterview.set(interviewId, map);
  }
  return map;
}

export function resolveInterviewAudio(
  interviewId: string,
  segment: InterviewAudioSegment,
  language: string,
  options: ResolveInterviewAudioOptions = {},
): Promise<ResolvedInterviewAudio> {
  const fallbackText = options.fallbackText ?? '';
  if (!interviewId) return Promise.resolve(browserFallback(language, fallbackText, 'missing_interview'));

  const map = getInterviewMap(interviewId);
  const key = segmentCacheKey(segment, language);
  const existing = map.get(key);
  if (existing && Date.now() - existing.createdAt < ENTRY_TTL_MS) {
    return existing.promise;
  }

  const promise = requestAudio(interviewId, segment, language, fallbackText).then(({ result, cacheable }) => {
    // A failed request is forgotten so a later call may retry; a server answer
    // (including a deliberate server-side browser_fallback) is kept.
    if (!cacheable && map.get(key)?.promise === promise) map.delete(key);
    return result;
  });
  map.set(key, { promise, createdAt: Date.now() });
  if (map.size > MAX_ENTRIES_PER_INTERVIEW) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined && oldestKey !== key) map.delete(oldestKey);
  }
  return promise;
}

/** Fire-and-forget warm-up for an upcoming segment. Never throws, never rejects. */
export function prefetchInterviewAudio(
  interviewId: string,
  segment: InterviewAudioSegment,
  language: string,
  options: ResolveInterviewAudioOptions = {},
): void {
  void resolveInterviewAudio(interviewId, segment, language, options).catch(() => undefined);
}

/** Drops cached entries for one interview (exit/complete) or for all interviews. */
export function clearInterviewAudioCache(interviewId?: string): void {
  if (interviewId) cacheByInterview.delete(interviewId);
  else cacheByInterview.clear();
}
