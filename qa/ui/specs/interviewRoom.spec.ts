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
import { ROOM_ID, roomHandlers, roomNotResumable, roomLoadFails, withoutBrowserSpeech, avatarStage } from '../support/fixtures/interview';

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
