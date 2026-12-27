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
export const avatarStage = (page: Page) => [page.locator('video'), page.getByRole('img', { name: 'Interviewer' })];
