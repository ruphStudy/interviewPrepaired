/**
 * QA Phase 5 E2E workstream E2 helpers: the individual user's practice interview journeys.
 *
 * UI helpers drive the real setup screen, interview room and report. DB helpers only READ this run's
 * in-memory QA database. Browser media stand-ins replace only what headless Chromium cannot provide (a
 * speaking voice, a microphone); they never touch the application's API.
 */
import type { Page, Response } from '@playwright/test';
import type { Db } from '../../../../backend/node_modules/mongodb';
import { expect, ObjectId, stackInfo, type Api, type Account } from './e2e';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const JSZip = require('../../../../backend/node_modules/jszip');

/** Same deterministic provider output the stack installs (qa/ui/e2e/stack/openai-fixtures.cjs). */
// eslint-disable-next-line @typescript-eslint/no-var-requires
export const E2E_AI: {
  score: number;
  modelOverallScore: number;
  summary: string;
  strengths: string[];
  weaknesses: string[];
  recommendation: string;
  questionBank: string[];
} = require('../stack/openai-fixtures.cjs').E2E_AI;

export const isApi = (path: string | RegExp, method?: string) => (r: Response) => {
  const url = r.url().split('?')[0];
  const want = typeof path === 'string' ? url === `${stackInfo().apiBase}${path}` : path.test(url);
  return want && (!method || r.request().method() === method);
};

// ---------------------------------------------------------------------------------------------
// Browser media stand-ins
// ---------------------------------------------------------------------------------------------
/**
 * Headless Chromium has no voices: browser TTS would only finish on voiceService's 5-second-per-phrase
 * fallback timer, and its speech recognition has no microphone. Removing both makes the room take its
 * documented no-TTS / no-speech-recognition path (text shown, typed answers), exactly as on a browser
 * without the Web Speech API. Must be called before the first navigation.
 */
export async function withoutBrowserSpeech(page: Page): Promise<void> {
  await page.addInitScript(() => {
    for (const key of ['speechSynthesis', 'SpeechRecognition', 'webkitSpeechRecognition']) {
      for (let o: object | null = window; o; o = Object.getPrototypeOf(o)) {
        try {
          delete (o as Record<string, unknown>)[key];
        } catch {
          /* non-configurable: ignore */
        }
      }
    }
  });
}

/**
 * A browser that HAS speech recognition but whose microphone permission is denied: start() fails the way
 * Chrome reports a blocked/dismissed permission prompt (error "not-allowed", then "end"). Speech output is
 * removed as in withoutBrowserSpeech. Records every start() call in window.__qaMicStarts.
 */
export async function withMicrophoneDenied(page: Page): Promise<void> {
  await page.addInitScript(() => {
    for (const key of ['speechSynthesis']) {
      for (let o: object | null = window; o; o = Object.getPrototypeOf(o)) {
        try {
          delete (o as Record<string, unknown>)[key];
        } catch {
          /* ignore */
        }
      }
    }
    const w = window as unknown as Record<string, unknown>;
    w.__qaMicStarts = 0;
    class DeniedRecognition {
      continuous = false;
      interimResults = false;
      lang = 'en-IN';
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: { error: string }) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        w.__qaMicStarts = (w.__qaMicStarts as number) + 1;
        setTimeout(() => {
          this.onerror?.({ error: 'not-allowed' });
          this.onend?.();
        }, 50);
      }
      stop() {
        /* nothing is recording */
      }
      abort() {
        /* nothing is recording */
      }
    }
    Object.defineProperty(window, 'SpeechRecognition', { value: DeniedRecognition, configurable: true, writable: true });
    Object.defineProperty(window, 'webkitSpeechRecognition', { value: DeniedRecognition, configurable: true, writable: true });
  });
}

// ---------------------------------------------------------------------------------------------
// Setup screen and interview room
// ---------------------------------------------------------------------------------------------
export interface SetupChoices {
  topic: string;
  difficulty: string;
  style?: string;
  years: number;
  questions: number;
  personality?: '' | 'FRIENDLY' | 'CHALLENGING';
}

export async function fillGeneratedSetup(page: Page, c: SetupChoices) {
  await expect(page.getByRole('heading', { name: 'Set up your mock interview' })).toBeVisible();
  await page.getByLabel(/Interview Topic/).selectOption(c.topic);
  await page.getByLabel(/Difficulty Level/).selectOption(c.difficulty);
  if (c.style) await page.getByLabel('Interview Style').selectOption(c.style);
  await page.getByLabel(/Years of Experience/).fill(String(c.years));
  await page.getByLabel(/Number of Questions/).fill(String(c.questions));
  if (c.personality) await page.getByLabel('Interviewer Personality').selectOption(c.personality);
}

/** Clicks Start Interview on the setup screen and returns the start response. */
export async function submitSetup(page: Page, label: 'Start Interview' | 'Start Practice' = 'Start Interview') {
  const started = page.waitForResponse(isApi('/interview/start', 'POST'));
  await page.getByRole('button', { name: label }).click();
  return started;
}

export const typedAnswerBox = (page: Page) => page.locator('#typedInterviewAnswer');

/** In the room, answers the turn now on screen by typing; returns the backend response for that turn. */
export async function answerByTyping(page: Page, text: string, endpoint: 'answer' | 'warmup') {
  await expect(typedAnswerBox(page)).toBeVisible();
  await typedAnswerBox(page).fill(text);
  const res = page.waitForResponse(endpoint === 'answer' ? isApi('/interview/answer', 'POST') : isApi(/\/interview\/[a-f0-9]{24}\/warmup-answer$/, 'POST'));
  await page.getByRole('button', { name: 'Submit Answer' }).click();
  const response = await res;
  expect(response.status(), `${endpoint} accepted`).toBe(200);
  return response;
}

/** Clicks the room's Start Interview and answers the warm-up turn (AI-generated interviews only). */
export async function beginRoom(page: Page, { warmUp }: { warmUp: boolean }) {
  await expect(page.getByRole('heading', { name: 'Ready to begin?' })).toBeVisible();
  await page.getByRole('button', { name: 'Start Interview' }).click();
  if (warmUp) {
    await expect(page.getByText('Before we begin')).toBeVisible();
    await answerByTyping(page, 'I am a backend engineer with four years of Node.js and MongoDB experience in payments.', 'warmup');
  }
}

export const answerFor = (n: number) =>
  `For question ${n}: I would explain the trade-offs, give a production example from our payments service and describe how I measured the outcome with latency dashboards.`;

// ---------------------------------------------------------------------------------------------
// Database checks (read-only)
// ---------------------------------------------------------------------------------------------
export async function userByEmail(db: Db, email: string) {
  const user = await db.collection('users').findOne({ email });
  expect(user, `user ${email} saved`).toBeTruthy();
  return user!;
}

export async function credits(db: Db, userId: unknown) {
  const id = new ObjectId(String(userId));
  const balance = await db.collection('interviewcreditbalances').findOne({ userId: id });
  const ledger = await db.collection('interviewcreditledgers').find({ userId: id }).sort({ createdAt: 1 }).toArray();
  return {
    balance: balance ? (balance.balance as number) : 0,
    ledger,
    consumed: ledger.filter((l) => l.type === 'CONSUME'),
    refunded: ledger.filter((l) => l.type === 'REFUND'),
  };
}

export const interviewsOf = (db: Db, userId: unknown) => db.collection('interviews').find({ userId: new ObjectId(String(userId)) }).sort({ createdAt: 1 }).toArray();

export const interviewById = async (db: Db, id: string) => {
  const doc = await db.collection('interviews').findOne({ _id: new ObjectId(id) });
  expect(doc, `interview ${id} saved`).toBeTruthy();
  return doc!;
};

// ---------------------------------------------------------------------------------------------
// API setup (only for steps that are not the subject of a test)
// ---------------------------------------------------------------------------------------------
/** Starts and fully answers a generated interview through the real API (setup for history/report tests). */
export async function completedInterviewViaApi(api: Api, user: Account, { topic = 'System Design', questions = 2 } = {}) {
  const start = await api.call('POST', '/interview/start', {
    token: user.token,
    data: { topic, difficulty: 'advanced', experienceYears: 6, totalQuestions: questions, interviewStyle: 'technical' },
    expected: 201,
  });
  const id = start.body.data.interview.id as string;
  for (let n = 1; n <= questions; n++) {
    await api.call('POST', '/interview/answer', { token: user.token, data: { interviewId: id, answer: answerFor(n), questionNumber: n, duration: 40 + n }, expected: 200 });
  }
  return id;
}

// ---------------------------------------------------------------------------------------------
// Generated files (real file inputs)
// ---------------------------------------------------------------------------------------------
const escapePdfText = (t: string) => t.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

/** A small, valid one-page PDF whose text layer holds `lines` (pdf-parse reads it like any exported PDF). */
export function pdfWithText(lines: string[]): Buffer {
  const content = `BT /F1 12 Tf 72 720 Td ${lines.map((l, i) => `${i ? '0 -16 Td ' : ''}(${escapePdfText(l)}) Tj`).join(' ')} ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const escapeXml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A minimal, valid DOCX (OOXML zip) with one paragraph per entry. */
export async function docxWithParagraphs(paragraphs: string[]): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs
      .map((p) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(p)}</w:t></w:r></w:p>`)
      .join('')}</w:body></w:document>`
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}
