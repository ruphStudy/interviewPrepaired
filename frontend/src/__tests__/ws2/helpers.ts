/**
 * WS2 (individual practice) test helpers: realistic fixtures typed with the
 * app's own API types, a controllable fake SpeechRecognition, and a render
 * helper for the interview room that can pass router location state (the
 * way InterviewSetupPage hands a freshly started interview to the screen).
 */
import { http } from 'msw';
import { vi } from 'vitest';
import { API, ok, server } from '../../test/fakeBackend';
import { voiceService } from '../../services/voice.service';
import type {
  InterviewHistoryItem,
  InterviewHistoryPagination,
  InterviewReport,
  InterviewSession,
  StartInterviewResponse,
  SubmitAnswerResponse,
  ClientTelemetryEventPayload,
  EvaluationResult,
} from '../../api/interviewApi';

export const INTERVIEW_ID = '665f1c2a9b1e8a0012345678';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

export const historyItem = (overrides: Partial<InterviewHistoryItem> = {}): InterviewHistoryItem => ({
  id: 'iv-1',
  topic: 'React',
  difficulty: 'intermediate',
  status: 'evaluated',
  overallScore: 7.5,
  totalQuestions: 5,
  answeredQuestions: 5,
  createdAt: '2026-11-20T10:00:00.000Z',
  completedAt: '2026-11-20T10:30:00.000Z',
  ...overrides,
});

export const pagination = (overrides: Partial<InterviewHistoryPagination> = {}): InterviewHistoryPagination => ({
  page: 1,
  limit: 10,
  total: 1,
  pages: 1,
  ...overrides,
});

export interface StatsFixture {
  totalInterviews: number;
  completedInterviews: number;
  averageScore: number;
  highestScore: number;
  lastInterviewScore: number;
}

export const stats = (overrides: Partial<StatsFixture> = {}): StatsFixture => ({
  totalInterviews: 0,
  completedInterviews: 0,
  averageScore: 0,
  highestScore: 0,
  lastInterviewScore: 0,
  ...overrides,
});

export const evaluation = (overrides: Partial<EvaluationResult> = {}): EvaluationResult => ({
  overallScore: 7,
  strengths: ['Clear structure'],
  weaknesses: ['Few examples'],
  suggestions: ['Quantify impact'],
  missingPoints: [],
  ...overrides,
});

export const report = (overrides: Partial<InterviewReport> = {}): InterviewReport => ({
  interview: {
    id: INTERVIEW_ID,
    topic: 'System Design',
    difficulty: 'advanced',
    experienceYears: 4,
    status: 'evaluated',
    createdAt: '2026-11-20T10:00:00.000Z',
    completedAt: '2026-11-20T10:40:00.000Z',
    totalQuestions: 2,
    answeredQuestions: 2,
    interviewLanguage: 'en-IN',
  },
  questions: [
    {
      questionText: 'How would you design a URL shortener?',
      expectedPoints: ['Hashing strategy', 'Storage choice'],
      modelAnswer: 'Use a base62 counter backed by a key-value store.',
      answerText: 'I would hash the URL and store it in Redis.',
      duration: 95,
      evaluation: evaluation({
        overallScore: 8.2,
        dimensions: [
          { name: 'technical', label: 'Technical depth', score: 8, description: '' },
          { name: 'communication', label: 'Communication', score: 7, description: '' },
          { name: 'problemSolving', label: 'Problem solving', score: 9, description: '' },
        ],
        pointComparison: [
          {
            expectedPoint: 'Hashing strategy',
            status: 'covered',
            candidateEvidence: 'hash the URL',
            evaluatorReason: 'Mentioned',
            improvementPoint: 'Discuss collisions',
          },
          {
            expectedPoint: 'Storage choice',
            status: 'missing',
            candidateEvidence: '',
            evaluatorReason: 'Not mentioned',
            improvementPoint: 'Compare SQL and KV stores',
          },
        ],
      }),
    },
    {
      questionText: 'How do you scale reads?',
      answerText: 'Replicas and caching.',
      duration: 61,
      evaluation: evaluation({
        overallScore: 6,
        dimensions: [
          { name: 'technical', label: 'Technical depth', score: 6, description: '' },
          { name: 'communication', label: 'Communication', score: 5, description: '' },
          { name: 'problemSolving', label: 'Problem solving', score: 7, description: '' },
        ],
      }),
    },
  ],
  finalReport: {
    overallScore: 7.1,
    summary: 'Solid fundamentals with room to go deeper on storage.',
    recommendations: ['Practice capacity estimates'],
    strengthsOverview: ['Clear communication'],
    weaknessesOverview: ['Storage trade-offs'],
    nextSteps: ['Read about consistent hashing', 'Do a mock on caching'],
    generatedAt: '2026-11-20T10:41:00.000Z',
  },
  statistics: { averageScore: 7.1, completionRate: 100, totalDuration: 156, strengthsCount: 2, weaknessesCount: 2 },
  aiCost: null,
  ...overrides,
});

export const session = (overrides: Partial<InterviewSession> = {}): InterviewSession => ({
  interviewId: INTERVIEW_ID,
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
  currentQuestion: { questionText: 'Explain the Node.js event loop.', expectedPoints: ['libuv', 'phases'] },
  progress: { answered: 1, total: 3, percentage: 33 },
  ...overrides,
});

export type StartedInterview = StartInterviewResponse['data']['interview'];

export const startedInterview = (overrides: Partial<StartedInterview> = {}): StartedInterview => ({
  id: INTERVIEW_ID,
  topic: 'React',
  difficulty: 'intermediate',
  status: 'created',
  currentQuestion: { questionText: 'What is a React hook?', questionNumber: 1 },
  totalQuestions: 2,
  createdAt: '2026-12-01T10:00:00.000Z',
  interviewLanguage: 'en-IN',
  ...overrides,
});

export const answerResponse = (
  overrides: Omit<Partial<SubmitAnswerResponse['data']>, 'interview'> & { interview?: Partial<SubmitAnswerResponse['data']['interview']> } = {}
): SubmitAnswerResponse['data'] => {
  const { interview, ...rest } = overrides;
  return {
    interview: { id: INTERVIEW_ID, currentQuestion: 2, totalQuestions: 2, status: 'in-progress', isCompleted: false, ...interview },
    evaluation: evaluation(),
    nextQuestion: { question: 'How does useEffect cleanup work?', expectedPoints: ['unmount'], followUpTopics: [] },
    ...rest,
  };
};

// ---------------------------------------------------------------------------
// Telemetry capture (the interview room flushes telemetry on unmount)
// ---------------------------------------------------------------------------

export function captureTelemetry() {
  const batches: ClientTelemetryEventPayload[][] = [];
  server.use(
    http.post(`${API}/interview/:id/client-telemetry`, async ({ request }) => {
      const body = (await request.json()) as { events: ClientTelemetryEventPayload[] };
      batches.push(body.events);
      return ok({ accepted: body.events.length });
    })
  );
  return { batches, events: () => batches.flat() };
}

// ---------------------------------------------------------------------------
// Fake speech recognition (jsdom has none)
// ---------------------------------------------------------------------------

export interface FakeRecognitionResultEvent {
  results: Array<Array<{ transcript: string }>>;
}

export class FakeRecognition {
  static instances: FakeRecognition[] = [];
  static startThrows = false;
  continuous = false;
  interimResults = false;
  lang = '';
  started = false;
  onresult: ((event: FakeRecognitionResultEvent) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  constructor() {
    FakeRecognition.instances.push(this);
  }
  start() {
    if (FakeRecognition.startThrows) throw new Error('InvalidStateError');
    this.started = true;
  }
  stop() {
    this.started = false;
  }
  /** Emits a cumulative transcript, one result per phrase. */
  say(...phrases: string[]) {
    this.onresult?.({ results: phrases.map((p) => [{ transcript: p }]) });
  }
  fail(error: string) {
    this.onerror?.({ error });
  }
}

export function installSpeechRecognition() {
  FakeRecognition.instances = [];
  FakeRecognition.startThrows = false;
  Object.defineProperty(window, 'SpeechRecognition', { configurable: true, writable: true, value: FakeRecognition });
  return {
    latest: () => FakeRecognition.instances[FakeRecognition.instances.length - 1],
    uninstall: () => {
      delete (window as unknown as Record<string, unknown>).SpeechRecognition;
    },
  };
}

export function uninstallSpeechRecognition() {
  delete (window as unknown as Record<string, unknown>).SpeechRecognition;
  delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
}

// ---------------------------------------------------------------------------
// Controllable TTS: hold every utterance until the test releases it
// ---------------------------------------------------------------------------

export function holdSpeech() {
  const pending: Array<{ text: string; lang?: string; options?: { rate?: number; pitch?: number }; end: () => void }> = [];
  const spoken: string[] = [];
  const spy = vi.spyOn(voiceService, 'speak').mockImplementation((text, onEnd, lang, options) => {
    spoken.push(text);
    pending.push({ text, lang, options, end: () => onEnd?.() });
  });
  return {
    spy,
    spoken,
    pending,
    /** Finishes the oldest pending utterance. */
    finishNext: () => {
      const next = pending.shift();
      if (!next) throw new Error('No pending utterance');
      next.end();
      return next.text;
    },
  };
}

/** Records every utterance but finishes it immediately. */
export function instantSpeech() {
  const spoken: Array<{ text: string; lang?: string; options?: { rate?: number; pitch?: number } }> = [];
  const spy = vi.spyOn(voiceService, 'speak').mockImplementation((text, onEnd, lang, options) => {
    spoken.push({ text, lang, options });
    onEnd?.();
  });
  return { spy, spoken, texts: () => spoken.map((s) => s.text) };
}

