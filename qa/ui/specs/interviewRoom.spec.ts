/**
 * QA Phase 4 (workstream A): the interview room (M02) as INDIVIDUAL_USER — the always-dark "Night Room"
 * at every width: ready to begin, a question shown with the typed-answer panel, answer processing, a
 * submission error, loading, a session that cannot be resumed and a session that fails to load.
 *
 * Avatar frames (video / image) are masked in screenshots; separate tests prove the interviewer avatar
 * really renders (visible, non-zero size, an image that decoded or a video with a source).
 */
import type { Page } from '@playwright/test';
import { http, delay } from '../support/msw';
import { test, expect, API, ok, fail } from '../support/test';
import { screenSuite } from '../support/screens';
import { use } from '../support/fixtures/individual';
import {
  ROOM_ID,
  roomHandlers,
  roomNotResumable,
  roomLoadFails,
  withoutBrowserSpeech,
  avatarStage,
  conversationalRoomHandlers,
  withConversationalBrowser,
  recognitionRunning,
  say,
  advanceClock,
} from '../support/fixtures/interview';

const PATH = `/interview/${ROOM_ID}`;
const QUESTION = /Explain the Node\.js event loop/;

const roomReady = async (page: Page) => {
  await expect(page.getByRole('heading', { name: 'Node.js Interview', level: 1 })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Interviewer' })).toBeVisible();
};

/** Start the interview with browser speech unavailable, so the question and typed answer appear at once. */
const questionShown = async (page: Page) => {
  await withoutBrowserSpeech(page);
  await roomReady(page);
  await page.getByRole('button', { name: 'Start Interview' }).click();
  await expect(page.getByText(QUESTION)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Your answer' })).toBeVisible();
};

const typeAnswer = async (page: Page) => {
  await questionShown(page);
  await page.getByRole('textbox', { name: 'Your answer' }).fill('The event loop runs timers, pending callbacks, poll, check and close phases; microtasks drain between them.');
  await expect(page.getByRole('button', { name: 'Submit Answer' })).toBeEnabled();
};

screenSuite('Interview room', [
  {
    id: 'TC-UI-ROOM-001',
    title: 'Interview room ready to begin',
    path: PATH,
    role: 'INDIVIDUAL_USER',
    visual: true,
    mask: avatarStage,
    setup: use(...roomHandlers()),
    ready: async (page) => {
      await roomReady(page);
      await expect(page.getByRole('button', { name: 'Start Interview' })).toBeVisible();
    },
  },
  {
    id: 'TC-UI-ROOM-002',
    title: 'Interview room question with typed answer',
    path: PATH,
    role: 'INDIVIDUAL_USER',
    visual: true,
    mask: avatarStage,
    setup: use(...roomHandlers()),
    ready: async (page) => {
      await questionShown(page);
      // Disabled state: nothing typed yet.
      await expect(page.getByRole('button', { name: 'Submit Answer' })).toBeDisabled();
    },
  },
  {
    id: 'TC-UI-ROOM-003',
    title: 'Interview room reviewing an answer',
    path: PATH,
    role: 'INDIVIDUAL_USER',
    settle: false,
    setup: use(
      ...roomHandlers(),
      http.post(`${API}/interview/answer`, async () => {
        await delay('infinite');
        return ok({});
      })
    ),
    ready: async (page) => {
      await typeAnswer(page);
      await page.getByRole('button', { name: 'Submit Answer' }).click();
      await expect(page.getByText('Reviewing your answer...')).toBeVisible();
    },
  },
  {
    id: 'TC-UI-ROOM-004',
    title: 'Interview room answer submission error',
    path: PATH,
    role: 'INDIVIDUAL_USER',
    setup: use(...roomHandlers(), http.post(`${API}/interview/answer`, () => fail(500, 'We could not process your answer. Please try again.'))),
    ready: async (page) => {
      await typeAnswer(page);
      await page.getByRole('button', { name: 'Submit Answer' }).click();
      await expect(page.getByRole('alert')).toContainText('We could not process your answer');
    },
  },
  {
    id: 'TC-UI-ROOM-005',
    title: 'Interview room loading',
    path: PATH,
    role: 'INDIVIDUAL_USER',
    settle: false,
    setup: use(
      ...roomHandlers(),
      http.get(`${API}/interview/:id/session`, async () => {
        await delay('infinite');
        return ok({});
      })
    ),
    ready: (page) => expect(page.getByText('Loading interview...')).toBeVisible(),
  },
  {
    id: 'TC-UI-ROOM-006',
    title: 'Interview room session cannot be resumed',
    path: PATH,
    role: 'INDIVIDUAL_USER',
    setup: use(...roomNotResumable()),
    ready: (page) => expect(page.getByText('This interview session cannot be resumed. Please start a new interview.')).toBeVisible(),
  },
  {
    id: 'TC-UI-ROOM-007',
    title: 'Interview room session not found',
    path: '/interview/000000000000000000000000',
    role: 'INDIVIDUAL_USER',
    setup: use(...roomLoadFails()),
    ready: async (page) => {
      await expect(page.getByText('Unable to load interview')).toBeVisible();
      await expect(page.getByText('Interview not found')).toBeVisible();
    },
  },
]);

/**
 * Interview Experience 2.0 — the conversational (hands-free) room. The interviewer's question is a real (silent) WAV
 * from the mocked audio endpoint, so the room starts listening on the audio's own `ended` event; speech recognition
 * and the microphone are browser stand-ins (fixtures/interview.ts). The avatar is masked as in the screens above.
 */
const SPOKEN = 'The event loop runs timers first, then pending callbacks, then the poll phase for I/O.';

const conversationalReady = async (page: Page, microphone: 'granted' | 'denied' = 'granted') => {
  await withConversationalBrowser(page, { microphone });
  await roomReady(page);
  await expect(page.getByRole('switch', { name: 'Hands-free conversation' })).toHaveAttribute('aria-checked', 'true');
};

const conversationalListening = async (page: Page) => {
  await conversationalReady(page);
  await page.getByRole('button', { name: 'Start Interview' }).click();
  await expect(page.getByText(QUESTION)).toBeVisible();
  await expect.poll(() => recognitionRunning(page), { message: 'the room listens after the question audio ends', timeout: 15_000 }).toBe(true);
  await expect(page.getByText('Listening... start speaking and your words will appear here.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start Answer' })).toHaveCount(0);
  await expect(page.getByTestId('conversational-avatar')).toHaveAttribute('data-video-state', 'listening');
};

screenSuite('Interview room conversational (IX2)', [
  {
    id: 'TC-UI-ROOM-010',
    title: 'Conversational interview room ready to begin',
    path: PATH,
    role: 'INDIVIDUAL_USER',
    visual: true,
    mask: avatarStage,
    setup: use(...conversationalRoomHandlers()),
    ready: async (page) => {
      await conversationalReady(page);
      await expect(page.getByRole('switch', { name: 'Submit automatically when I stop talking' })).toHaveAttribute('aria-checked', 'false');
      await expect(page.getByRole('button', { name: 'Start Interview' })).toBeVisible();
    },
  },
  {
    id: 'TC-UI-ROOM-011',
    title: 'Conversational interview room listening hands-free',
    path: PATH,
    role: 'INDIVIDUAL_USER',
    visual: true,
    mask: avatarStage,
    setup: use(...conversationalRoomHandlers()),
    ready: conversationalListening,
  },
  {
    id: 'TC-UI-ROOM-012',
    title: 'Conversational interview room live transcript',
    path: PATH,
    role: 'INDIVIDUAL_USER',
    visual: true,
    mask: avatarStage,
    setup: use(...conversationalRoomHandlers()),
    ready: async (page) => {
      await conversationalListening(page);
      expect(await say(page, SPOKEN)).toBe(true);
      await expect(page.getByText(SPOKEN)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Stop Answer' })).toBeVisible();
    },
  },
  {
    id: 'TC-UI-ROOM-013',
    title: 'Conversational interview room gentle reminder',
    path: PATH,
    role: 'INDIVIDUAL_USER',
    visual: true,
    mask: avatarStage,
    // Shortest allowed timings (3 s grace); the reminder audio is long so the reminder stays on screen.
    setup: use(...conversationalRoomHandlers({ thinkingGraceMs: 3000, reminderDelaysMs: [120000], maxReminders: 1 }, { reminderMs: 120000 })),
    ready: async (page) => {
      await conversationalListening(page);
      await advanceClock(page, 3500); // past the 3 s thinking grace
      await expect(page.getByText(/^“.+”$/)).toBeVisible();
      await expect(page.locator('[data-conversation-phase]')).toHaveAttribute('data-conversation-phase', 'prompting');
      expect(await recognitionRunning(page), 'recognition is suspended while the reminder plays').toBe(false);
    },
  },
  {
    id: 'TC-UI-ROOM-014',
    title: 'Conversational interview room automatic submission countdown',
    path: PATH,
    role: 'INDIVIDUAL_USER',
    // The pinned clock (advanceClock) holds the countdown at a fixed number, so it can be screenshotted.
    visual: true,
    mask: avatarStage,
    setup: use(
      ...conversationalRoomHandlers({ autoSubmit: true, autoSubmitSilenceMs: 4000, minSpeechMsForAutoSubmit: 0, endOfSpeechSilenceMs: 1000 }),
      http.post(`${API}/interview/answer`, async () => {
        await delay('infinite');
        return ok({});
      })
    ),
    ready: async (page) => {
      await conversationalListening(page);
      await expect(page.getByRole('switch', { name: 'Submit automatically when I stop talking' })).toHaveAttribute('aria-checked', 'true');
      expect(await say(page, SPOKEN)).toBe(true);
      await expect(page.getByText(SPOKEN)).toBeVisible();
      await advanceClock(page, 1000); // the speech segment closes (hangover), then 1 s of silence starts the countdown
      await expect(page.locator('[data-conversation-phase]')).toHaveAttribute('data-conversation-phase', 'autoSubmitCountdown');
      await expect(page.getByRole('button', { name: "I'm not finished" })).toBeVisible();
    },
  },
  {
    id: 'TC-UI-ROOM-015',
    title: 'Conversational interview room microphone blocked',
    path: PATH,
    role: 'INDIVIDUAL_USER',
    visual: true,
    mask: avatarStage,
    setup: use(...conversationalRoomHandlers()),
    ready: async (page) => {
      await conversationalReady(page, 'denied');
      await page.getByRole('button', { name: 'Start Interview' }).click();
      await expect(page.getByText(QUESTION)).toBeVisible();
      await expect(page.getByText(/Microphone access is blocked, so your interviewer cannot listen automatically/)).toBeVisible({ timeout: 15_000 });
      expect(await recognitionRunning(page)).toBe(false);
    },
  },
]);

/**
 * Avatar rendering (TC-UI-ROOM-008): runs at every width (@layout projects). The screenshots mask the
 * avatar, so this is what proves it is really drawn: the stage is visible with a non-zero size, and the
 * interviewer is either a decoded image (naturalWidth > 0) or a visible video with a source.
 */
async function expectAvatarRendered(page: Page) {
  const stage = page.getByRole('img', { name: 'Interviewer' }).locator('xpath=..');
  await expect(stage).toBeVisible();
  const box = await stage.boundingBox();
  expect(box && box.width > 100 && box.height > 100, `avatar stage is drawn with a real size (got ${JSON.stringify(box)})`).toBe(true);
  // The stage must sit inside the viewport horizontally (no clipping at narrow widths).
  const vw = page.viewportSize()!.width;
  expect(box!.x >= 0 && box!.x + box!.width <= vw + 1, 'avatar stage fits the viewport width').toBe(true);
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const img = [...document.images].find((i) => i.alt === 'Interviewer');
          const opacity = (el: Element) => Number(getComputedStyle(el).opacity);
          const imgOk = !!img && img.complete && img.naturalWidth > 0 && img.getBoundingClientRect().width > 0 && opacity(img) > 0.5;
          const video = [...document.querySelectorAll('video')].find((v) => opacity(v) > 0.5 && v.getBoundingClientRect().width > 0);
          const videoOk = !!video && !!(video.currentSrc || video.src) && video.readyState >= 2;
          return imgOk ? 'image' : videoOk ? 'video' : 'none';
        }),
      { message: 'the interviewer avatar shows a decoded image or a playing video', timeout: 10_000 }
    )
    .not.toBe('none');
  // The phase label sits on the stage and stays readable.
  await expect(page.getByRole('status').first()).toBeVisible();
}

test.describe('Interview room avatar', () => {
  test('[TC-UI-ROOM-008] interviewer avatar renders before the interview starts @layout', async ({ app, page }) => {
    app.api.use(...[...roomHandlers()].reverse());
    await app.open(PATH, { role: 'INDIVIDUAL_USER' });
    await roomReady(page);
    await expectAvatarRendered(page);
    expect(app.api.unhandled).toEqual([]);
  });

  test('[TC-UI-ROOM-009] interviewer avatar renders while a question is shown @layout', async ({ app, page }) => {
    app.api.use(...[...roomHandlers()].reverse());
    await app.open(PATH, { role: 'INDIVIDUAL_USER' });
    await questionShown(page);
    await expectAvatarRendered(page);
    expect(app.api.unhandled).toEqual([]);
  });
});
