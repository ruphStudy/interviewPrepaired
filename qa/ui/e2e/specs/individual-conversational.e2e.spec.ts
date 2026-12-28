/**
 * Interview Experience 2.0 (IX2, workstream X2): the conversational interview room, end to end.
 *
 * Production frontend build -> real backend (QA_TTS_PROVIDER=mock: the offline provider returns silent audio,
 * stored through the storage abstraction) -> in-memory QA database. Stood in for, in the browser only:
 *   - the microphone: Chromium's fake capture device (--use-fake-device-for-media-stream) with the permission
 *     auto-granted (--use-fake-ui-for-media-stream + the `microphone` permission);
 *   - speech recognition: headless Chromium's Web Speech API needs Google's servers, so a scripted
 *     SpeechRecognition (window.__qaSay) produces the candidate's words;
 *   - autoplay: --autoplay-policy=no-user-gesture-required (the blocked-autoplay path is covered by Vitest).
 * Real-device gaps (echo cancellation with speakers, real recognition, the OS permission prompt, Safari autoplay)
 * are manual acceptance scenarios.
 *
 * Written for IX2; not yet run (the E2E suite runs in a later QA phase).
 */
import { test, expect, signIn } from '../support/e2e';
import { answerByTyping, fillGeneratedSetup, interviewById, isApi, submitSetup } from '../support/individual';

test.use({
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] },
});

/** A scripted SpeechRecognition: counts starts and lets the test "speak" with window.__qaSay(text). */
async function withScriptedRecognition(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const live: Array<{ running: boolean; onresult: ((e: unknown) => void) | null; onend: (() => void) | null }> = [];
    w.__qaRecognitionStarts = 0;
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
        (w.__qaRecognitionStarts as number) += 1;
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
  });
}

const recognitionRunning = (page: import('@playwright/test').Page) => page.evaluate(() => (window as unknown as { __qaRecognitionRunning: () => boolean }).__qaRecognitionRunning());

test.describe('Conversational interview room (IX2)', () => {
  test('[TC-E2E-IX2-01] After the question audio ends the room listens on its own; the spoken answer is submitted once with Stop Answer', async ({ page, api, db }) => {
    await withScriptedRecognition(page);
    const audioCalls: string[] = [];
    page.on('response', (r) => {
      if (/\/interview\/[a-f0-9]{24}\/audio$/.test(r.url().split('?')[0]) && r.request().method() === 'POST') audioCalls.push(String(r.status()));
    });
    const user = await api.registerVerified('ix201', { name: 'Arjun Mehta' });
    await signIn(page, user.token);
    await page.goto('/setup');
    await fillGeneratedSetup(page, { topic: 'React', difficulty: 'intermediate', years: 3, questions: 1 });
    const start = await submitSetup(page);
    expect(start.status()).toBe(201);
    const interviewId = (await start.json()).data.interview.id as string;
    expect((await start.json()).data.interview.conversationSettings).toMatchObject({ mode: 'conversational', autoListen: true });

    await expect(page.getByRole('switch', { name: 'Hands-free conversation' })).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('button', { name: 'Start Interview' }).click();

    // Warm-up: answer by typing (typed answers are unchanged in conversational mode).
    await expect(page.getByText('Before we begin')).toBeVisible();
    await page.getByRole('button', { name: /type (instead|answer)/i }).click();
    await answerByTyping(page, 'I build React front ends for a fintech team and care about accessibility.', 'warmup');

    // Question 1: server audio (mock voice) plays; the room then listens without a Start Answer click.
    await expect(page.getByText('Question 1 of 1').first()).toBeVisible();
    await expect.poll(() => recognitionRunning(page), { timeout: 30_000 }).toBe(true);
    await expect(page.getByRole('button', { name: 'Start Answer' })).toHaveCount(0);
    await expect(page.getByTestId('conversational-avatar')).toHaveAttribute('data-video-state', 'listening');
    expect(audioCalls.length).toBeGreaterThan(0);
    expect(audioCalls.every((s) => s === '200')).toBe(true);

    const spoken = 'A hook lets a function component keep state and run effects, for example useState and useEffect.';
    expect(await page.evaluate((t) => (window as unknown as { __qaSay: (x: string) => boolean }).__qaSay(t), spoken)).toBe(true);
    const answer = page.waitForResponse(isApi('/interview/answer', 'POST'));
    const stop = page.getByRole('button', { name: 'Stop Answer' });
    await stop.click();
    await stop.click({ timeout: 1000 }).catch(() => undefined); // a second click must not submit twice
    expect((await answer).status()).toBe(200);
    await expect(page).toHaveURL(new RegExp(`/report/${interviewId}$`));

    const saved = await interviewById(db, interviewId);
    expect(saved.status).toBe('evaluated');
    expect(saved.questions).toHaveLength(1);
    expect(saved.questions[0].answerText).toBe(spoken);
    // The mic was released on leaving the room.
    expect(await recognitionRunning(page)).toBe(false);
  });

  test('[TC-E2E-IX2-02] Switching to manual mode restores the Start Answer flow and is remembered for the user', async ({ page, api }) => {
    await withScriptedRecognition(page);
    const user = await api.registerVerified('ix202', { name: 'Meera Iyer' });
    await signIn(page, user.token);
    await page.goto('/setup');
    await fillGeneratedSetup(page, { topic: 'React', difficulty: 'intermediate', years: 3, questions: 1 });
    expect((await submitSetup(page)).status()).toBe(201);

    const toggle = page.getByRole('switch', { name: 'Hands-free conversation' });
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await page.getByRole('button', { name: 'Start Interview' }).click();
    await expect(page.getByText('Before we begin')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start Answer' })).toBeVisible({ timeout: 30_000 });
    expect(await page.evaluate(() => (window as unknown as { __qaRecognitionStarts: number }).__qaRecognitionStarts)).toBe(0);

    await page.reload();
    await expect(page.getByRole('switch', { name: 'Hands-free conversation' })).toHaveAttribute('aria-checked', 'false');
  });
});
