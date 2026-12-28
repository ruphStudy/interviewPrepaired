/**
 * Interview Experience 2.0 (X2) — conversational avatar: video follows real
 * playback events, optional talking clips fall back silently, framing and
 * posters never leave a blank frame, and QA-BL-510 (script57 white tail).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import {
  ConversationalAvatarStage,
  deriveConversationalVideoState,
  resetFailedAvatarClips,
  resetFailedAvatarPosters,
  selectConversationalClip,
} from '../../features/interview/avatar/ConversationalAvatarStage';
import {
  AVATAR_VIDEO_POOLS,
  CONVERSATIONAL_VIDEO_POOLS,
  OPTIONAL_LISTENING_CLIP,
  OPTIONAL_TALKING_CLIPS,
  getAllConversationalClips,
} from '../../features/interview/avatar/avatarVideoConfig';
import { InterviewerAvatar } from '../../components/InterviewerAvatar';
import { PresentationState as P } from '../../hooks/useInterviewPresentationState';
import { createInitialConversationState, type ConversationState } from '../../features/interview/conversation/conversationMachine';

afterEach(() => {
  resetFailedAvatarClips();
  resetFailedAvatarPosters();
});

const conv = (o: Partial<ConversationState>): ConversationState => ({ ...createInitialConversationState(), ...o });
const layers = (c: HTMLElement) => Array.from(c.querySelectorAll('[data-layer]')) as HTMLElement[];
const visibleLayer = (c: HTMLElement) => layers(c).find((l) => l.style.opacity === '1');

describe('conversational avatar state follows real playback events', () => {
  it('[TC-IX2-FE-019] speaking video only between audio:playing and its end; attentive while loading/buffering/blocked; listening after', () => {
    const asking = (status: 'loading' | 'playing' | 'buffering' | 'paused' | 'blocked' | null) =>
      deriveConversationalVideoState(conv({ phase: 'asking', playback: status ? { id: 'pb-1', kind: 'question', status } : null }), P.ASKING_QUESTION, 'normal');
    expect(asking('loading')).toBe('waiting');
    expect(asking('playing')).toBe('normalQuestion');
    expect(asking('buffering')).toBe('waiting');
    expect(asking('paused')).toBe('waiting');
    expect(asking('blocked')).toBe('waiting');
    expect(deriveConversationalVideoState(conv({ phase: 'listening' }), P.LISTENING, 'normal')).toBe('listening');
    expect(deriveConversationalVideoState(conv({ phase: 'greeting', playback: { id: 'g', kind: 'greeting', status: 'playing' } }), P.WELCOME, 'normal')).toBe('welcome');
    expect(deriveConversationalVideoState(conv({ phase: 'prompting', playback: { id: 'r', kind: 'reminder', status: 'playing' } }), P.LISTENING, 'normal')).toBe('reminder');
    expect(deriveConversationalVideoState(conv({ phase: 'submitting' }), P.ACKNOWLEDGING, 'normal')).toBe('acknowledge');
    expect(deriveConversationalVideoState(conv({ phase: 'submitting' }), P.THINKING_SHORT, 'normal')).toBe('thinking');
    expect(deriveConversationalVideoState(conv({ phase: 'closing', playback: { id: 'c', kind: 'closing', status: 'playing' } }), P.CLOSING, 'normal')).toBe('closing');
    expect(deriveConversationalVideoState(conv({ phase: 'completed' }), P.COMPLETED, 'normal')).toBe('closingNod');
    expect(deriveConversationalVideoState(conv({ phase: 'asking', playback: { id: 'q', kind: 'question', status: 'playing' } }), P.ASKING_QUESTION, 'challenge')).toBe('challenge');
  });

  it('[TC-IX2-FE-020] the incoming clip becomes visible only on its own playing event; the poster frame is always underneath; video is muted', () => {
    const { container, rerender } = render(<ConversationalAvatarStage videoState="listening" label="Listening" dotClass="bg-green-400" />);
    const img = container.querySelector('img') as HTMLImageElement;
    expect(img.getAttribute('src')).toMatch(/\/videos\/avatar\/posters\/script7[18]\.jpg$/);
    expect(visibleLayer(container)).toBeUndefined(); // nothing painted until a real frame plays
    const v0 = container.querySelector('video') as HTMLVideoElement;
    expect(v0.muted).toBe(true);
    fireEvent.playing(v0);
    expect(visibleLayer(container)?.dataset.clipId).toMatch(/^(interviewer_listening_01|script7[18])$/); // optional loop preferred
    rerender(<ConversationalAvatarStage videoState="thinking" label="Thinking" dotClass="bg-yellow-400" />);
    const incoming = layers(container).find((l) => l.style.opacity === '0')!;
    expect(incoming.dataset.clipId).toMatch(/script7[23]/);
    expect(visibleLayer(container)?.dataset.clipId).toMatch(/^(interviewer_listening_01|script7[18])$/); // old frame held until the new one plays
    fireEvent.playing(incoming.querySelector('video')!);
    expect(visibleLayer(container)?.dataset.clipId).toMatch(/script7[23]/);
  });
});

describe('blocked video CDN: nothing broken is ever painted', () => {
  it('[TC-IX2-FE-036] a video that never played is transparent itself (not only its layer); one that played stays opaque while it fades out', () => {
    const { container, rerender } = render(<ConversationalAvatarStage videoState="listening" label="Listening" dotClass="bg-green-400" />);
    const first = container.querySelector('video') as HTMLVideoElement;
    expect(first.style.opacity).toBe('0');
    fireEvent.error(first);
    for (const v of Array.from(container.querySelectorAll('video'))) expect((v as HTMLVideoElement).style.opacity).toBe('0');
    const pending = container.querySelector('video') as HTMLVideoElement;
    fireEvent.playing(pending);
    expect(pending.style.opacity).toBe('1');
    rerender(<ConversationalAvatarStage videoState="thinking" label="Thinking" dotClass="bg-yellow-400" />);
    const incoming = layers(container).find((l) => l.style.opacity === '0')!.querySelector('video')!;
    expect(incoming.style.opacity).toBe('0');
    expect(pending.style.opacity).toBe('1'); // the outgoing clip is not cut to the poster mid-crossfade
  });

  it('[TC-IX2-FE-037] when the poster frames fail too, the static interviewer image stands in (never a broken image)', () => {
    const { container } = render(<ConversationalAvatarStage videoState="listening" label="Listening" dotClass="bg-green-400" />);
    const img = container.querySelector('img') as HTMLImageElement;
    const poster = img.getAttribute('src')!;
    expect(poster).toMatch(/\/videos\/avatar\/posters\//);
    fireEvent.error(img);
    const after = container.querySelector('img') as HTMLImageElement;
    expect(after.getAttribute('src')).not.toMatch(/\/videos\/avatar\//);
    expect(after.getAttribute('alt')).toBe('Interviewer');
    expect((container.querySelector('video') as HTMLVideoElement).getAttribute('poster')).not.toBe(poster);
  });
});

describe('speaking pool: optional talking clips with silent fallback', () => {
  it('[TC-IX2-FE-021] optional interviewer_talking_01..03 are tried first; a missing file falls back silently to questionspeaking, then to the existing clips', () => {
    expect(CONVERSATIONAL_VIDEO_POOLS.normalQuestion.map((c) => c.id)).toEqual([
      'interviewer_talking_01',
      'interviewer_talking_02',
      'interviewer_talking_03',
      'questionspeaking',
      ...AVATAR_VIDEO_POOLS.normalQuestion.map((c) => c.id),
    ]);
    const telemetry = vi.fn();
    const { container } = render(<ConversationalAvatarStage videoState="normalQuestion" label="Speaking" dotClass="bg-future-violet" onTelemetryEvent={telemetry} />);
    const currentClip = () => layers(container).at(-1)?.dataset.clipId ?? layers(container)[0]?.dataset.clipId;
    const pendingVideo = () => (layers(container).find((l) => l.style.opacity === '0') ?? layers(container)[0]).querySelector('video')!;
    expect(currentClip()).toBe('interviewer_talking_01');
    for (const missing of ['interviewer_talking_01', 'interviewer_talking_02', 'interviewer_talking_03']) {
      const v = pendingVideo();
      expect(v.closest('[data-layer]')?.getAttribute('data-clip-id')).toBe(missing);
      fireEvent.error(v);
    }
    const qs = pendingVideo();
    expect(qs.closest('[data-layer]')?.getAttribute('data-clip-id')).toBe('questionspeaking');
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/videos/avatar/posters/questionspeaking.jpg');
    expect(telemetry).not.toHaveBeenCalledWith('AVATAR_VIDEO_LOAD_FAILED', expect.anything()); // optional assets fail silently
    fireEvent.error(qs);
    expect(telemetry).toHaveBeenCalledWith('AVATAR_VIDEO_LOAD_FAILED', { clipId: 'questionspeaking' });
    expect(AVATAR_VIDEO_POOLS.normalQuestion.map((c) => c.id)).toContain(pendingVideo().closest('[data-layer]')?.getAttribute('data-clip-id'));
    // Remembered for the session: the chain never retries a failed optional asset.
    expect(selectConversationalClip('probe', undefined)?.id).not.toMatch(/interviewer_talking/);
    expect(OPTIONAL_TALKING_CLIPS.every((c) => c.optional)).toBe(true);
  });

  it('[TC-IX2-FE-022] every non-optional conversational clip and poster exists locally; the listening loop excludes script70 (lip movement)', () => {
    const publicDir = path.resolve(process.cwd(), 'public');
    for (const c of getAllConversationalClips()) {
      if (c.optional) continue;
      expect(fs.existsSync(path.join(publicDir, c.src))).toBe(true);
      if (c.poster) expect(fs.existsSync(path.join(publicDir, c.poster))).toBe(true);
    }
    expect(CONVERSATIONAL_VIDEO_POOLS.listening.map((c) => c.id)).toEqual(['interviewer_listening_01', 'script71', 'script78']);
    expect(CONVERSATIONAL_VIDEO_POOLS.welcome).toEqual(AVATAR_VIDEO_POOLS.welcome); // reused pools
    expect(CONVERSATIONAL_VIDEO_POOLS.thinking).toEqual(AVATAR_VIDEO_POOLS.thinking);
    expect(CONVERSATIONAL_VIDEO_POOLS.closing).toEqual(AVATAR_VIDEO_POOLS.closing);
  });
});

describe('optional seamless listening loop', () => {
  it('[TC-IX2-FE-039] interviewer_listening_01 is preferred and loops into itself; when missing it falls back silently to script71/script78 for the session', () => {
    expect(OPTIONAL_LISTENING_CLIP).toMatchObject({ id: 'interviewer_listening_01', optional: true, framing: 'squareClose', src: '/videos/avatar/interviewer_listening_01.mp4' });
    expect(selectConversationalClip('listening', undefined)?.id).toBe('interviewer_listening_01');
    expect(selectConversationalClip('listening', 'interviewer_listening_01')?.id).toBe('interviewer_listening_01');
    const telemetry = vi.fn();
    const { container } = render(<ConversationalAvatarStage videoState="listening" label="Listening" dotClass="bg-green-400" onTelemetryEvent={telemetry} />);
    const v = container.querySelector('video') as HTMLVideoElement;
    expect(v.closest('[data-layer]')?.getAttribute('data-clip-id')).toBe('interviewer_listening_01');
    fireEvent.error(v);
    const next = (layers(container).find((l) => l.style.opacity === '0') ?? layers(container)[0]).dataset.clipId;
    expect(['script71', 'script78']).toContain(next);
    expect(telemetry).not.toHaveBeenCalledWith('AVATAR_VIDEO_LOAD_FAILED', expect.anything());
    for (let i = 0; i < 6; i += 1) expect(['script71', 'script78']).toContain(selectConversationalClip('listening', undefined)?.id);
  });
});

describe('QA-BL-510 script57 white tail', () => {
  it('[TC-IX2-FE-023] the waiting clip loops before its white tail (10 s onward) in the legacy avatar', () => {
    const waiting = AVATAR_VIDEO_POOLS.waiting[0];
    expect(waiting).toMatchObject({ id: 'script57', endAt: 9.9 });
    const { container } = render(<InterviewerAvatar video={{ videoState: 'waiting', clip: waiting, loop: true, isOneShot: false }} />);
    const v = container.querySelector('video') as HTMLVideoElement;
    v.currentTime = 9.95;
    fireEvent.timeUpdate(v);
    expect(v.currentTime).toBe(0);
  });
});
