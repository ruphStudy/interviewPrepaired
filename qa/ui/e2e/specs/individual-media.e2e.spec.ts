/**
 * QA Phase 5 E2E workstream E2: the interview room when the device lets the user down.
 *
 * Headless Chromium has no microphone, no voices and no H.264 decoder, so the real-device parts are stood in for
 * in the browser only (never the application's API):
 *   - microphone denied: the browser's SpeechRecognition reports "not-allowed" on start, as Chrome does when the
 *     permission is blocked or the prompt is dismissed (Playwright grants no microphone permission either);
 *   - avatar video unavailable: the avatar clip requests fail (as on a slow/blocked CDN or unsupported codec).
 * What a real device adds (the OS permission prompt, real recognition, autoplay policy, codec support) is a
 * real-device gap, recorded in the catalog.
 */
import { test, expect, signIn } from '../support/e2e';
import { E2E_AI, answerByTyping, answerFor, credits, fillGeneratedSetup, interviewById, isApi, submitSetup, typedAnswerBox, withMicrophoneDenied } from '../support/individual';

test.describe('Interview room device fallbacks', () => {
  test('[TC-E2E-P0-11] Microphone permission denied falls back to typed answers, and the avatar falls back to a still image', async ({ page, context, api, db }) => {
    await context.clearPermissions(); // no microphone permission granted
    await withMicrophoneDenied(page);
    let avatarClipRequests = 0;
    await page.route('**/videos/avatar/**', (route) => {
      avatarClipRequests += 1;
      return route.fulfill({ status: 404, body: '' });
    });
    const user = await api.registerVerified('p011', { name: 'Farah Khan' });
    await signIn(page, user.token);
    await page.goto('/setup');
    await fillGeneratedSetup(page, { topic: 'React', difficulty: 'intermediate', years: 2, questions: 1 });
    const start = await submitSetup(page);
    expect(start.status()).toBe(201);
    const interviewId = (await start.json()).data.interview.id as string;

    // Avatar: the still interviewer image is shown, no video is visible, and the room stays usable.
    const still = page.getByRole('img', { name: 'Interviewer' });
    await expect(still).toBeVisible();
    await expect(still).toHaveCSS('opacity', '1');
    expect(await still.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    await page.getByRole('button', { name: 'Start Interview' }).click();

    // Warm-up turn: speech recognition exists, so the room offers the microphone first.
    await expect(page.getByText('Before we begin')).toBeVisible();
    // Once the interviewer is "speaking"/"listening" the room asks for avatar clips; they fail, the still image stays.
    await expect.poll(() => avatarClipRequests).toBeGreaterThan(0);
    await expect(still).toHaveCSS('opacity', '1');
    for (const video of await page.locator('video').all()) await expect(video).toHaveCSS('opacity', '0');
    await page.getByRole('button', { name: 'Start Answer' }).click();
    await expect(page.getByRole('alert')).toContainText('Microphone permission is blocked or was dismissed. Allow microphone access or type your answer instead.');
    expect(await page.evaluate(() => (window as unknown as { __qaMicStarts: number }).__qaMicStarts)).toBe(1);
    // Fall back to typing.
    await page.getByRole('button', { name: 'Type Answer' }).click();
    await expect(typedAnswerBox(page)).toBeVisible();
    await answerByTyping(page, 'I build React front ends for a fintech team and care about accessibility.', 'warmup');

    // Question 1: the room stays in typed mode (no repeated failing microphone attempt), with a way back to the microphone.
    await expect(page.getByText('Question 1 of 1').first()).toBeVisible();
    await expect(typedAnswerBox(page)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Use Microphone' })).toBeVisible();
    const report = page.waitForResponse(isApi(`/interview/report/${interviewId}`, 'GET'));
    await answerByTyping(page, answerFor(1), 'answer');
    await expect(page).toHaveURL(new RegExp(`/report/${interviewId}$`));
    expect((await report).status()).toBe(200);

    // The video never played: every clip request failed and the still image stayed in place.
    expect(avatarClipRequests).toBeGreaterThan(0);
    const saved = await interviewById(db, interviewId);
    expect(saved.status).toBe('evaluated');
    expect(saved.questions[0].questionText).toBe(E2E_AI.questionBank[0]);
    expect(saved.questions[0].answerText).toBe(answerFor(1));
    expect(saved.questions[0].duration ?? 0).toBe(0); // typed answers carry no recording duration
    expect((await credits(db, user.id)).consumed).toHaveLength(1);
  });
});
