/**
 * QA Phase 5 E2E workstream E2: the individual user's practice interview, end to end.
 *
 * Production frontend build -> real backend -> in-memory QA database; only OpenAI (deterministic local mock with
 * the stack's interview fixtures), email (captured) and the browser's speech/microphone are stood in for.
 * Every journey verifies the saved interview, its answers/evaluations/report and the credit ledger.
 */
import { test, expect, qaEmail, QA_PASSWORD, signIn } from '../support/e2e';
import { acceptPolicies, fillRegistration } from '../support/auth';
import {
  E2E_AI,
  answerByTyping,
  answerFor,
  beginRoom,
  completedInterviewViaApi,
  credits,
  fillGeneratedSetup,
  interviewById,
  interviewsOf,
  isApi,
  submitSetup,
  userByEmail,
  withoutBrowserSpeech,
} from '../support/individual';

test.describe('Individual practice interview', () => {
  test('[TC-E2E-P0-01] A guest registers, verifies by code, starts a practice interview, answers by typing, finishes and opens the report', async ({ page, mail, db }) => {
    await withoutBrowserSpeech(page);
    const email = qaEmail('p001');

    // Register and verify by the emailed code.
    await page.goto('/register');
    await fillRegistration(page, { name: 'Priya Raman', email, password: QA_PASSWORD });
    await acceptPolicies(page);
    const registered = page.waitForResponse(isApi('/auth/register', 'POST'));
    await page.getByRole('button', { name: /create account/i }).click();
    expect((await registered).status()).toBe(201);
    const code = mail.codeIn(await mail.waitFor(email, /verify/i));
    await page.getByRole('button', { name: /enter code instead/i }).click();
    const verified = page.waitForResponse(isApi('/auth/verify-email-code', 'POST'));
    await page.getByLabel('6-digit verification code').fill(code);
    await page.getByLabel('6-digit verification code').press('Enter');
    expect((await verified).status()).toBe(200);
    await expect.poll(async () => (await userByEmail(db, email)).isVerified).toBe(true);
    const user = await userByEmail(db, email);
    expect((await interviewsOf(db, user._id)).length).toBe(0);

    // Set up the interview from the dashboard.
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Start your first practice interview' })).toBeVisible();
    await page.getByRole('button', { name: 'Start Interview' }).first().click();
    await expect(page).toHaveURL(/\/setup$/);
    await fillGeneratedSetup(page, { topic: 'Node.js', difficulty: 'intermediate', style: 'technical', years: 4, questions: 2, personality: 'FRIENDLY' });
    const start = await submitSetup(page);
    expect(start.status()).toBe(201);
    const interviewId = (await start.json()).data.interview.id as string;
    await expect(page).toHaveURL(new RegExp(`/interview/${interviewId}$`));

    // The choices are saved on the interview, and exactly one credit (the free starter credit) is consumed.
    const saved = await interviewById(db, interviewId);
    expect(String(saved.userId)).toBe(String(user._id));
    expect(saved).toMatchObject({ topic: 'Node.js', difficulty: 'intermediate', interviewStyle: 'technical', experienceYears: 4, totalQuestions: 2, personality: 'FRIENDLY' });
    expect(saved.questions).toHaveLength(1);
    expect(saved.questions[0].questionText).toBe(E2E_AI.questionBank[0]);
    const afterStart = await credits(db, user._id);
    expect(afterStart.consumed).toHaveLength(1);
    expect(afterStart.consumed[0].amount).toBe(-1);
    expect(String(afterStart.consumed[0].interviewId)).toBe(interviewId);
    expect(afterStart.balance).toBe(0);

    // Answer the warm-up and both questions by typing.
    await beginRoom(page, { warmUp: true });
    await expect(page.getByText('Question 1 of 2').first()).toBeVisible();
    await expect(page.getByText(E2E_AI.questionBank[0])).toBeVisible();
    await answerByTyping(page, answerFor(1), 'answer');
    await expect(page.getByText('Question 2 of 2').first()).toBeVisible();
    await expect(page.getByText(E2E_AI.questionBank[1])).toBeVisible();
    const report = page.waitForResponse(isApi(`/interview/report/${interviewId}`, 'GET'));
    await answerByTyping(page, answerFor(2), 'answer');

    // The room hands over to the report page; the report shown is the one saved.
    await expect(page).toHaveURL(new RegExp(`/report/${interviewId}$`));
    expect((await report).status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1, name: 'Node.js' })).toBeVisible();
    await expect(page.getByText(E2E_AI.summary)).toBeVisible();

    const done = await interviewById(db, interviewId);
    expect(done.status).toBe('evaluated');
    expect(done.completedAt).toBeTruthy();
    expect(done.questions.map((q: { questionText: string }) => q.questionText)).toEqual(E2E_AI.questionBank.slice(0, 2));
    expect(done.questions.map((q: { answerText: string }) => q.answerText)).toEqual([answerFor(1), answerFor(2)]);
    for (const q of done.questions) expect(q.evaluation.overallScore).toBe(E2E_AI.score);
    expect(done.finalReport.summary).toBe(E2E_AI.summary);
    // The overall score is the service's own average of the evaluations, never the model's arithmetic (9.9).
    expect(done.finalReport.overallScore).toBe(E2E_AI.score);
    await expect(page.getByText('Good Performance')).toBeVisible();
    // Completing and reading the report never charges again.
    const end = await credits(db, user._id);
    expect(end.consumed).toHaveLength(1);
    expect(end.balance).toBe(0);
  });

  test('[TC-E2E-IND-001] An interrupted interview resumes where it left off after a reload and from History, with no duplicate question or charge', async ({ page, api, db }) => {
    await withoutBrowserSpeech(page);
    const user = await api.registerVerified('ind001', { name: 'Arjun Mehta' });
    await signIn(page, user.token);
    await page.goto('/setup');
    await fillGeneratedSetup(page, { topic: 'Python', difficulty: 'advanced', style: 'technical', years: 7, questions: 3 });
    const start = await submitSetup(page);
    expect(start.status()).toBe(201);
    const interviewId = (await start.json()).data.interview.id as string;
    await beginRoom(page, { warmUp: true });
    await answerByTyping(page, answerFor(1), 'answer');
    await expect(page.getByText('Question 2 of 3').first()).toBeVisible();
    await expect(page.getByText(E2E_AI.questionBank[1])).toBeVisible();

    // A reload mid-interview (lost tab, crash) reopens the same question 2, not a new one.
    const session = page.waitForResponse(isApi(`/interview/${interviewId}/session`, 'GET'));
    await page.reload();
    expect((await session).status()).toBe(200);
    await page.getByRole('button', { name: 'Start Interview' }).click();
    await expect(page.getByText('Question 2 of 3').first()).toBeVisible();
    await expect(page.getByText(E2E_AI.questionBank[1])).toBeVisible();
    let saved = await interviewById(db, interviewId);
    expect(saved.questions).toHaveLength(2);
    expect(saved.questions[1].answerText).toBeFalsy();
    await answerByTyping(page, answerFor(2), 'answer');
    await expect(page.getByText('Question 3 of 3').first()).toBeVisible();

    // Leave through Exit Interview, then resume from History.
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Exit Interview' }).click();
    await expect(page).toHaveURL(/\/history$/);
    const row = page.locator('div.divide-y > div').filter({ hasText: 'Python' });
    await expect(row).toContainText('2/3 questions');
    await expect(row).toContainText('in-progress');
    await row.getByRole('button', { name: 'Resume' }).click();
    await expect(page).toHaveURL(new RegExp(`/interview/${interviewId}$`));
    await page.getByRole('button', { name: 'Start Interview' }).click();
    await expect(page.getByText('Question 3 of 3').first()).toBeVisible();
    await expect(page.getByText(E2E_AI.questionBank[2])).toBeVisible();
    await answerByTyping(page, answerFor(3), 'answer');
    await expect(page).toHaveURL(new RegExp(`/report/${interviewId}$`));
    await expect(page.getByText(E2E_AI.summary)).toBeVisible();

    saved = await interviewById(db, interviewId);
    expect(saved.status).toBe('evaluated');
    const texts = saved.questions.map((q: { questionText: string }) => q.questionText);
    expect(texts).toEqual(E2E_AI.questionBank.slice(0, 3));
    expect(new Set(texts).size).toBe(3);
    expect(saved.questions.map((q: { answerText: string }) => q.answerText)).toEqual([answerFor(1), answerFor(2), answerFor(3)]);
    expect((await interviewsOf(db, user.id)).length).toBe(1);
    const ledger = await credits(db, user.id);
    expect(ledger.consumed).toHaveLength(1);
    expect(ledger.refunded).toHaveLength(0);
  });

  test('[TC-E2E-IND-002] History lists the completed interview with its saved score and opens the report, whose question analysis matches the database', async ({ page, api, db }) => {
    const user = await api.registerVerified('ind002', { name: 'Meera Iyer' });
    const interviewId = await completedInterviewViaApi(api, user, { topic: 'System Design', questions: 2 });
    await signIn(page, user.token);

    await page.goto('/history');
    await expect(page.getByRole('main').getByRole('heading', { name: 'Interview History' })).toBeVisible();
    const row = page.locator('div.divide-y > div').filter({ hasText: 'System Design' });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('2/2 questions');
    await expect(row).toContainText('advanced');
    const report = page.waitForResponse(isApi(`/interview/report/${interviewId}`, 'GET'));
    await row.getByRole('button', { name: 'View Report' }).click();
    expect((await report).status()).toBe(200);
    await expect(page).toHaveURL(new RegExp(`/report/${interviewId}$`));

    // Opening the report generated and saved it exactly once; what is shown is what was saved.
    const saved = await interviewById(db, interviewId);
    expect(saved.status).toBe('evaluated');
    expect(saved.finalReport.summary).toBe(E2E_AI.summary);
    expect(saved.finalReport.overallScore).toBe(E2E_AI.score);
    await expect(page.getByRole('heading', { level: 1, name: 'System Design' })).toBeVisible();
    await expect(page.getByText(E2E_AI.summary)).toBeVisible();
    await expect(page.getByText(`Questions: 2 / 2`)).toBeVisible();
    await page.getByRole('button', { name: 'Question Analysis' }).click();
    for (const [i, q] of saved.questions.entries()) {
      await expect(page.getByText(q.questionText).first()).toBeVisible();
      await expect(page.getByText(answerFor(i + 1)).first()).toBeVisible();
    }
    await expect(page.getByText(`${E2E_AI.score.toFixed(1)} / 10`).first()).toBeVisible();

    // Back in History the row now carries the saved score.
    await page.goto('/history');
    await expect(page.locator('div.divide-y > div').filter({ hasText: 'System Design' })).toContainText(E2E_AI.score.toFixed(1));
    await expect(page.locator('div.divide-y > div').filter({ hasText: 'System Design' })).toContainText('evaluated');
  });

  test('[TC-E2E-IND-003] Download PDF saves a real PDF report of the interview', async ({ page, api, db }) => {
    const user = await api.registerVerified('ind003', { name: 'Kabir Shah' });
    const interviewId = await completedInterviewViaApi(api, user, { topic: 'Java', questions: 2 });
    await signIn(page, user.token);
    await page.goto(`/report/${interviewId}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Java' })).toBeVisible();

    const pdf = page.waitForResponse(isApi(`/interview/report/${interviewId}/pdf`, 'GET'));
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download PDF' }).click();
    const res = await pdf;
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('application/pdf');
    const file = await download;
    expect(file.suggestedFilename()).toBe(`interview-report-${interviewId}.pdf`);
    const path = await file.path();
    const bytes = require('fs').readFileSync(path) as Buffer;
    expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(bytes.length).toBeGreaterThan(2000);
    expect(bytes.subarray(-1024).toString('latin1')).toContain('%%EOF');
    await expect(page.getByText('Failed to export PDF')).toHaveCount(0);
    // The PDF is generated on request from the saved report; no stored file or second report is created.
    const saved = await interviewById(db, interviewId);
    expect(saved.status).toBe('evaluated');
    expect((await interviewsOf(db, user.id)).length).toBe(1);
  });

  test('[TC-E2E-IND-004] With no credits left, starting is blocked with a way to pricing, and nothing is created or charged', async ({ page, api, db }) => {
    await withoutBrowserSpeech(page);
    const user = await api.registerVerified('ind004', { name: 'Neha Kulkarni' });
    // Setup: the free starter credit is used by an earlier interview.
    await api.call('POST', '/interview/start', { token: user.token, data: { topic: 'React', difficulty: 'beginner', experienceYears: 1, totalQuestions: 1 }, expected: 201 });
    const before = await credits(db, user.id);
    expect(before.balance).toBe(0);
    expect(before.consumed).toHaveLength(1);

    await signIn(page, user.token);
    await page.goto('/setup');
    await fillGeneratedSetup(page, { topic: 'Banking', difficulty: 'intermediate', years: 3, questions: 3 });
    const start = await submitSetup(page);
    expect(start.status()).toBe(402);
    expect((await start.json()).code).toBe('INSUFFICIENT_INTERVIEW_CREDITS');
    await expect(page.getByRole('heading', { name: "You're out of interview credits" })).toBeVisible();
    await expect(page).toHaveURL(/\/setup$/);

    const after = await credits(db, user.id);
    expect(after.balance).toBe(0);
    expect(after.ledger.length).toBe(before.ledger.length);
    const interviews = await interviewsOf(db, user.id);
    expect(interviews.map((i) => i.topic)).toEqual(['React']);

    await page.getByRole('button', { name: 'Upgrade Plan' }).click();
    await expect(page).toHaveURL(/\/pricing$/);
    await expect(page.getByRole('button', { name: /^Upgrade to / }).first()).toBeVisible();
  });

  test('[TC-E2E-IND-005] Setup validation keeps an invalid interview from starting and nothing is charged', async ({ page, api, db }) => {
    const user = await api.registerVerified('ind005', { name: 'Rohan Das' });
    await signIn(page, user.token);
    await page.goto('/setup');
    const startButton = page.getByRole('button', { name: 'Start Interview' });
    await expect(startButton).toBeDisabled();
    await page.getByLabel(/Interview Topic/).selectOption('Other');
    await page.getByLabel(/Difficulty Level/).selectOption('expert');
    await page.getByLabel(/Years of Experience/).fill('3');
    await expect(startButton).toBeDisabled(); // "Other" needs a custom topic
    await page.getByLabel(/Enter Your Topic/).fill('Supply Chain Analytics');
    await page.getByLabel(/Years of Experience/).fill('60');
    let starts = 0;
    page.on('request', (r) => {
      if (r.url().endsWith('/interview/start')) starts += 1;
    });
    // Out-of-range numbers are stopped by the form's own range constraints before anything is sent.
    const years = page.getByLabel(/Years of Experience/);
    await startButton.click();
    expect(await years.evaluate((el: HTMLInputElement) => el.validity.rangeOverflow)).toBe(true);
    expect(await years.evaluate((el: HTMLInputElement) => el.validationMessage)).not.toBe('');
    await years.fill('5');
    const count = page.getByLabel(/Number of Questions/);
    await count.fill('11');
    await startButton.click();
    expect(await count.evaluate((el: HTMLInputElement) => el.validity.rangeOverflow)).toBe(true);
    await expect(page).toHaveURL(/\/setup$/);
    expect(starts).toBe(0);
    expect(await interviewsOf(db, user.id)).toHaveLength(0);
    expect((await credits(db, user.id)).consumed).toHaveLength(0);

    // Corrected, the custom topic is what gets saved.
    await withoutBrowserSpeech(page);
    await page.getByLabel(/Number of Questions/).fill('1');
    const res = await submitSetup(page);
    expect(res.status()).toBe(201);
    const saved = await interviewById(db, (await res.json()).data.interview.id);
    expect(saved).toMatchObject({ topic: 'Supply Chain Analytics', difficulty: 'expert', experienceYears: 5, totalQuestions: 1 });
  });

  test("[TC-E2E-IND-006] Another user's interview and report cannot be opened by URL", async ({ page, api, db }) => {
    const owner = await api.registerVerified('ind006a', { name: 'Ishaan Verma' });
    const interviewId = await completedInterviewViaApi(api, owner, { topic: 'React', questions: 1 });
    const other = await api.registerVerified('ind006b', { name: 'Tara Joseph' });
    await signIn(page, other.token);

    const report = page.waitForResponse(isApi(`/interview/report/${interviewId}`, 'GET'));
    await page.goto(`/report/${interviewId}`);
    expect((await report).status()).toBe(404);
    await expect(page.getByRole('heading', { name: 'Error Loading Report' })).toBeVisible();
    await expect(page.getByText(answerFor(1))).toHaveCount(0);

    const session = page.waitForResponse(isApi(`/interview/${interviewId}/session`, 'GET'));
    await page.goto(`/interview/${interviewId}`);
    expect((await session).status()).toBe(404);
    await expect(page.getByText('Unable to load interview')).toBeVisible();

    const pdf = await api.call('GET', `/interview/report/${interviewId}/pdf`, { token: other.token });
    expect(pdf.status).toBe(404);
    // The owner's interview is untouched and the other user has none.
    expect((await interviewById(db, interviewId)).userId.toString()).toBe(owner.id);
    expect(await interviewsOf(db, other.id)).toHaveLength(0);
    await page.goto('/history');
    await expect(page.getByRole('heading', { name: 'No interviews yet' })).toBeVisible();
  });
});
