/**
 * QA Phase 5 E2E workstream E2: an individual practises from their own question file ("Practice From My
 * Questions"), the question-set feature offered to individual users in the UI. Real file inputs with generated
 * DOCX/PDF/TXT files; the backend parses them, the interview saves the chosen questions and reference answers.
 */
import { test, expect, signIn, ObjectId } from '../support/e2e';
import {
  answerByTyping,
  answerFor,
  beginRoom,
  credits,
  docxWithParagraphs,
  interviewById,
  interviewsOf,
  isApi,
  pdfWithText,
  submitSetup,
  withoutBrowserSpeech,
} from '../support/individual';

const BANK = [
  { q: 'What is the difference between a process and a thread?', a: 'A process has its own memory space; threads share the memory of their process.' },
  { q: 'How does a hash map handle collisions?', a: undefined },
  { q: 'When would you choose a message queue over a direct HTTP call?', a: 'When the work can be done asynchronously and must survive the consumer being down.' },
];

async function chooseFile(page: import('@playwright/test').Page, name: string, mimeType: string, buffer: Buffer) {
  await page.getByRole('button', { name: /Practice From My Questions/ }).click();
  const parsed = page.waitForResponse(isApi('/interview/parse-question-file', 'POST'));
  await page.getByLabel(/Upload Question File/).setInputFiles({ name, mimeType, buffer });
  return parsed;
}

test.describe('Individual practice from my own questions', () => {
  test('[TC-E2E-IND-010] A DOCX question set is previewed, a subset is chosen, and the interview asks exactly those questions with their reference answers saved', async ({ page, api, db }) => {
    await withoutBrowserSpeech(page);
    const user = await api.registerVerified('ind010', { name: 'Sana Qureshi' });
    await signIn(page, user.token);
    await page.goto('/setup');
    const docx = await docxWithParagraphs(['Backend interview bank', ...BANK.flatMap((b) => [`Q: ${b.q}`, ...(b.a ? [`Answer: ${b.a}`] : [])])]);
    const parsed = await chooseFile(page, 'backend-bank.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', docx);
    expect(parsed.status()).toBe(200);

    // Preview: 3 questions, 2 with answers, 1 needing an AI answer. Parsing alone saves nothing and charges nothing.
    await expect(page.getByText('3 questions', { exact: true })).toBeVisible();
    for (const b of BANK) await expect(page.getByText(b.q)).toBeVisible();
    await expect(page.getByText('Answer included')).toHaveCount(2);
    await expect(page.getByText('AI answer needed')).toHaveCount(1);
    expect(await interviewsOf(db, user.id)).toHaveLength(0);
    expect((await credits(db, user.id)).consumed).toHaveLength(0);

    await page.getByLabel(/Use all 3 questions/).uncheck();
    await page.getByLabel(/Number of Questions to Practice/).fill('2');
    const start = await submitSetup(page, 'Start Practice');
    expect(start.status()).toBe(201);
    const interviewId = (await start.json()).data.interview.id as string;

    const saved = await interviewById(db, interviewId);
    expect(saved.interviewMode).toBe('uploaded');
    expect(saved.totalQuestions).toBe(2);
    expect(saved.questions[0].questionText).toBe(BANK[0].q);
    expect(saved.questions[0].referenceAnswer).toBe(BANK[0].a);
    const charged = await credits(db, user.id);
    expect(charged.consumed).toHaveLength(1);
    expect(String(charged.consumed[0].interviewId)).toBe(interviewId);

    // Uploaded interviews have no warm-up turn: straight to question 1 of 2, in the file's order.
    await beginRoom(page, { warmUp: false });
    await expect(page.getByText('Question 1 of 2').first()).toBeVisible();
    await expect(page.getByText(BANK[0].q)).toBeVisible();
    await answerByTyping(page, answerFor(1), 'answer');
    await expect(page.getByText('Question 2 of 2').first()).toBeVisible();
    await expect(page.getByText(BANK[1].q)).toBeVisible();
    await answerByTyping(page, answerFor(2), 'answer');
    await expect(page).toHaveURL(new RegExp(`/report/${interviewId}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Uploaded Question Set' })).toBeVisible();

    const done = await interviewById(db, interviewId);
    expect(done.status).toBe('evaluated');
    expect(done.questions.map((q: { questionText: string }) => q.questionText)).toEqual([BANK[0].q, BANK[1].q]);
    expect(done.questions.map((q: { answerText: string }) => q.answerText)).toEqual([answerFor(1), answerFor(2)]);
    expect((await credits(db, user.id)).consumed).toHaveLength(1);
  });

  test('[TC-E2E-IND-011] A PDF question set is parsed and previewed from its text layer', async ({ page, api, db }) => {
    const user = await api.registerVerified('ind011', { name: 'Dev Malhotra' });
    await signIn(page, user.token);
    await page.goto('/setup');
    const pdf = pdfWithText(['1. Explain the CAP theorem with an example.', '2. What is eventual consistency?']);
    const parsed = await chooseFile(page, 'distributed-systems.pdf', 'application/pdf', pdf);
    expect(parsed.status()).toBe(200);
    await expect(page.getByText('2 questions', { exact: true })).toBeVisible();
    await expect(page.getByText('Explain the CAP theorem with an example.')).toBeVisible();
    await expect(page.getByText('What is eventual consistency?')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start Practice' })).toBeEnabled();
    expect(await interviewsOf(db, user.id)).toHaveLength(0);
  });

  test('[TC-E2E-IND-012] Unsupported and oversized question files are refused with the product message, and nothing is saved or charged', async ({ page, api, db }) => {
    const user = await api.registerVerified('ind012', { name: 'Anika Bose' });
    await signIn(page, user.token);
    await page.goto('/setup');

    // A file type the parser does not accept (the picker's filter is bypassed, as a drag-and-drop or renamed file would).
    const refused = await chooseFile(page, 'questions.png', 'image/png', Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
    expect(refused.status()).toBe(400);
    await expect(page.getByText(/Unsupported file type ".png"\. Supported types: \.txt, \.csv, \.docx, \.pdf/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start Practice' })).toBeDisabled();

    // A text file whose content does not hold a single question.
    const empty = page.waitForResponse(isApi('/interview/parse-question-file', 'POST'));
    await page.getByLabel(/Upload Question File/).setInputFiles({ name: 'blank.txt', mimeType: 'text/plain', buffer: Buffer.from('   \n\n  ') });
    expect((await empty).status()).toBe(400);
    await expect(page.locator('p.field-error')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start Practice' })).toBeDisabled();

    // Over 5 MB: refused in the browser before upload.
    let uploads = 0;
    page.on('request', (r) => {
      if (r.url().endsWith('/interview/parse-question-file')) uploads += 1;
    });
    await page.getByLabel(/Upload Question File/).setInputFiles({ name: 'huge.txt', mimeType: 'text/plain', buffer: Buffer.alloc(5 * 1024 * 1024 + 1, 'a') });
    await expect(page.getByText('File is too large. Maximum upload size is 5MB.')).toBeVisible();
    expect(uploads).toBe(0);
    await expect(page.getByRole('button', { name: 'Start Practice' })).toBeDisabled();

    expect(await interviewsOf(db, user.id)).toHaveLength(0);
    expect(await db.collection('questionsets').countDocuments({ userId: new ObjectId(user.id) })).toBe(0);
    expect((await credits(db, user.id)).consumed).toHaveLength(0);
  });
});
