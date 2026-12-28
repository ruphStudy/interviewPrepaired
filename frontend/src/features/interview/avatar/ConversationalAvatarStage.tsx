import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CONVERSATIONAL_PRELOAD_CLIP_IDS,
  LOOPING_STATES,
  ONE_SHOT_STATES,
  ORDERED_FALLBACK_STATES,
  computeClipFraming,
  getAllConversationalClips,
  getConversationalPoolForState,
  type AvatarClip,
  type AvatarVideoState,
} from './avatarVideoConfig';
import { PresentationState } from '../../../hooks/useInterviewPresentationState';
import type { ConversationState } from '../conversation/conversationMachine';
import { CAPTURE_PHASES } from '../conversation/conversationMachine';
import type { QuestionVisualIntent } from './avatarVideoConfig';
import { prefersReducedMotion } from '../../../utils/reducedMotion';
import interviewerIdleImage from '../../../assets/media/interviewer-idle.png';

/**
 * Interview Experience 2.0 — the avatar of the conversational room.
 *
 * Driven ONLY by real interviewer-audio events (via the conversation state):
 * the speaking clip shows exactly while the audio reports `playing`; while the
 * audio is loading, buffering, paused or blocked the interviewer looks
 * attentive instead; listening during the candidate's turn; acknowledge /
 * thinking during evaluation; welcome / closing at the start / end.
 *
 * Rendering: two stacked, always-muted video layers crossfade (the incoming
 * layer becomes visible only on its own real `playing` event, so the outgoing
 * frame stays until a real frame replaces it); a looping clip is crossfaded
 * into a fresh copy of itself just before its end, hiding loop seams; under
 * both layers sits the target clip's own first frame (local poster), so a
 * slow, failed or blocked video never shows a white or black frame. Every
 * clip is framed with the same subject size (computeClipFraming). An optional
 * clip that fails to load is remembered and skipped silently.
 */

const CROSSFADE_MS = 300;
const LOOP_LEAD_S = 0.4;

const SPEAKING_FOR_INTENT: Record<QuestionVisualIntent, AvatarVideoState> = {
  normal: 'normalQuestion',
  followUp: 'probe',
  topicChange: 'transition',
  clarification: 'clarify',
  challenge: 'challenge',
  callback: 'callback',
};

/** Pure: which avatar video state the conversational room shows right now. */
export function deriveConversationalVideoState(
  state: ConversationState,
  presentationState: PresentationState,
  intent: QuestionVisualIntent
): AvatarVideoState {
  const playback = state.playback;
  if (playback && playback.status === 'playing') {
    switch (playback.kind) {
      case 'greeting':
        return 'welcome';
      case 'reminder':
        return 'reminder';
      case 'closing':
        return 'closing';
      default:
        return SPEAKING_FOR_INTENT[intent];
    }
  }
  if (playback) return CAPTURE_PHASES.has(state.phase) ? 'listening' : 'waiting';
  switch (state.phase) {
    case 'idle':
    case 'exited':
      return 'idle';
    case 'listening':
    case 'silence':
    case 'prompting':
    case 'candidateSpeaking':
    case 'candidateThinking':
    case 'autoSubmitCountdown':
    case 'paused':
      return 'listening';
    case 'submitting':
    case 'nextQuestion':
      return presentationState === PresentationState.ANSWER_FINALIZING || presentationState === PresentationState.ACKNOWLEDGING
        ? 'acknowledge'
        : 'thinking';
    case 'completed':
      return 'closingNod';
    default:
      return 'waiting';
  }
}

/** Clips that failed to load/decode this page session (missing optional assets): never retried. */
const failedClipIds = new Set<string>();
export function resetFailedAvatarClips() {
  failedClipIds.clear();
}
export function markAvatarClipFailed(id: string) {
  failedClipIds.add(id);
}
/** Posters that failed to load this page session: the static interviewer image stands in (never a broken image). */
const failedPosters = new Set<string>();
export function resetFailedAvatarPosters() {
  failedPosters.clear();
}

/** Pure: the clip to show for a state — the first working clip of an ordered chain, else a non-repeating pick. */
export function selectConversationalClip(state: AvatarVideoState, lastId: string | undefined, random: () => number = Math.random): AvatarClip | null {
  const pool = getConversationalPoolForState(state).filter((c) => !failedClipIds.has(c.id));
  if (pool.length === 0) return null;
  // An optional purpose-made clip (e.g. the seamless listening loop) is preferred while it works.
  if (ORDERED_FALLBACK_STATES.has(state) || pool.length === 1 || pool[0].optional) return pool[0];
  const choices = pool.filter((c) => c.id !== lastId);
  const from = choices.length > 0 ? choices : pool;
  return from[Math.floor(random() * from.length)];
}

export interface ConversationalAvatarStageProps {
  videoState: AvatarVideoState;
  label: string;
  dotClass: string;
  onTelemetryEvent?: (eventType: string, data?: Record<string, string | number | boolean>) => void;
}

interface Layer {
  clip: AvatarClip | null;
  token: number;
}

export const ConversationalAvatarStage: React.FC<ConversationalAvatarStageProps> = ({ videoState, label, dotClass, onTelemetryEvent }) => {
  const reducedMotion = prefersReducedMotion();
  const emit = (eventType: string, data?: Record<string, string | number | boolean>) => {
    try {
      onTelemetryEvent?.(eventType, data);
    } catch {
      // Telemetry never affects rendering.
    }
  };

  const stageRef = useRef<HTMLDivElement>(null);
  const [aspect, setAspect] = useState(9 / 16);
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r && r.width > 0 && r.height > 0) setAspect(r.height / r.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Desired clip for the current state (re-picked only when the state changes or a clip fails).
  const lastIdByState = useRef<Partial<Record<AvatarVideoState, string>>>({});
  const [failureTick, setFailureTick] = useState(0);
  const desired = useMemo(() => {
    if (videoState === 'idle') return null;
    const picked = selectConversationalClip(videoState, lastIdByState.current[videoState]);
    if (picked) lastIdByState.current[videoState] = picked.id;
    return picked;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoState, failureTick]);
  const loop = LOOPING_STATES.has(videoState) && !ONE_SHOT_STATES.has(videoState);

  const videoRefs = [useRef<HTMLVideoElement>(null), useRef<HTMLVideoElement>(null)];
  const [layers, setLayers] = useState<[Layer, Layer]>([
    { clip: null, token: 0 },
    { clip: null, token: 0 },
  ]);
  const [active, setActive] = useState<0 | 1 | null>(null);
  // The token each layer last really played: a video that never played (failed, still loading) is never shown,
  // and an outgoing clip stays opaque while its layer fades out.
  const [playedTokens, setPlayedTokens] = useState<[number | null, number | null]>([null, null]);
  const [, setPosterFailureTick] = useState(0);
  const pendingRef = useRef<{ layer: 0 | 1; token: number } | null>(null);
  const activeRef = useRef<0 | 1 | null>(null);
  activeRef.current = active;
  const tokenRef = useRef(0);
  const fadeTimerRef = useRef<number | null>(null);

  const loadInto = useCallback((clip: AvatarClip) => {
    const target: 0 | 1 = activeRef.current === 0 ? 1 : 0;
    const token = ++tokenRef.current;
    pendingRef.current = { layer: target, token };
    setLayers((prev) => {
      const next: [Layer, Layer] = [prev[0], prev[1]];
      next[target] = { clip, token };
      return next;
    });
  }, []);

  // A new desired clip: load it into the standby layer.
  useEffect(() => {
    if (!desired) {
      pendingRef.current = null;
      setActive(null);
      return;
    }
    const a = activeRef.current;
    if (a !== null && layers[a].clip?.id === desired.id && !pendingRef.current) return;
    loadInto(desired);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desired?.id, loadInto]);

  // Start playback of whichever layer just received a clip.
  useEffect(() => {
    const pending = pendingRef.current;
    if (!pending) return;
    const el = videoRefs[pending.layer].current;
    if (!el) return;
    el.muted = true;
    try {
      el.currentTime = 0;
    } catch {
      // Not seekable yet.
    }
    const p = el.play();
    if (p && typeof p.catch === 'function') {
      p.catch((err: { name?: string }) => {
        if (err?.name === 'AbortError') return;
        emit('AVATAR_AUTOPLAY_BLOCKED', { reason: err?.name ? String(err.name) : 'unknown' });
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layers]);

  useEffect(
    () => () => {
      if (fadeTimerRef.current) window.clearTimeout(fadeTimerRef.current);
    },
    []
  );

  const onPlaying = (layerIndex: 0 | 1) => {
    const pending = pendingRef.current;
    if (!pending || pending.layer !== layerIndex || layers[layerIndex].token !== pending.token) return;
    pendingRef.current = null;
    const previous = activeRef.current;
    const playedToken = pending.token;
    setPlayedTokens((prev) => {
      const next: [number | null, number | null] = [prev[0], prev[1]];
      next[layerIndex] = playedToken;
      return next;
    });
    setActive(layerIndex);
    if (previous !== null && previous !== layerIndex) {
      if (fadeTimerRef.current) window.clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = window.setTimeout(() => {
        const old = videoRefs[previous].current;
        try {
          old?.pause();
        } catch {
          // Already paused.
        }
      }, reducedMotion ? 0 : CROSSFADE_MS);
    }
  };

  const onError = (layerIndex: 0 | 1) => {
    const clip = layers[layerIndex].clip;
    if (!clip) return;
    const wasPending = pendingRef.current?.layer === layerIndex;
    if (wasPending) pendingRef.current = null;
    if (!failedClipIds.has(clip.id)) {
      failedClipIds.add(clip.id);
      if (!clip.optional) emit('AVATAR_VIDEO_LOAD_FAILED', { clipId: clip.id });
    }
    // Re-pick: the next clip in the chain (or another clip of the pool); the poster covers the gap.
    setFailureTick((t) => t + 1);
  };

  const onTimeUpdate = (layerIndex: 0 | 1) => {
    if (activeRef.current !== layerIndex || pendingRef.current) return;
    const el = videoRefs[layerIndex].current;
    const clip = layers[layerIndex].clip;
    if (!el || !clip) return;
    const end = clip.endAt ?? (Number.isFinite(el.duration) ? el.duration : 0);
    if (!end) return;
    if (loop && end - el.currentTime <= LOOP_LEAD_S) {
      // Seamless loop: crossfade into a fresh copy (or the next pick) before the end/seam.
      const next = selectConversationalClip(videoState, clip.id) ?? clip;
      loadInto(next);
    } else if (!loop && clip.endAt && el.currentTime >= clip.endAt) {
      el.pause();
    }
  };

  // Warm the high-frequency clips and their posters once.
  useEffect(() => {
    const links: HTMLLinkElement[] = [];
    const add = (href: string, as: 'video' | 'image') => {
      if (document.querySelector(`link[rel="preload"][href="${href}"]`)) return;
      const link = document.createElement('link');
      link.rel = 'preload';
      link.as = as;
      link.href = href;
      if (as === 'video') link.type = 'video/mp4';
      document.head.appendChild(link);
      links.push(link);
    };
    const all = getAllConversationalClips();
    for (const c of all) if (CONVERSATIONAL_PRELOAD_CLIP_IDS.has(c.id)) add(c.src, 'video');
    // Posters of the warmed clips only (the full set is ~1.1 MB); any other poster loads when its clip is first shown.
    for (const poster of new Set(all.filter((c) => CONVERSATIONAL_PRELOAD_CLIP_IDS.has(c.id)).map((c) => c.poster).filter((p): p is string => !!p))) add(poster, 'image');
    return () => links.forEach((l) => l.remove());
  }, []);

  const shownClip = desired ?? (active !== null ? layers[active].clip : null);
  // A clip without its own first frame (an optional asset the team adds later) borrows the first frame of the next
  // working clip of the same state, framed for that clip's family — never a blank or a different-looking still.
  const posterClip =
    shownClip && !shownClip.poster
      ? getConversationalPoolForState(videoState).find((c) => !!c.poster && !failedClipIds.has(c.id)) ?? shownClip
      : shownClip;
  const posterFraming = computeClipFraming(posterClip?.framing, aspect);
  const posterSrc = posterClip?.poster && !failedPosters.has(posterClip.poster) ? posterClip.poster : null;
  const fade = reducedMotion ? 0 : CROSSFADE_MS;

  return (
    <div ref={stageRef} className="relative w-full h-full bg-mentor-card overflow-hidden" data-testid="conversational-avatar" data-video-state={videoState}>
      {/* Bottom layer: the target clip's own first frame (or the static interviewer image) — never blank. */}
      <img
        src={posterSrc ?? interviewerIdleImage}
        alt="Interviewer"
        onError={() => {
          if (!posterSrc || failedPosters.has(posterSrc)) return;
          failedPosters.add(posterSrc);
          setPosterFailureTick((t) => t + 1);
        }}
        className="absolute inset-0 w-full h-full object-cover"
        style={posterSrc ? { objectPosition: posterFraming.objectPosition, transform: posterFraming.transform, transformOrigin: posterFraming.transformOrigin } : undefined}
      />
      {layers.map((layer, i) => {
        const index = i as 0 | 1;
        if (!layer.clip) return null;
        const framing = computeClipFraming(layer.clip.framing, aspect);
        const visible = active === index;
        return (
          <div
            key={`layer-${index}`}
            className="absolute inset-0 transition-opacity ease-linear"
            style={{ opacity: visible ? 1 : 0, transitionDuration: `${fade}ms`, transform: framing.transform, transformOrigin: framing.transformOrigin, zIndex: visible ? 2 : 1 }}
            data-layer={index}
            data-clip-id={layer.clip.id}
          >
            <video
              ref={videoRefs[index]}
              src={layer.clip.src}
              poster={layer.clip.poster && !failedPosters.has(layer.clip.poster) ? layer.clip.poster : undefined}
              muted
              playsInline
              loop={loop && !layer.clip.endAt}
              preload="auto"
              aria-hidden="true"
              onPlaying={() => onPlaying(index)}
              onError={() => onError(index)}
              onTimeUpdate={() => onTimeUpdate(index)}
              className="w-full h-full object-cover"
              style={{ objectPosition: framing.objectPosition, transform: layer.clip.mirrored ? 'scaleX(-1)' : undefined, opacity: playedTokens[index] === layer.token ? 1 : 0 }}
            />
          </div>
        );
      })}
      <div className="absolute inset-x-0 bottom-0 z-10 flex items-center justify-between gap-3 px-4 py-3 bg-gradient-to-t from-black/60 via-black/10 to-transparent pointer-events-none">
        <span className="text-sm font-semibold text-white drop-shadow">AI Interviewer</span>
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-white bg-black/35 px-2.5 py-1 rounded-full">
          <span className={`w-1.5 h-1.5 rounded-full ${dotClass}`} />
          {label}
        </span>
      </div>
    </div>
  );
};

export default ConversationalAvatarStage;
