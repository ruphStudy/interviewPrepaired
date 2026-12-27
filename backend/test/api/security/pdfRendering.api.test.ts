/**
 * QA-BL-049 (Phase 2A): PDF rendering of untrusted content.
 *
 * The practice-report PDF used to interpolate the user's topic, questions and answers raw into HTML rendered by
 * server-side Chromium launched with --no-sandbox, so an answer could run script or make the server fetch private
 * URLs (cloud metadata) and embed the result in the PDF. These tests drive the real HTTP route with injection
 * payloads and assert every isolation layer at the Chromium (puppeteer) boundary:
 *   - the HTML handed to Chromium contains the payload only as escaped text, plus a no-external-resources CSP;
 *   - the page is configured with JavaScript disabled, offline mode and request interception;
 *   - the interception handler aborts every request except the inline document (metadata, loopback, private
 *     network, file:, data: frames, ws:);
 *   - Chromium keeps its OS sandbox unless PDF_CHROMIUM_DISABLE_SANDBOX=true is set explicitly.
 * Chromium itself is not installed in CI; a real-browser check was run separately (see the Phase 2A report).
 */
import puppeteer from 'puppeteer';
import { api } from '../helpers/app';
import { authHeader, createUserWithToken } from '../helpers/factories';
import Interview from '../../../src/models/interview.model';
import { PDFService, PDF_CONTENT_SECURITY_POLICY, chromiumLaunchArgs, escapeHtml, isAllowedPdfRequest } from '../../../src/services/PDFService';
import { AIScript, START_BODY, answerHttp, runCompletedInterview, silenceInfoLogs, startHttp, startInterviewAI, stopInterviewAI } from '../interview/fixtures';

const PAYLOAD =
  '<script>fetch("http://169.254.169.254/latest/meta-data/iam/")</script>' +
  '<img src="http://127.0.0.1:9/leak" onerror="document.title=1">' +
  '<iframe src="file:///etc/passwd"></iframe><link rel="stylesheet" href="http://10.0.0.5/x.css">' +
  '</div><style>body{background:url(http://192.168.1.1/x)}</style>';

interface PageRecord {
  launchArgs: string[];
  javaScriptEnabled?: boolean;
  offline?: boolean;
  interception?: boolean;
  requestHandler?: (request: { url: () => string; continue: () => Promise<void>; abort: (reason?: string) => Promise<void> }) => void;
  html: string;
  order: string[];
}

/** Chromium replaced at the puppeteer boundary; records how the page was configured and what it was given. */
function recordingChromium(): { record: PageRecord; restore: () => void } {
  const record: PageRecord = { launchArgs: [], html: '', order: [] };
  const spy = jest.spyOn(puppeteer, 'launch').mockImplementation(async (options?: { args?: string[] }) => {
    record.launchArgs = options?.args ?? [];
    return {
        newPage: async () => ({
          setJavaScriptEnabled: async (enabled: boolean) => {
            record.javaScriptEnabled = enabled;
            record.order.push('javascript');
          },
          setOfflineMode: async (offline: boolean) => {
            record.offline = offline;
            record.order.push('offline');
          },
          setRequestInterception: async (on: boolean) => {
            record.interception = on;
            record.order.push('interception');
          },
          on: (event: string, handler: PageRecord['requestHandler']) => {
            if (event === 'request') record.requestHandler = handler;
            record.order.push(`on:${event}`);
          },
          setContent: async (html: string) => {
            record.html = html;
            record.order.push('setContent');
          },
          pdf: async () => Buffer.from('%PDF-1.4\n% QA recording Chromium\n'),
        }),
        close: async () => undefined,
    } as never;
  });
  return { record, restore: () => spy.mockRestore() };
}

/** Feeds a URL to the recorded interception handler and reports what it decided. */
async function decide(record: PageRecord, url: string): Promise<'continue' | 'abort'> {
  let decision: 'continue' | 'abort' | undefined;
  record.requestHandler!({
    url: () => url,
    continue: async () => {
      decision = 'continue';
    },
    abort: async () => {
      decision = 'abort';
    },
  });
  await new Promise((r) => setImmediate(r));
  return decision!;
}

let ai: AIScript;
silenceInfoLogs();
beforeAll(async () => {
  ai = await startInterviewAI();
});
afterAll(async () => stopInterviewAI(ai));
beforeEach(() => {
  ai.mock.reset();
  ai.installStandardFixtures();
  ai.scores.length = 0;
  ai.delays.length = 0;
  ai.questionsServed = 0;
});

describe('QA-BL-049 practice report PDF isolation', () => {
  it('[TC-SEC-PDF-001] an injection payload in the topic and answer reaches Chromium only as escaped text, under a no-external-resource CSP', async () => {
    const { token } = await createUserWithToken({ label: 'pdf-inject' });
    const start = await startHttp(token, { ...START_BODY, totalQuestions: 1 });
    expect(start.status).toBe(201);
    const id = start.body.data.interview.id as string;
    expect((await answerHttp(token, { interviewId: id, answer: `Answer ${PAYLOAD}`, questionNumber: 1 })).status).toBe(200);
    // The topic is user input too; store a payload there directly (the start validator limits its characters).
    await Interview.updateOne({ _id: id }, { $set: { topic: `Topic ${PAYLOAD}` } });

    const chromium = recordingChromium();
    try {
      const res = await api().get(`/api/v1/interview/report/${id}/pdf`).set(authHeader(token));
      expect(res.status).toBe(200);
      const html = chromium.record.html;
      for (const raw of ['<script>', '<img src=', '<iframe', '<link rel=', '</div><style>', 'onerror="']) {
        expect(html).not.toContain(raw);
      }
      expect(html).toContain('Answer &lt;script&gt;fetch(&quot;http://169.254.169.254/latest/meta-data/iam/&quot;)&lt;/script&gt;');
      expect(html).toContain('Topic &lt;script&gt;');
      expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${PDF_CONTENT_SECURITY_POLICY}">`);
      expect(PDF_CONTENT_SECURITY_POLICY).toMatch(/^default-src 'none';/);
      expect(PDF_CONTENT_SECURITY_POLICY).not.toMatch(/https?:|\*/);
    } finally {
      chromium.restore();
    }
  });

  it('[TC-SEC-PDF-002] the page is locked down before any content is set: JavaScript off, offline, every request intercepted; Chromium keeps its sandbox', async () => {
    const { token } = await createUserWithToken({ label: 'pdf-lockdown' });
    const id = await runCompletedInterview(token, 1);
    const chromium = recordingChromium();
    try {
      expect((await api().get(`/api/v1/interview/report/${id}/pdf`).set(authHeader(token))).status).toBe(200);
      const r = chromium.record;
      expect({ javaScriptEnabled: r.javaScriptEnabled, offline: r.offline, interception: r.interception }).toEqual({
        javaScriptEnabled: false,
        offline: true,
        interception: true,
      });
      expect(r.order.indexOf('setContent')).toBeGreaterThan(Math.max(r.order.indexOf('javascript'), r.order.indexOf('offline'), r.order.indexOf('on:request')));
      expect(r.launchArgs).not.toContain('--no-sandbox');
      expect(r.launchArgs).not.toContain('--disable-setuid-sandbox');
    } finally {
      chromium.restore();
    }
  });

  it('[TC-SEC-PDF-003] the interception handler aborts metadata, loopback, private-network, file:, data: and websocket requests and lets only the inline document load', async () => {
    const { token } = await createUserWithToken({ label: 'pdf-requests' });
    const id = await runCompletedInterview(token, 1);
    const chromium = recordingChromium();
    try {
      expect((await api().get(`/api/v1/interview/report/${id}/pdf`).set(authHeader(token))).status).toBe(200);
      const blocked = [
        'http://169.254.169.254/latest/meta-data/iam/security-credentials/',
        'http://[fd00:ec2::254]/latest/meta-data/',
        'http://127.0.0.1:5000/api/v1/admin/users',
        'http://localhost:27017/',
        'http://10.0.0.5/internal',
        'http://192.168.1.1/',
        'https://attacker.example.com/collect?d=1',
        'file:///etc/passwd',
        'data:text/html,<script>alert(1)</script>',
        'ws://127.0.0.1:9/',
      ];
      for (const url of blocked) expect([url, await decide(chromium.record, url)]).toEqual([url, 'abort']);
      expect(await decide(chromium.record, 'about:blank')).toBe('continue');
    } finally {
      chromium.restore();
    }
  });

  it('[TC-SEC-PDF-004] another user cannot export someone else\'s report PDF (404, Chromium never launched)', async () => {
    const owner = await createUserWithToken({ label: 'pdf-owner' });
    const other = await createUserWithToken({ label: 'pdf-other' });
    const id = await runCompletedInterview(owner.token, 1);
    const chromium = recordingChromium();
    try {
      const res = await api().get(`/api/v1/interview/report/${id}/pdf`).set(authHeader(other.token));
      expect(res.status).toBe(404);
      expect(chromium.record.order).toEqual([]);
    } finally {
      chromium.restore();
    }
  });
});

describe('QA-BL-142 report branding', () => {
  it('[TC-SEC-PDF-008] the practice report PDF carries EnterSkill branding, not the retired product name or AI vendor', async () => {
    const { token } = await createUserWithToken({ label: 'pdf-brand' });
    const start = await startHttp(token, { ...START_BODY, totalQuestions: 1 });
    expect(start.status).toBe(201);
    const id = start.body.data.interview.id as string;
    expect((await answerHttp(token, { interviewId: id, answer: 'A plain answer', questionNumber: 1 })).status).toBe(200);

    const chromium = recordingChromium();
    try {
      const res = await api().get(`/api/v1/interview/report/${id}/pdf`).set(authHeader(token));
      expect(res.status).toBe(200);
      const footer = chromium.record.html.split('<div class="footer">')[1] ?? '';
      expect(footer).toContain('EnterSkill');
      expect(chromium.record.html).not.toMatch(/AI Interview Coach|OpenAI/);
    } finally {
      chromium.restore();
    }
  });
});

describe('QA-BL-049 shared rendering rules', () => {
  it('[TC-SEC-PDF-005] escapeHtml neutralises every HTML-significant character and renders null/undefined as empty', () => {
    expect(escapeHtml(`<a href="x" onclick='y'>&</a>`)).toBe('&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
    expect(escapeHtml(undefined)).toBe('');
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(42)).toBe('42');
  });

  it('[TC-SEC-PDF-006] the sandbox is disabled only by the explicit opt-out, and the opt-out is logged', () => {
    expect(chromiumLaunchArgs({})).toEqual([]);
    expect(chromiumLaunchArgs({ PDF_CHROMIUM_DISABLE_SANDBOX: 'false' })).toEqual([]);
    expect(chromiumLaunchArgs({ PDF_CHROMIUM_DISABLE_SANDBOX: '1' })).toEqual([]);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect(chromiumLaunchArgs({ PDF_CHROMIUM_DISABLE_SANDBOX: 'true' })).toEqual(['--no-sandbox', '--disable-setuid-sandbox']);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Chromium sandbox disabled'));
    } finally {
      warn.mockRestore();
    }
    expect(isAllowedPdfRequest('about:blank')).toBe(true);
    expect(isAllowedPdfRequest('about:blank#x')).toBe(false);
  });

  it('[TC-SEC-PDF-007] the hiring report PDF escapes AI/recruiter text and never prints non-numeric score input', async () => {
    const chromium = recordingChromium();
    try {
      await new PDFService().generateHiringReportPDF({
        overallScore: '<b>9</b>' as unknown as number,
        averageRubricScore: 4,
        competencyCoveragePercent: Number.NaN,
        executiveSummary: PAYLOAD,
        competencySummary: [{ competencyName: PAYLOAD, importance: 'high', score: '<i>3</i>' as unknown as number, evidenceStatus: 'strong', summary: PAYLOAD }],
        demonstratedStrengths: [PAYLOAD],
        evidenceGaps: [],
        followUpPriorities: [],
        interviewerNotes: [PAYLOAD],
        createdAt: new Date('2026-12-22T10:00:00Z'),
      });
      const html = chromium.record.html;
      for (const raw of ['<script>', '<img src=', '<iframe', '<b>9</b>', '<i>3</i>', 'NaN%']) expect(html).not.toContain(raw);
      expect(html).toContain('<div class="value">0/100</div>');
      expect(html).toContain('<div class="value">4/5</div>');
      expect(html).toContain('<div class="value">0%</div>');
      expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${PDF_CONTENT_SECURITY_POLICY}">`);
      expect(chromium.record.javaScriptEnabled).toBe(false);
    } finally {
      chromium.restore();
    }
  });
});
