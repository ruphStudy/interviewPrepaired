/**
 * QA Phase 4 (workstream A): interview-room fixtures. The session shape mirrors
 * frontend/src/__tests__/ws2/helpers.ts `session()` (copied: that module imports vitest).
 */
import type { Page } from '@playwright/test';
import { http } from '../msw';
import { API, ok, fail } from '../../../../frontend/src/test/fakeBackend';
import type { InterviewSession } from '../../../../frontend/src/api/interviewApi';

export const ROOM_ID = '665f1c2a9b1e8a0012345679';

export const session = (overrides: Partial<InterviewSession> = {}): InterviewSession => ({
  interviewId: ROOM_ID,
  status: 'in-progress',
  interviewMode: 'ai-generated',
  topic: 'Node.js',
  difficulty: 'intermediate',
  interviewLanguage: 'en-IN',
  totalQuestions: 3,
  currentQuestionIndex: 1,
  answeredQuestions: 1,
  resumable: true,
  reportAvailable: false,
  currentQuestion: {
    questionText: 'Explain the Node.js event loop and how it schedules timers, I/O callbacks and microtasks.',
    expectedPoints: ['libuv', 'phases'],
  },
  progress: { answered: 1, total: 3, percentage: 33 },
  ...overrides,
});

export const roomHandlers = (overrides: Partial<InterviewSession> = {}) => [
  http.get(`${API}/interview/:id/session`, () => ok(session(overrides))),
  http.post(`${API}/interview/:id/client-telemetry`, () => ok({ accepted: 0 })),
];

export const roomNotResumable = () => [
  http.get(`${API}/interview/:id/session`, () => ok(session({ resumable: false, currentQuestion: null }))),
  http.post(`${API}/interview/:id/client-telemetry`, () => ok({ accepted: 0 })),
];

export const roomLoadFails = () => [
  http.get(`${API}/interview/:id/session`, () => fail(404, 'Interview not found')),
  http.post(`${API}/interview/:id/client-telemetry`, () => ok({ accepted: 0 })),
];

/**
 * Headless Chromium has no usable voices, so browser TTS would only finish on the service's
 * 5-second-per-phrase fallback timer. Removing speechSynthesis makes voiceService finish each phrase
 * at once (its documented no-TTS path), and removing SpeechRecognition makes the room offer the typed
 * answer (its documented no-microphone path). Installed once per page, then the page is reloaded.
 */
export async function withoutBrowserSpeech(page: Page): Promise<void> {
  const installed = await page.evaluate(() => (window as unknown as { __qaNoSpeech?: boolean }).__qaNoSpeech === true);
  if (installed) return;
  await page.addInitScript(() => {
    (window as unknown as { __qaNoSpeech?: boolean }).__qaNoSpeech = true;
    for (const key of ['speechSynthesis', 'SpeechRecognition', 'webkitSpeechRecognition']) {
      // Own interface objects and inherited (Window.prototype) attributes alike, so `key in window` is false.
      for (let o: object | null = window; o; o = Object.getPrototypeOf(o)) {
        try {
          delete (o as Record<string, unknown>)[key];
        } catch {
          /* non-configurable: ignore */
        }
      }
    }
  });
  await page.reload();
}

/** Avatar media inside the room's video stage: the frames themselves are nondeterministic. */
// The stage container (the interviewer image's parent), not the <video> elements: framed clips are scaled inside the
// stage (QA-BL-511), so a video's bounding box extends past the stage that clips it and would mask the whole page.
export const avatarStage = (page: Page) => [page.getByRole('img', { name: 'Interviewer' }).locator('xpath=..')];

/**
 * Interview Experience 2.0 — the conversational room. The session carries conversationSettings; the interviewer
 * audio endpoint answers with real silent WAV files (headless Chromium plays PCM WAV) of a chosen length, so the
 * room's state follows real `playing`/`ended` events. Defaults keep the room listening quietly (no reminder, no
 * auto-submit) for stable screenshots; tests override what they exercise.
 */
export const conversationSettings = (overrides: Partial<NonNullable<InterviewSession['conversationSettings']>> = {}): NonNullable<InterviewSession['conversationSettings']> => ({
  mode: 'conversational',
  allowModeSwitch: true,
  allowAutoSubmit: true,
  autoListen: true,
  thinkingGraceMs: 120000,
  reminderDelaysMs: [120000],
  maxReminders: 0,
  endOfSpeechSilenceMs: 3500,
  autoSubmit: false,
  autoSubmitSilenceMs: 7000,
  minSpeechMsForAutoSubmit: 2000,
  ...overrides,
});

export const conversationalRoomHandlers = (
  settings: Partial<NonNullable<InterviewSession['conversationSettings']>> = {},
  audio: { questionMs?: number; phraseMs?: number; reminderMs?: number } = {}
) => [
  ...roomHandlers({ conversationSettings: conversationSettings(settings) }),
  http.post(`${API}/interview/:id/audio`, async ({ request }) => {
    const body = (await request.json()) as { segment?: { kind?: string; phraseId?: string } };
    const kind = body.segment?.kind === 'question' ? 'question' : 'phrase';
    const reminder = kind === 'phrase' && /^reminder_/.test(body.segment?.phraseId ?? '');
    const ms = kind === 'question' ? (audio.questionMs ?? 800) : reminder ? (audio.reminderMs ?? audio.phraseMs ?? 800) : (audio.phraseMs ?? 800);
    return ok({
      source: 'generated',
      url: `/qa-ix2-audio/${kind}.wav?ms=${ms}`,
      mimeType: 'audio/wav',
      voice: 'en-IN-Neural2-B',
      language: 'en-IN',
      durationMs: ms,
      text: kind === 'question' ? session().currentQuestion!.questionText : 'Take your time.',
    });
  }),
];

/** A silent 8 kHz mono 16-bit PCM WAV of `ms` milliseconds. */
export function silentWav(ms: number): Buffer {
  const rate = 8000;
  const samples = Math.max(1, Math.round((rate * ms) / 1000));
  const data = samples * 2;
  const b = Buffer.alloc(44 + data);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + data, 4);
  b.write('WAVE', 8);
  b.write('fmt ', 12);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(data, 40);
  return b;
}

/**
 * Browser stand-ins for the conversational room (installed once per page, then reloaded):
 *   - no speechSynthesis (no voices in headless Chromium; the server WAV is what plays);
 *   - a scripted SpeechRecognition (headless Chromium's Web Speech API needs Google's servers): window.__qaSay(text);
 *   - a microphone: getUserMedia returns a silent Web Audio stream, or rejects with NotAllowedError when denied.
 */
export async function withConversationalBrowser(page: Page, options: { microphone?: 'granted' | 'denied' } = {}): Promise<void> {
  const installed = await page.evaluate(() => (window as unknown as { __qaIx2?: boolean }).__qaIx2 === true);
  if (installed) return;
  await page.route('**/qa-ix2-audio/**', (route) => {
    const ms = Number(new URL(route.request().url()).searchParams.get('ms') ?? '800');
    return route.fulfill({ status: 200, contentType: 'audio/wav', body: silentWav(ms) });
  });
  await page.addInitScript((microphone) => {
    const w = window as unknown as Record<string, unknown>;
    w.__qaIx2 = true;
    for (let o: object | null = window; o; o = Object.getPrototypeOf(o)) {
      try {
        delete (o as Record<string, unknown>).speechSynthesis;
      } catch {
        /* non-configurable: ignore */
      }
    }
    const live: Array<{ running: boolean; onresult: ((e: unknown) => void) | null }> = [];
    w.__qaRecognitionRunning = () => live.some((r) => r.running);
    w.__qaSay = (text: string) => {
      const r = live.find((x) => x.running);
      if (!r) return false;
      r.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: text, confidence: 0.95 }], { isFinal: true })] });
      return true;
    };
    class ScriptedRecognition {
      continuous = false;
      interimResults = false;
      lang = '';
      running = false;
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      constructor() {
        live.push(this);
      }
      start() {
        this.running = true;
      }
      stop() {
        if (!this.running) return;
        this.running = false;
        setTimeout(() => this.onend?.(), 0);
      }
      abort() {
        this.stop();
      }
    }
    w.SpeechRecognition = ScriptedRecognition;
    w.webkitSpeechRecognition = ScriptedRecognition;
    const devices = navigator.mediaDevices ?? ({} as MediaDevices);
    Object.defineProperty(devices, 'getUserMedia', {
      configurable: true,
      value: async () => {
        if (microphone === 'denied') throw new DOMException('Permission denied', 'NotAllowedError');
        const ctx = new AudioContext();
        return ctx.createMediaStreamDestination().stream;
      },
    });
    if (!navigator.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: devices });
  }, options.microphone ?? 'granted');
  await page.reload();
}

export const recognitionRunning = (page: Page) => page.evaluate(() => (window as unknown as { __qaRecognitionRunning?: () => boolean }).__qaRecognitionRunning?.() === true);
export const say = (page: Page, text: string) => page.evaluate((t) => (window as unknown as { __qaSay: (x: string) => boolean }).__qaSay(t), text);

/**
 * The visual suite pins Date.now() (page.clock.setFixedTime) while timers keep running, so the conversation engine's
 * silence clock only moves when a test moves it: this steps the pinned time forward, relative to the page's current
 * time (also correct after the dark-theme reload, which keeps the clock where it was).
 */
export async function advanceClock(page: Page, ms: number): Promise<void> {
  const now = await page.evaluate(() => Date.now());
  await page.clock.setFixedTime(now + ms);
}
