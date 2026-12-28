import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { InterviewerAvatar } from '../../components/InterviewerAvatar';
import { AVATAR_VIDEO_POOLS, KNOWN_REPLACEMENTS, computeClipFraming, type AvatarClip } from '../../features/interview/avatar/avatarVideoConfig';
import type { AvatarReactionOutput } from '../../features/interview/avatar/avatarReactionManager';

const video = (videoState: AvatarReactionOutput['videoState'], clip: AvatarClip | null, loop = true): AvatarReactionOutput => ({
  videoState,
  clip,
  loop,
  isOneShot: false,
});

const label = () => (screen.getByText('AI Interviewer').nextElementSibling as HTMLElement).textContent;
const fallbackImage = () => screen.getByAltText('Interviewer') as HTMLImageElement;
const videos = (container: HTMLElement) => Array.from(container.querySelectorAll('video'));

function reducedMotion(reduce: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) => ({ matches: reduce, media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false }) as MediaQueryList
  );
}

const WELCOME = AVATAR_VIDEO_POOLS.welcome[0];
const LISTEN = AVATAR_VIDEO_POOLS.listening[0];

describe('InterviewerAvatar', () => {
  it('[TC-FE-AVTR-048] idle shows only the static interviewer image and the "Ready" label', () => {
    const { container } = render(<InterviewerAvatar video={video('idle', null, false)} />);
    expect(videos(container)).toHaveLength(0);
    expect(fallbackImage().style.opacity).toBe('1');
    expect(label()).toBe('Ready');
  });

  it('[TC-FE-AVTR-049] the state chip reads Speaking / Listening / Thinking / Completed for each video state', () => {
    const cases = [
      ['welcome', 'Speaking'],
      ['normalQuestion', 'Speaking'],
      ['probe', 'Speaking'],
      ['closing', 'Speaking'],
      ['listening', 'Listening'],
      ['waiting', 'Listening'],
      ['acknowledge', 'Listening'],
      ['nod', 'Listening'],
      ['thinking', 'Thinking'],
      ['closingNod', 'Completed'],
    ] as const;
    for (const [state, text] of cases) {
      const { unmount } = render(<InterviewerAvatar video={video(state, AVATAR_VIDEO_POOLS[state][0])} />);
      expect(label()).toBe(text);
      unmount();
    }
  });

  it('[TC-FE-AVTR-050] a clip plays muted and looped, and replaces the image only once it has loaded', () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play');
    const { container } = render(<InterviewerAvatar video={video('welcome', WELCOME)} />);
    const [el] = videos(container);
    expect(el.getAttribute('src')).toBe(WELCOME.src);
    expect(el.muted).toBe(true);
    expect(el.loop).toBe(true);
    expect(el.getAttribute('preload')).toBe('auto');
    expect(play).toHaveBeenCalled();
    expect(el.style.opacity).toBe('0');
    expect(fallbackImage().style.opacity).toBe('1');
    fireEvent.loadedData(el);
    expect(el.style.opacity).toBe('1');
    expect(fallbackImage().style.opacity).toBe('0');
  });

  it('[TC-FE-AVTR-051] if a clip never reports loaded, it is shown anyway after 1.2 s', () => {
    vi.useFakeTimers();
    const { container } = render(<InterviewerAvatar video={video('welcome', WELCOME)} />);
    expect(videos(container)[0].style.opacity).toBe('0');
    act(() => void vi.advanceTimersByTime(1200));
    expect(videos(container)[0].style.opacity).toBe('1');
  });

  it('[TC-FE-AVTR-052] a clip load error falls back to the image and reports AVATAR_VIDEO_LOAD_FAILED', () => {
    const onTelemetryEvent = vi.fn();
    const { container } = render(<InterviewerAvatar video={video('welcome', WELCOME)} onTelemetryEvent={onTelemetryEvent} />);
    fireEvent.error(videos(container)[0]);
    expect(fallbackImage().style.opacity).toBe('1');
    expect(onTelemetryEvent).toHaveBeenCalledWith('AVATAR_VIDEO_LOAD_FAILED', { clipId: WELCOME.id });
    expect(screen.queryByText('Interviewer avatar unavailable')).not.toBeInTheDocument();
  });

  it('[TC-FE-AVTR-053] blocked autoplay keeps the image and reports AVATAR_AUTOPLAY_BLOCKED plus the fallback used', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }));
    const onTelemetryEvent = vi.fn();
    const { container } = render(<InterviewerAvatar video={video('welcome', WELCOME)} onTelemetryEvent={onTelemetryEvent} />);
    await act(async () => undefined);
    fireEvent.loadedData(videos(container)[0]);
    expect(fallbackImage().style.opacity).toBe('1');
    expect(onTelemetryEvent).toHaveBeenCalledWith('AVATAR_AUTOPLAY_BLOCKED', { reason: 'NotAllowedError' });
    expect(onTelemetryEvent).toHaveBeenCalledWith('AVATAR_FALLBACK_USED', { fallbackType: 'autoplay_blocked' });
  });

  it('[TC-FE-AVTR-054] if the fallback image itself fails, a Lucide microphone placeholder replaces all media (no emoji)', () => {
    const onTelemetryEvent = vi.fn();
    const { container } = render(<InterviewerAvatar video={video('welcome', WELCOME)} onTelemetryEvent={onTelemetryEvent} />);
    fireEvent.error(fallbackImage());
    expect(screen.getByText('Interviewer avatar unavailable')).toBeInTheDocument();
    expect(videos(container)).toHaveLength(0);
    expect(container.querySelector('svg.lucide-mic')).not.toBeNull();
    expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(onTelemetryEvent).toHaveBeenCalledWith('AVATAR_FALLBACK_USED', { fallbackType: 'media_missing' });
    expect(label()).toBe('Speaking');
  });

  it('[TC-FE-AVTR-055] a throwing telemetry handler never breaks rendering', () => {
    const { container } = render(
      <InterviewerAvatar
        video={video('welcome', WELCOME)}
        onTelemetryEvent={() => {
          throw new Error('telemetry exploded');
        }}
      />
    );
    expect(() => fireEvent.error(videos(container)[0])).not.toThrow();
    expect(fallbackImage()).toBeInTheDocument();
  });

  it('[TC-FE-AVTR-056] changing clips cross-fades: the previous clip stays until the new one is ready, then is removed', () => {
    vi.useFakeTimers();
    reducedMotion(false);
    const { container, rerender } = render(<InterviewerAvatar video={video('welcome', WELCOME)} />);
    fireEvent.loadedData(videos(container)[0]);
    rerender(<InterviewerAvatar video={video('listening', LISTEN)} />);
    expect(videos(container).map((v) => v.getAttribute('src'))).toEqual([WELCOME.src, LISTEN.src]);
    fireEvent.loadedData(videos(container)[1]);
    act(() => void vi.advanceTimersByTime(300));
    expect(videos(container).map((v) => v.getAttribute('src'))).toEqual([LISTEN.src]);
    expect(label()).toBe('Listening');
  });

  it('[TC-FE-AVTR-057] with reduced motion the new clip simply replaces the old one (no cross-fade layer)', () => {
    reducedMotion(true);
    const { container, rerender } = render(<InterviewerAvatar video={video('welcome', WELCOME)} />);
    rerender(<InterviewerAvatar video={video('listening', LISTEN)} />);
    expect(videos(container).map((v) => v.getAttribute('src'))).toEqual([LISTEN.src]);
  });

  it('[TC-FE-AVTR-058] preloads the frequently used clips once while mounted and removes the hints on unmount', () => {
    const { unmount } = render(<InterviewerAvatar video={video('idle', null, false)} />);
    const hints = () => Array.from(document.head.querySelectorAll('link[rel="preload"]')).map((l) => new URL((l as HTMLLinkElement).href).pathname);
    expect(hints().sort()).toEqual(['/videos/avatar/script1.mp4', '/videos/avatar/script20.mp4', '/videos/avatar/script63.mp4', '/videos/avatar/script70.mp4', '/videos/avatar/script72.mp4', '/videos/avatar/script74.mp4']);
    unmount();
    expect(hints()).toEqual([]);
  });

  it('[TC-FE-AVTR-059] a mirrored substitute clip is flipped horizontally', () => {
    const { container } = render(<InterviewerAvatar video={video('listening', KNOWN_REPLACEMENTS.rightLook)} />);
    // QA-BL-511: the family framing scale comes first, the horizontal flip is still applied last.
    expect(videos(container)[0].style.transform).toMatch(/^scale\([\d.]+\) scaleX\(-1\)$/);
    expect(videos(container)[0].getAttribute('preload')).toBe('metadata');
  });

  it('[TC-IX2-FE-038] QA-BL-511: square clips are framed so the head is not cropped; wide clips are zoomed past the watermark; framing matches the conversational stage', () => {
    const square = AVATAR_VIDEO_POOLS.welcome[0];
    const wide = AVATAR_VIDEO_POOLS.listening[0];
    expect(square.framing).not.toBe('wide');
    expect(wide.framing).toBe('wide');
    const { container, rerender } = render(<InterviewerAvatar video={video('welcome', square)} />);
    const sq = computeClipFraming(square.framing, 9 / 16);
    expect(videos(container)[0].style.objectPosition).toBe(sq.objectPosition);
    expect(videos(container)[0].style.transform).toBe(sq.transform);
    expect(sq.objectPosition).not.toBe('50% 50%'); // the old centred crop cut off the top of the head
    rerender(<InterviewerAvatar video={video('listening', wide)} />);
    const wd = computeClipFraming('wide', 9 / 16);
    const cur = videos(container).find((v) => v.getAttribute('src') === wide.src)!;
    expect(cur.style.transform).toBe(wd.transform);
    expect(cur.style.transformOrigin).toBe(wd.transformOrigin);
    expect(Number(/scale\(([\d.]+)\)/.exec(wd.transform)![1])).toBeGreaterThan(1);
  });
});
