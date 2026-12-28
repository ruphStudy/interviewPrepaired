/**
 * Interview Experience 2.0 (X2) — the conversational interview room end to end
 * in jsdom: server audio (mocked client), one fake <audio> element, a fake
 * microphone, a fake SpeechRecognition and fake timers.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { http } from 'msw';
import { API, ok, server } from '../../test/fakeBackend';
import LocationProbe from '../../test/LocationProbe';
import InterviewScreen from '../../pages/InterviewScreen';
import {
  INTERVIEW_ID,
  answerResponse,
  captureTelemetry,
  installSpeechRecognition,
  session,
  startedInterview,
  uninstallSpeechRecognition,
  FakeRecognition,
} from '../ws2/helpers';
import { resolveInterviewAudio } from '../../services/interviewAudioClient';
import { voiceService } from '../../services/voice.service';
import { openMicStreamCount } from '../../features/interview/conversation/micSession';
import type { InterviewConversationSettings, InterviewAudioSegment } from '../../types/interviewConversation';
import { DEFAULT_INTERVIEW_CONVERSATION_SETTINGS } from '../../types/interviewConversation';
import type { SubmitAnswerRequest } from '../../api/interviewApi';

vi.mock('../../services/interviewAudioClient', () => ({
  resolveInterviewAudio: vi.fn(),
  prefetchInterviewAudio: vi.fn(),
  clearInterviewAudioCache: vi.fn(),
}));

const segName = (s: InterviewAudioSegment) => (s.kind === 'question' ? `question-${s.questionIndex}` : s.phraseId);

// ---- fake media --------------------------------------------------------------------
class FakeAudio extends EventTarget {
  static instances: FakeAudio[] = [];
  static playMode: 'ok' | 'blocked' = 'ok';
  history: string[] = [];
  private _src = '';
  get src() {
    return this._src;
  }
  set src(value: string) {
    this._src = value;
    if (value) this.history.push(value);
  }
  preload = '';
  ended = false;
  playCalls = 0;
  constructor() {
    super();
    FakeAudio.instances.push(this);
  }
  play() {
    this.playCalls += 1;
    if (FakeAudio.playMode === 'blocked') return Promise.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }));
    return Promise.resolve();
  }
  pause = vi.fn();
  load = vi.fn();
  removeAttribute(name: string) {
    if (name === 'src') this._src = '';
  }
  fire(type: string) {
    this.ended = type === 'ended';
    this.dispatchEvent(new Event(type));
  }
}
const audio = () => FakeAudio.instances[0];

let micTrack: { stop: ReturnType<typeof vi.fn> };
let getUserMedia: ReturnType<typeof vi.fn>;
function installMic(mode: 'granted' | 'denied' = 'granted') {
  micTrack = { stop: vi.fn() };
  getUserMedia = vi.fn(() =>
    mode === 'granted'
      ? Promise.resolve({ getTracks: () => [micTrack] } as unknown as MediaStream)
      : Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' }))
  );
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
}

const settings = (o: Partial<InterviewConversationSettings> = {}): InterviewConversationSettings => ({
  ...DEFAULT_INTERVIEW_CONVERSATION_SETTINGS,
  thinkingGraceMs: 3000,
  reminderDelaysMs: [5000],
  ...o,
});

function answerBackend() {
  const bodies: SubmitAnswerRequest[] = [];
  server.use(
    http.post(`${API}/interview/answer`, async ({ request }) => {
      bodies.push((await request.json()) as SubmitAnswerRequest);
      return ok(answerResponse());
    })
  );
  return bodies;
}

function renderRoom(opts: { settings?: InterviewConversationSettings | null; resume?: boolean; strict?: boolean } = {}) {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const interview = startedInterview({ totalQuestions: 2, ...(opts.settings === null ? {} : { conversationSettings: opts.settings ?? settings() }) } as never);
  const tree = (
    <MemoryRouter initialEntries={[{ pathname: `/interview/${INTERVIEW_ID}`, state: opts.resume ? undefined : { interview } }]}>
      <Routes>
        <Route path="/interview/:interviewId" element={<InterviewScreen />} />
        <Route path="*" element={<div>other page</div>} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>
  );
  const view = render(opts.strict ? <React.StrictMode>{tree}</React.StrictMode> : tree);
  return { user, ...view };
}

const stage = () => screen.getByTestId('conversational-avatar');
const advance = (ms: number) => act(async () => {
  await vi.advanceTimersByTimeAsync(ms);
});

/** Waits for the audio element to be loading `segment`, then fires the given media events. */
async function playSegment(segment: string, events: string[] = ['playing', 'ended']) {
  await waitFor(() => expect(audio()?.src).toBe(`https://audio.local/${segment}.mp3`));
  for (const e of events) await act(async () => audio().fire(e));
}

async function startToListening(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /start interview/i }));
  await playSegment('welcome_neutral_greeting');
  await playSegment('question-0');
  await waitFor(() => expect(FakeRecognition.instances.at(-1)?.started).toBe(true));
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  FakeAudio.instances = [];
  FakeAudio.playMode = 'ok';
  vi.stubGlobal('Audio', FakeAudio);
  vi.mocked(resolveInterviewAudio).mockImplementation(async (_id, segment, language, options) => ({
    source: 'cache',
    url: `https://audio.local/${segName(segment)}.mp3`,
    language,
    text: options?.fallbackText ?? '',
  }));
  installMic('granted');
  installSpeechRecognition();
  captureTelemetry();
});

afterEach(() => {
  vi.unstubAllGlobals();
  uninstallSpeechRecognition();
  delete (navigator as unknown as Record<string, unknown>).mediaDevices;
  vi.mocked(resolveInterviewAudio).mockReset();
});

describe('conversational interview room', () => {
  it('[TC-IX2-FE-024] after the question audio really ends the room listens automatically: no Start Answer click, speaking video only while audio plays', async () => {
    const { user } = renderRoom();
    await user.click(screen.getByRole('button', { name: /start interview/i }));
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(vi.mocked(resolveInterviewAudio).mock.calls.map((c) => c[1])).toContainEqual({ kind: 'phrase', phraseId: 'welcome_neutral_greeting' });
    await waitFor(() => expect(audio()?.src).toContain('welcome_neutral_greeting'));
    expect(stage().dataset.videoState).toBe('waiting'); // loading: not speaking yet
    await act(async () => audio().fire('playing'));
    expect(stage().dataset.videoState).toBe('welcome');
    await act(async () => audio().fire('ended'));
    await waitFor(() => expect(audio().src).toContain('question-0'));
    expect(stage().dataset.videoState).toBe('waiting');
    await act(async () => audio().fire('playing'));
    expect(stage().dataset.videoState).toBe('normalQuestion');
    // The interviewer's question is never transcribed: recognition is not running while it plays.
    expect(FakeRecognition.instances.some((r) => r.started)).toBe(false);
    expect(screen.getByText('Interviewer is speaking')).toBeInTheDocument();
    await act(async () => audio().fire('ended'));
    await waitFor(() => expect(FakeRecognition.instances.at(-1)?.started).toBe(true));
    expect(stage().dataset.videoState).toBe('listening');
    expect(screen.queryByRole('button', { name: /start answer/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /stop answer/i })).toBeInTheDocument();
    expect(FakeAudio.instances).toHaveLength(1); // one playback element for every interviewer line
  });

  it('[TC-IX2-FE-025] candidate silence: a gentle reminder after the grace period (recognition paused meanwhile), then silence again; nothing is submitted', async () => {
    const bodies = answerBackend();
    const { user } = renderRoom();
    await startToListening(user);
    const rec = FakeRecognition.instances.at(-1)!;
    await advance(3300);
    await waitFor(() => expect(audio().src).toContain('reminder_take_your_time'));
    expect(rec.started).toBe(false); // suspended while the interviewer speaks
    await act(async () => audio().fire('playing'));
    expect(stage().dataset.videoState).toBe('reminder');
    expect(screen.getAllByText(/Take your time\. Whenever you're ready, go ahead with your answer\./).length).toBeGreaterThan(0);
    await act(async () => {
      audio().fire('ended');
      rec.onend?.();
    });
    await waitFor(() => expect(rec.started).toBe(true)); // resumed after the reminder
    await advance(5300);
    await waitFor(() => expect(audio().src).toContain('reminder_im_listening'));
    await act(async () => {
      audio().fire('playing');
      audio().fire('ended');
      rec.onend?.();
    });
    await advance(120000);
    expect(audio().history.filter((src) => src.includes('reminder_'))).toHaveLength(2); // maxReminders
    expect(bodies).toHaveLength(0);
  });

  it('[TC-IX2-FE-026] a thinking pause never submits when auto-complete is off; Stop Answer submits the spoken transcript once', async () => {
    const bodies = answerBackend();
    const { user } = renderRoom();
    await startToListening(user);
    const rec = FakeRecognition.instances.at(-1)!;
    await act(async () => rec.say('Hooks let function components use state'));
    await advance(60000);
    expect(bodies).toHaveLength(0);
    expect(screen.getByText('Finished? Select Stop Answer, or keep talking.')).toBeInTheDocument();
    const stop = screen.getByRole('button', { name: /stop answer/i });
    await user.click(stop);
    await user.click(stop).catch(() => undefined);
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ answer: 'Hooks let function components use state', questionNumber: 1 });
    await advance(3000);
    expect(bodies).toHaveLength(1);
  });

  it('[TC-IX2-FE-027] auto-complete (policy allows, candidate opted in): visible countdown, "I\'m not finished" cancels, a later silence submits once', async () => {
    const bodies = answerBackend();
    const { user } = renderRoom({ settings: settings({ autoSubmit: true, allowAutoSubmit: true, autoSubmitSilenceMs: 7000, minSpeechMsForAutoSubmit: 0 }) });
    await startToListening(user);
    const rec = FakeRecognition.instances.at(-1)!;
    await act(async () => rec.say('A hook is a function that taps into React state'));
    await advance(5000);
    expect(screen.getByText(/^Submitting your answer in \d s$/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: "I'm not finished" }));
    expect(screen.queryByText(/Submitting your answer in/)).not.toBeInTheDocument();
    await advance(20000);
    expect(bodies).toHaveLength(0);
    await act(async () => rec.say('A hook is a function that taps into React state', 'and lifecycle'));
    await advance(8000);
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].answer).toBe('A hook is a function that taps into React state and lifecycle');
  });

  it('[TC-IX2-FE-028] microphone permission denied: a clear message and the manual / typed answer, never a dead end', async () => {
    installMic('denied');
    const bodies = answerBackend();
    const { user } = renderRoom();
    await user.click(screen.getByRole('button', { name: /start interview/i }));
    await playSegment('welcome_neutral_greeting');
    await playSegment('question-0');
    expect(await screen.findByText(/Microphone access is blocked/)).toBeInTheDocument();
    expect(FakeRecognition.instances.some((r) => r.started)).toBe(false);
    await user.click(screen.getByRole('button', { name: /type answer/i }));
    await user.type(screen.getByRole('textbox', { name: 'Your answer' }), 'Typed answer about hooks');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ answer: 'Typed answer about hooks', duration: 0 });
  });

  it('[TC-IX2-FE-029] audio failure falls back to the browser voice, and if that fails too the interview continues with text', async () => {
    const speakWithEvents = vi.spyOn(voiceService, 'speakWithEvents').mockImplementation((_t, _l, h) => {
      h?.onError?.('synthesis-failed');
      return () => undefined;
    });
    vi.spyOn(voiceService, 'isSynthesisAvailable').mockReturnValue(true);
    const { user } = renderRoom();
    await user.click(screen.getByRole('button', { name: /start interview/i }));
    await playSegment('welcome_neutral_greeting');
    await waitFor(() => expect(audio().src).toContain('question-0'));
    await act(async () => audio().fire('error'));
    expect(speakWithEvents).toHaveBeenCalledWith('What is a React hook?', 'en-IN', expect.any(Object));
    await waitFor(() => expect(FakeRecognition.instances.at(-1)?.started).toBe(true)); // still reaches listening
  });

  it('[TC-IX2-FE-030] autoplay blocked: "Tap to hear the interviewer" plays it; the avatar never shows speaking while blocked', async () => {
    const { user } = renderRoom();
    FakeAudio.playMode = 'blocked';
    await user.click(screen.getByRole('button', { name: /start interview/i }));
    const tap = await screen.findByRole('button', { name: /tap to hear the interviewer/i });
    expect(stage().dataset.videoState).toBe('waiting');
    FakeAudio.playMode = 'ok';
    await user.click(tap);
    await act(async () => audio().fire('playing'));
    expect(stage().dataset.videoState).toBe('welcome');
    await act(async () => audio().fire('ended'));
    await playSegment('question-0');
    await waitFor(() => expect(FakeRecognition.instances.at(-1)?.started).toBe(true));
  });

  it('[TC-IX2-FE-031] exit stops the interviewer, closes the answer without submitting and releases the microphone; resume asks the current question', async () => {
    const bodies = answerBackend();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { user, unmount } = renderRoom();
    await startToListening(user);
    expect(openMicStreamCount()).toBe(1);
    await act(async () => FakeRecognition.instances.at(-1)!.say('half an answer'));
    await user.click(screen.getByRole('button', { name: /exit interview/i }));
    expect(screen.getByText('other page')).toBeInTheDocument();
    expect(micTrack.stop).toHaveBeenCalled();
    expect(openMicStreamCount()).toBe(0);
    expect(bodies).toHaveLength(0);
    unmount();

    // Resume from the server session (reload / Interview History).
    FakeAudio.instances = [];
    server.use(http.get(`${API}/interview/:id/session`, () => ok(session({ currentQuestionIndex: 1, conversationSettings: settings() } as never))));
    const again = renderRoom({ resume: true });
    await again.user.click(await screen.findByRole('button', { name: /start interview/i }));
    await playSegment('welcome_neutral_greeting');
    await playSegment('question-1');
    await waitFor(() => expect(FakeRecognition.instances.at(-1)?.started).toBe(true));
  });

  it('[TC-IX2-FE-032] StrictMode double mount opens a single microphone session and unmount releases it', async () => {
    const { user, unmount } = renderRoom({ strict: true });
    await startToListening(user);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(openMicStreamCount()).toBe(1);
    unmount();
    expect(micTrack.stop).toHaveBeenCalled();
    expect(openMicStreamCount()).toBe(0);
  });

  it('[TC-IX2-FE-033] manual mode keeps the classic flow: Start Answer after the question, no reminders, no automatic listening', async () => {
    const bodies = answerBackend();
    const { user } = renderRoom({ settings: settings({ mode: 'manual' }) });
    await user.click(screen.getByRole('button', { name: /start interview/i }));
    expect(getUserMedia).not.toHaveBeenCalled();
    await playSegment('welcome_neutral_greeting');
    await playSegment('question-0');
    const start = await screen.findByRole('button', { name: /start answer/i });
    await advance(60000);
    expect(vi.mocked(resolveInterviewAudio).mock.calls.some((c) => segName(c[1]).startsWith('reminder'))).toBe(false);
    expect(FakeRecognition.instances.some((r) => r.started)).toBe(false);
    await user.click(start);
    const rec = FakeRecognition.instances.at(-1)!;
    expect(rec.started).toBe(true);
    await act(async () => rec.say('manual mode answer'));
    await user.click(screen.getByRole('button', { name: /stop answer/i }));
    await waitFor(() => expect(bodies).toHaveLength(1));
  });

  it('[TC-IX2-FE-034] the mode switch is a keyboard-operable switch persisted per user; typing instead keeps the typed flow unchanged', async () => {
    const bodies = answerBackend();
    const { user } = renderRoom();
    const toggle = screen.getByRole('switch', { name: 'Hands-free conversation' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    toggle.focus();
    await user.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(JSON.parse(localStorage.getItem('enterskill.interviewConversationPrefs.anonymous') ?? '{}')).toEqual({ mode: 'manual' });
    await user.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await startToListening(user);
    await user.click(screen.getByRole('button', { name: /type instead/i }));
    expect(FakeRecognition.instances.at(-1)!.started).toBe(false);
    await user.type(screen.getByRole('textbox', { name: 'Your answer' }), 'typed in conversational mode');
    await user.click(screen.getByRole('button', { name: 'Submit Answer' }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ answer: 'typed in conversational mode', duration: 0 });
  });

  it('[TC-IX2-FE-035] without conversation settings (older backend) the room keeps the legacy browser-voice flow and never calls the audio endpoint', async () => {
    const speak = vi.spyOn(voiceService, 'speak').mockImplementation((_t, onEnd) => onEnd?.());
    const { user } = renderRoom({ settings: null });
    await user.click(screen.getByRole('button', { name: /start interview/i }));
    expect(await screen.findByRole('button', { name: /start answer/i })).toBeInTheDocument();
    expect(speak).toHaveBeenCalled();
    expect(resolveInterviewAudio).not.toHaveBeenCalled();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(screen.queryByTestId('conversational-avatar')).not.toBeInTheDocument();
  });
});
