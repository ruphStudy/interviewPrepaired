/**
 * Shared fixtures for the B2C practice-interview API suites (QA Phase 2, group C).
 *
 * - `startInterviewAI()` starts THIS file's own loopback OpenAI mock and points
 *   OPENAI_BASE_URL at it. The backend builds its OpenAI client lazily (the
 *   OpenAIService singleton is created on the first AI call, after beforeAll),
 *   so the client picks up this URL; `assertMockIsUsed()` proves it.
 * - Fixtures answer each interview prompt family with deterministic JSON, so
 *   question text, evaluation scores and the final report are known in advance.
 * - Credits are granted through the real InterviewCreditService (ledger + balance),
 *   exactly as an admin adjustment would.
 */
import http from 'http';
import { AddressInfo } from 'net';
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader } from '../helpers/factories';
import Interview, { IInterview } from '../../../src/models/interview.model';
import { CreditLedgerType, InterviewCreditLedger } from '../../../src/models/InterviewCreditLedger.model';
import { interviewCreditService } from '../../../src/services/InterviewCreditService';
import { userSubscriptionService } from '../../../src/services/UserSubscriptionService';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { startOpenAIMock } = require('../../../../qa/mocks/openai-server');

export interface MockCall {
  method: string;
  path: string;
  body: { messages?: Array<{ content?: string }> } | null;
}

export interface MockFixture {
  match?: RegExp | string;
  path?: string;
  status?: number;
  error?: string;
  content?: string | ((body: unknown) => string);
}

export interface OpenAIMock {
  baseURL: string;
  calls: MockCall[];
  addFixture(f: MockFixture): void;
  clearFixtures(): void;
  reset(): void;
  close(): Promise<void>;
}

/** Prompt-family markers, taken from the real prompts in OpenAIService / InterviewMemoryService / CoverageTrackerService. */
export const PROMPT = {
  blueprint: /You are an expert interview designer/,
  question: /You are a PROFESSIONAL INTERVIEWER/,
  evaluation: /You are an EXPERT EVALUATOR/,
  finalReport: /You are an EXPERT CAREER COACH/,
  modelAnswer: /You are generating the ideal answer/,
  memory: /Extract key facts from this answer/,
  coverage: /track competency coverage/,
} as const;

/** At least 50 characters: the Interview schema rejects a shorter finalReport.summary. */
export const FINAL_SUMMARY = 'QA deterministic final summary covering every answered question in detail.';

export const COMPETENCIES = ['QA Async Programming', 'QA API Design', 'QA Data Modelling', 'QA Debugging Practice'];

/** Ten clearly different questions, so the decision engine's near-duplicate guard never rejects one. */
export const QUESTION_BANK = [
  'How does the Node.js event loop schedule timers versus I/O callbacks?',
  'Describe how you would design idempotent REST endpoints for payments.',
  'Which indexing strategy would you choose for a heavily filtered MongoDB collection, and why?',
  'Walk me through debugging a memory leak in a long-running service.',
  'Explain backpressure when piping readable streams into slow writers.',
  'How would you version a public HTTP API without breaking older clients?',
  'Compare embedding versus referencing documents for an order history model.',
  'What steps would you take to reproduce an intermittent race condition?',
  'How do worker threads differ from the cluster module for CPU-bound jobs?',
  'Explain how you would paginate a large result set consistently under concurrent writes.',
];

export interface AIScript {
  mock: OpenAIMock;
  /** Evaluation scores handed out in order; when empty, `defaultScore` is used. */
  scores: number[];
  defaultScore: number;
  questionsServed: number;
  /** Count of chat-completion calls whose prompt matched `re`. */
  callsMatching(re: RegExp): number;
  /** Re-installs the standard fixtures (after a test added failure fixtures in front of them). */
  installStandardFixtures(): void;
  /** Put a one-off fixture IN FRONT of the standard ones (first match wins in the mock). */
  override(f: MockFixture): void;
  /** Hold matching requests for `ms` before they reach the mock (loopback proxy), to open deterministic race windows. */
  delays: Array<{ match: RegExp; ms: number }>;
}

const promptText = (call: MockCall): string => (call.body?.messages ?? []).map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');

let previousBase: string | undefined;
let proxy: http.Server | undefined;

/** Loopback-only pass-through in front of the mock that can delay selected prompts. */
async function startDelayProxy(target: string, delays: AIScript['delays']): Promise<string> {
  const targetUrl = new URL(target);
  proxy = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const text = raw.toString('utf8');
      const wait = delays.filter((d) => d.match.test(text)).reduce((m, d) => Math.max(m, d.ms), 0);
      setTimeout(() => {
        const upstream = http.request(
          { host: '127.0.0.1', port: targetUrl.port, method: req.method, path: req.url, headers: { ...req.headers, host: `127.0.0.1:${targetUrl.port}` } },
          (up) => {
            res.writeHead(up.statusCode ?? 502, up.headers);
            up.pipe(res);
          }
        );
        upstream.on('error', () => {
          res.writeHead(502);
          res.end();
        });
        upstream.end(raw);
      }, wait);
    });
  });
  await new Promise<void>((resolve) => proxy!.listen(0, '127.0.0.1', resolve));
  const port = (proxy.address() as AddressInfo).port;
  return `http://127.0.0.1:${port}/v1`;
}

export async function startInterviewAI(): Promise<AIScript> {
  const mock: OpenAIMock = await startOpenAIMock({ port: 0 });
  const delays: AIScript['delays'] = [];
  previousBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL = await startDelayProxy(mock.baseURL, delays);

  const script: AIScript = {
    mock,
    delays,
    scores: [],
    defaultScore: 7,
    questionsServed: 0,
    callsMatching: (re: RegExp) => mock.calls.filter((c) => c.path === '/v1/chat/completions' && re.test(promptText(c))).length,
    installStandardFixtures: () => {
      mock.clearFixtures();
      for (const f of standardFixtures(script)) mock.addFixture(f);
    },
    override: (f: MockFixture) => {
      const rest = standardFixtures(script);
      mock.clearFixtures();
      mock.addFixture(f);
      for (const r of rest) mock.addFixture(r);
    },
  };
  script.installStandardFixtures();
  return script;
}

export async function stopInterviewAI(script: AIScript | undefined): Promise<void> {
  process.env.OPENAI_BASE_URL = previousBase;
  if (proxy) {
    proxy.closeAllConnections();
    await new Promise<void>((resolve) => proxy!.close(() => resolve()));
  }
  if (script) await script.mock.close();
}

function standardFixtures(script: AIScript): MockFixture[] {
  return [
    {
      match: PROMPT.blueprint,
      content: JSON.stringify({
        competencies: COMPETENCIES.map((name) => ({ name, description: `Ability to demonstrate ${name} in realistic engineering work.`, weight: 25 })),
        evaluationRules: 'Score evidence of depth, accuracy and clarity.',
        questionStrategy: 'Cover each competency once before probing deeper.',
        reportStrategy: 'Summarise per competency with concrete next steps.',
      }),
    },
    {
      match: PROMPT.question,
      content: () => {
        const text = QUESTION_BANK[script.questionsServed % QUESTION_BANK.length];
        script.questionsServed += 1;
        return JSON.stringify({ question: text, questionType: 'technical-concept', expectedPoints: ['Point A', 'Point B'], followUpTopics: [], suggestedTimeLimit: 120 });
      },
    },
    {
      match: PROMPT.evaluation,
      content: () => {
        const score = script.scores.length ? (script.scores.shift() as number) : script.defaultScore;
        return JSON.stringify({
          dimensions: [
            { name: 'technical', label: 'Technical Knowledge', score, description: 'Depth', evidence: ['QA evidence'], missingEvidence: [] },
            { name: 'communication', label: 'Communication', score, description: 'Clarity', evidence: ['QA evidence'], missingEvidence: [] },
          ],
          overallScore: score,
          strengths: ['QA strength one', 'QA strength two'],
          weaknesses: ['QA weakness one'],
          suggestions: ['QA suggestion one'],
          missingPoints: [],
        });
      },
    },
    {
      match: PROMPT.finalReport,
      content: JSON.stringify({
        // Deliberately NOT the average: the service must ignore the model's arithmetic.
        overallScore: 9.9,
        interviewReadinessScore: 6,
        summary: FINAL_SUMMARY,
        recommendations: ['QA recommendation'],
        strengthsOverview: ['QA strength overview'],
        weaknessesOverview: ['QA weakness overview'],
        suggestedLearningPath: [],
        recommendedNextTopics: [],
        nextSteps: ['QA next step'],
      }),
    },
    { match: PROMPT.modelAnswer, content: JSON.stringify({ answer: 'QA model answer: a complete paragraph explaining the expected approach.' }) },
    {
      match: PROMPT.memory,
      content: JSON.stringify({
        claims: [],
        achievements: ['Cut API latency by 40 percent'],
        experienceDetails: ['Backend engineer for 4 years'],
        numbers: ['Team size: 6 engineers'],
        projects: ['Payments gateway rewrite'],
        leadershipExamples: [],
        certifications: [],
        contradictions: [],
      }),
    },
    {
      match: PROMPT.coverage,
      content: JSON.stringify({ assessedCompetencies: [{ name: COMPETENCIES[0], evidenceFound: ['Explained timers and I/O phases'], coverageIncrease: 50 }] }),
    },
  ];
}

/** Ensures the user's FREE subscription exists (1 starter credit) and optionally tops up with an admin adjustment. Returns the resulting balance. */
export async function giveCredits(userId: string, extra = 0): Promise<number> {
  await userSubscriptionService.getSubscriptionDetails(userId);
  if (extra > 0) {
    await interviewCreditService.addCredits({ userId, amount: extra, type: 'ADMIN_ADJUSTMENT', description: 'QA top-up', idempotencyKey: `qa-topup:${userId}:${new Types.ObjectId().toString()}` });
  }
  return interviewCreditService.getBalance(userId);
}

export const balanceOf = (userId: string): Promise<number> => interviewCreditService.getBalance(userId);

export const ledgerOf = (userId: string, type?: string) =>
  InterviewCreditLedger.find({ userId: new Types.ObjectId(userId), ...(type ? { type: type as CreditLedgerType } : {}) }).sort({ createdAt: 1 }).lean();

export const loadInterview = async (id: string): Promise<IInterview> => {
  const doc = await Interview.findById(id);
  if (!doc) throw new Error(`QA fixture: interview ${id} not found`);
  return doc;
};

export const START_BODY = { topic: 'Node.js', difficulty: 'intermediate', experienceYears: 3, totalQuestions: 2 } as const;

export const startHttp = (token: string, body: Record<string, unknown> = { ...START_BODY }) =>
  api().post('/api/v1/interview/start').set(authHeader(token)).send(body);

export const answerHttp = (token: string, body: Record<string, unknown>) => api().post('/api/v1/interview/answer').set(authHeader(token)).send(body);

/** A long-enough, deterministic answer for question n. */
export const answerText = (n: number): string => `For question ${n} I would explain the trade-offs, give a production example and describe how I measured the outcome.`;

/** Starts a generated interview over HTTP and answers every question; returns the interview id. */
export async function runCompletedInterview(token: string, totalQuestions = 2, extra: Record<string, unknown> = {}): Promise<string> {
  const start = await startHttp(token, { ...START_BODY, totalQuestions, ...extra });
  if (start.status !== 201) throw new Error(`QA fixture: start failed ${start.status} ${JSON.stringify(start.body)}`);
  const id: string = start.body.data.interview.id;
  for (let n = 1; n <= totalQuestions; n++) {
    const res = await answerHttp(token, { interviewId: id, answer: answerText(n), questionNumber: n, duration: 30 + n });
    if (res.status !== 200) throw new Error(`QA fixture: answer ${n} failed ${res.status} ${JSON.stringify(res.body)}`);
  }
  return id;
}

/** Quietens the services' very chatty console.log output (errors and warnings still print). */
export function silenceInfoLogs(): void {
  let spy: jest.SpyInstance | undefined;
  beforeAll(() => {
    spy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });
  afterAll(() => spy?.mockRestore());
}
