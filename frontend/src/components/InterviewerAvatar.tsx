import React, { useEffect, useRef, useState } from 'react';
import type { AvatarClip } from '../features/interview/avatar/avatarVideoConfig';
import { computeClipFraming, getAllConfiguredClips, isPreloadClip } from '../features/interview/avatar/avatarVideoConfig';
import type { AvatarReactionOutput } from '../features/interview/avatar/avatarReactionManager';
import { prefersReducedMotion } from '../utils/reducedMotion';
import { Mic } from 'lucide-react';
// QA-BL-011: imported through Vite so the built bundle gets a hashed URL (a /src/... path only exists on the dev server).
import interviewerIdleImage from '../assets/media/interviewer-idle.png';

// Same static fallback already used by the pre-existing InterviewAvatar —
// reused as-is so "no reusable-video asset available/loaded" degrades to
// the EXACT same known-good visual, never a new fallback asset.
const INTERVIEWER_IMAGE = interviewerIdleImage;

const CROSSFADE_MS = 220;
// If the incoming clip hasn't reached `loadeddata` within this long, show it
// anyway rather than holding the outgoing frame indefinitely (slow network).
const READY_FALLBACK_MS = 1200;

// The small, frequently-used clip set (welcome/normal-question/listening/
// thinking/nod/closing — see PRELOAD_CLIP_IDS) that's worth warming the
// browser's cache for ahead of actually being needed. Computed once at
// module scope — purely derived from the static config.
const PRELOAD_CLIPS = getAllConfiguredClips().filter(isPreloadClip);

interface InterviewerAvatarProps {
  /** Output of `useAvatarReactionManager` — this component only renders it, never derives state itself. */
  video: AvatarReactionOutput;
  className?: string;
  /** Same telemetry contract as the pre-existing InterviewAvatar — optional, never affects rendering if it throws. */
  onTelemetryEvent?: (eventType: string, data?: Record<string, string | number | boolean>) => void;
}

const STATE_LABELS: Partial<Record<string, string>> = {
  idle: 'Ready',
  welcome: 'Speaking',
  normalQuestion: 'Speaking',
  probe: 'Speaking',
  transition: 'Speaking',
  clarify: 'Speaking',
  challenge: 'Speaking',
  callback: 'Speaking',
  listening: 'Listening',
  waiting: 'Listening',
  thinking: 'Thinking',
  acknowledge: 'Listening',
  nod: 'Listening',
  smile: 'Listening',
  closing: 'Speaking',
  closingNod: 'Completed',
  reminder: 'Speaking',
};
const STATE_DOT: Partial<Record<string, string>> = {
  idle: 'bg-gray-400',
  listening: 'bg-green-400',
  waiting: 'bg-green-400',
  acknowledge: 'bg-green-400',
  nod: 'bg-green-400',
  smile: 'bg-green-400',
  thinking: 'bg-yellow-400',
  closingNod: 'bg-emerald-400',
};

/**
 * Reusable-avatar-video renderer. Visual only: the AI interviewer's actual
 * VOICE remains the existing Google/browser TTS (`useSpeechInterview`/
 * `voiceService`) — this component never plays any audio from its own
 * video elements (always `muted`), and never decides WHEN to speak, only
 * WHAT TO SHOW while speaking/listening/thinking, per `video` (already
 * resolved by `useAvatarReactionManager`).
 *
 * Crossfades between the previous and current clip (plain CSS opacity,
 * ~220ms) to avoid a hard cut/blank-frame; skipped entirely when the user
 * prefers reduced motion (the new clip simply appears). Falls back to the
 * existing static idle image whenever there's no clip to show (idle state)
 * or playback/load fails for any reason — the interview/TTS flow is never
 * blocked by any of this.
 */
export const InterviewerAvatar: React.FC<InterviewerAvatarProps> = ({ video, className = '', onTelemetryEvent }) => {
  const emitTelemetry = (eventType: string, data?: Record<string, string | number | boolean>) => {
    try {
      onTelemetryEvent?.(eventType, data);
    } catch {
      // Telemetry must never affect avatar rendering/playback.
    }
  };

  const reducedMotion = prefersReducedMotion();

  const [current, setCurrent] = useState<AvatarClip | null>(video.clip);
  const [previous, setPrevious] = useState<AvatarClip | null>(null);
  const [fadingIn, setFadingIn] = useState(false);
  // True once the CURRENT clip has reached `loadeddata` (or the bounded
  // fallback below elapsed) — gates when the crossfade/old-frame removal is
  // allowed to happen, so the outgoing frame is never dropped for a clip
  // that isn't actually paintable yet (the previous blank/black-frame lag).
  // Starts false (never assumed ready) — this also covers the very FIRST
  // clip ever shown (mount, no `previous` to crossfade from), so an
  // unready/black video frame can never be shown in its place either; see
  // `videoVisible` below.
  const [currentReady, setCurrentReady] = useState(false);
  const [mediaError, setMediaError] = useState(false);
  // Per-clip load failure — falls back to the static idle image, same as
  // `playbackBlocked`. Deliberately separate from `mediaError` (reserved for
  // the fallback IMAGE itself failing) so one bad clip load doesn't
  // permanently replace the avatar with the "unavailable" screen for the
  // rest of the interview.
  const [videoError, setVideoError] = useState(false);
  const [playbackBlocked, setPlaybackBlocked] = useState(false);
  const fadeTimerRef = useRef<number | null>(null);

  const currentVideoRef = useRef<HTMLVideoElement>(null);
  // QA-BL-511: square (1080x1080) and wide (16:9) clips are framed per family so the head is never cropped and the
  // wide clips' watermark stays out of view — the same normalisation as the conversational stage.
  const rootRef = useRef<HTMLDivElement>(null);
  const [aspect, setAspect] = useState(9 / 16);
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r && r.width > 0 && r.height > 0) setAspect(r.height / r.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const framedStyle = (clip: AvatarClip): React.CSSProperties => {
    const f = computeClipFraming(clip.framing, aspect);
    return { objectPosition: f.objectPosition, transform: `${f.transform}${clip.mirrored ? ' scaleX(-1)' : ''}`, transformOrigin: f.transformOrigin };
  };

  // Warm the browser's cache for the small, frequently-used clip set as soon
  // as the avatar mounts — without this, even a "preloaded" clip only starts
  // fetching once its <video> element actually mounts (i.e. exactly when
  // it's needed), which is the main source of the initial-clip/old-image
  // flash. Native <link rel="preload">, not a hidden <video> bank, so it
  // never competes for a decoder before playback is actually requested.
  useEffect(() => {
    const links: HTMLLinkElement[] = [];
    for (const clip of PRELOAD_CLIPS) {
      if (document.querySelector(`link[rel="preload"][href="${clip.src}"]`)) continue;
      const link = document.createElement('link');
      link.rel = 'preload';
      link.as = 'video';
      link.type = 'video/mp4';
      link.href = clip.src;
      document.head.appendChild(link);
      links.push(link);
    }
    return () => links.forEach((l) => l.remove());
  }, []);

  // Swap in a new clip whenever the resolved clip (by id) actually changes —
  // never on every render of the same clip. The crossfade/visibility itself
  // is deferred to the readiness-driven effects below; this effect only
  // arranges the layers.
  useEffect(() => {
    const nextId = video.clip?.id ?? null;
    const currentId = current?.id ?? null;
    if (nextId === currentId) return;

    setPlaybackBlocked(false);
    setVideoError(false);
    setCurrentReady(false);

    if (reducedMotion || !current) {
      setCurrent(video.clip);
      setPrevious(null);
      return;
    }

    setPrevious(current);
    setCurrent(video.clip);
    setFadingIn(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video.clip?.id]);

  // Bounded "ready" fallback for whatever clip `current` now is — covers
  // EVERY case uniformly (the very first clip picked on mount included, not
  // just mid-session transitions): never wait on `loadeddata` forever on a
  // slow network. `onLoadedData` below usually wins this race.
  useEffect(() => {
    if (!current) return;
    const timer = window.setTimeout(() => setCurrentReady(true), READY_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [current?.id]);

  // Only once the incoming clip is actually ready (or the fallback above
  // elapsed) do we start the crossfade and schedule the outgoing frame's
  // removal — keeping the last good frame on screen until there's a real
  // frame to replace it with, instead of a blank/black gap.
  useEffect(() => {
    if (!currentReady || !previous) return;
    const raf = requestAnimationFrame(() => setFadingIn(true));
    if (fadeTimerRef.current) window.clearTimeout(fadeTimerRef.current);
    fadeTimerRef.current = window.setTimeout(() => setPrevious(null), CROSSFADE_MS);
    return () => cancelAnimationFrame(raf);
  }, [currentReady, previous]);

  useEffect(() => () => {
    if (fadeTimerRef.current) window.clearTimeout(fadeTimerRef.current);
  }, []);

  // Attempt to play the current clip whenever it (or the loop flag) changes.
  useEffect(() => {
    const el = currentVideoRef.current;
    if (!el || !current) return;
    el.loop = video.loop;
    el.currentTime = 0;
    const playPromise = el.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch((err) => {
        setPlaybackBlocked(true);
        emitTelemetry('AVATAR_AUTOPLAY_BLOCKED', { reason: err?.name ? String(err.name) : 'unknown' });
        emitTelemetry('AVATAR_FALLBACK_USED', { fallbackType: 'autoplay_blocked' });
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id, video.loop]);

  const showVideo = !mediaError && !videoError && !!current && !playbackBlocked;
  // Whether the CURRENT clip is actually allowed to be PAINTED right now.
  // When there's an outgoing `previous` frame, the existing crossfade
  // (`fadingIn`, which itself only flips once `currentReady`) already keeps
  // it invisible until ready. When there's no `previous` — the very first
  // clip ever shown, or right after one was cleared — nothing else gates
  // visibility, so `currentReady` is required directly here: otherwise an
  // unready (black) video would render in place of the neutral static
  // fallback image below.
  const videoVisible = showVideo && (!!previous || currentReady);
  const label = STATE_LABELS[video.videoState] ?? 'Ready';
  const dotColor = STATE_DOT[video.videoState] ?? 'bg-gray-400';

  return (
    <div ref={rootRef} className={`relative w-full h-full bg-gray-900 overflow-hidden ${className}`}>
      {!mediaError ? (
        <>
          {previous && !reducedMotion && (
            <video
              key={`prev-${previous.id}`}
              src={previous.src}
              muted
              playsInline
              preload={isPreloadClip(previous) ? 'auto' : 'metadata'}
              className="absolute inset-0 w-full h-full object-cover transition-opacity ease-linear"
              style={{
                transitionDuration: `${CROSSFADE_MS}ms`,
                opacity: fadingIn ? 0 : 1,
                ...framedStyle(previous),
              }}
            />
          )}

          {current && (
            <video
              key={current.id}
              ref={currentVideoRef}
              src={current.src}
              muted
              playsInline
              preload={isPreloadClip(current) ? 'auto' : 'metadata'}
              onLoadedData={() => setCurrentReady(true)}
              onTimeUpdate={(e) => {
                // QA-BL-510: never play past a clip's usable end (script57 turns white after 10 s).
                const el = e.currentTarget;
                if (current.endAt && el.currentTime >= current.endAt) {
                  if (video.loop) el.currentTime = 0;
                  else el.pause();
                }
              }}
              onError={() => {
                setVideoError(true);
                setCurrentReady(true);
                emitTelemetry('AVATAR_VIDEO_LOAD_FAILED', { clipId: current.id });
              }}
              className={`absolute inset-0 w-full h-full object-cover transition-opacity ease-linear ${
                videoVisible ? '' : 'opacity-0'
              }`}
              style={{
                transitionDuration: `${CROSSFADE_MS}ms`,
                opacity: videoVisible ? (reducedMotion || !previous ? 1 : fadingIn ? 1 : 0) : 0,
                ...framedStyle(current),
              }}
            />
          )}

          {/* Static fallback — same interviewer, neutral — shown whenever
              there's no clip (idle), playback was blocked, or the current
              clip hasn't painted a real frame yet (first clip pre-loadeddata). */}
          <img
            src={INTERVIEWER_IMAGE}
            alt="Interviewer"
            onError={() => {
              setMediaError(true);
              emitTelemetry('AVATAR_FALLBACK_USED', { fallbackType: 'media_missing' });
            }}
            className="absolute inset-0 w-full h-full object-cover object-center transition-opacity duration-300"
            style={{ opacity: videoVisible ? 0 : 1 }}
          />
        </>
      ) : (
        <div className="absolute inset-0 flex items-center justify-center text-center p-8 bg-gradient-to-b from-primary-800 to-future-bg">
          <div className="flex flex-col items-center">
            <span className="w-20 h-20 rounded-full bg-white/10 ring-1 ring-white/20 flex items-center justify-center mb-4" aria-hidden="true">
              <Mic className="w-9 h-9 text-future-cyan" />
            </span>
            <div className="text-sm text-white/80">Interviewer avatar unavailable</div>
          </div>
        </div>
      )}

      <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-3 px-4 py-3 bg-gradient-to-t from-black/60 via-black/10 to-transparent pointer-events-none">
        <span className="text-sm font-semibold text-white drop-shadow">AI Interviewer</span>
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-white bg-black/35 px-2.5 py-1 rounded-full">
          <span className={`w-1.5 h-1.5 rounded-full ${dotColor}`} />
          {label}
        </span>
      </div>
    </div>
  );
};
