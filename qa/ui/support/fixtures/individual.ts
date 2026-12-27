/**
 * QA Phase 4 (workstream A): deterministic fake-API fixtures for the individual-user screens
 * (dashboard, setup, history, report, pricing, account, credits, billing, receipt, profile, settings).
 *
 * Data shapes mirror the Vitest fixtures in frontend/src/__tests__/ws2/helpers.ts and ws3/helpers.ts
 * (copied, not imported: those modules import vitest). Every date is fixed, before FIXED_NOW.
 */
import { http, delay, type HttpHandler } from '../msw';
import type { App } from '../test';
import { API, ok, fail, USERS } from '../../../../frontend/src/test/fakeBackend';
import type { InterviewHistoryItem, InterviewReport, EvaluationResult } from '../../../../frontend/src/api/interviewApi';
import type { CurrentSubscription, SubscriptionPlan, CreditTransaction } from '../../../../frontend/src/api/subscriptionApi';
import type { CreditPack, PaymentOrder, Receipt } from '../../../../frontend/src/api/billingApi';

export const REPORT_ID = '665f1c2a9b1e8a0012345678';
export const ORDER_ID = 'ord-1';

// ---------------------------------------------------------------------------
// Interviews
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

export const HISTORY: InterviewHistoryItem[] = [
  historyItem({ id: REPORT_ID, topic: 'System Design', difficulty: 'advanced', overallScore: 7.1, totalQuestions: 2, answeredQuestions: 2, createdAt: '2026-12-10T10:00:00.000Z', completedAt: '2026-12-10T10:40:00.000Z' }),
  historyItem({ id: 'iv-2', topic: 'Node.js', status: 'in-progress', overallScore: undefined, answeredQuestions: 2, createdAt: '2026-12-08T09:00:00.000Z', completedAt: undefined }),
  historyItem({ id: 'iv-3', topic: 'React', overallScore: 8.4, createdAt: '2026-12-01T10:00:00.000Z', completedAt: '2026-12-01T10:30:00.000Z' }),
  historyItem({ id: 'iv-4', topic: 'Data Structures and Algorithms', difficulty: 'beginner', status: 'completed', overallScore: 5.2, createdAt: '2026-11-25T10:00:00.000Z', completedAt: '2026-11-25T10:30:00.000Z' }),
  historyItem({ id: 'iv-5', topic: 'Behavioural', overallScore: 3.6, createdAt: '2026-11-18T10:00:00.000Z', completedAt: '2026-11-18T10:30:00.000Z' }),
];

export const STATS = { totalInterviews: 5, completedInterviews: 4, averageScore: 6.08, highestScore: 8.4, lastInterviewScore: 7.1 };
export const EMPTY_STATS = { totalInterviews: 0, completedInterviews: 0, averageScore: 0, highestScore: 0, lastInterviewScore: 0 };

const evaluation = (overrides: Partial<EvaluationResult> = {}): EvaluationResult => ({
  overallScore: 7,
  strengths: ['Clear structure'],
  weaknesses: ['Few examples'],
  suggestions: ['Quantify impact'],
  missingPoints: [],
  ...overrides,
});

export const report = (): InterviewReport => ({
  interview: {
    id: REPORT_ID,
    topic: 'System Design',
    difficulty: 'advanced',
    experienceYears: 4,
    status: 'evaluated',
    createdAt: '2026-12-10T10:00:00.000Z',
    completedAt: '2026-12-10T10:40:00.000Z',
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
          { expectedPoint: 'Hashing strategy', status: 'covered', candidateEvidence: 'hash the URL', evaluatorReason: 'Mentioned', improvementPoint: 'Discuss collisions' },
          { expectedPoint: 'Storage choice', status: 'missing', candidateEvidence: '', evaluatorReason: 'Not mentioned', improvementPoint: 'Compare SQL and KV stores' },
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
    generatedAt: '2026-12-10T10:41:00.000Z',
  },
  statistics: { averageScore: 7.1, completionRate: 100, totalDuration: 156, strengthsCount: 2, weaknessesCount: 2 },
  aiCost: null,
});

const page = (items: InterviewHistoryItem[], limit = 10) => ({ interviews: items, pagination: { page: 1, limit, total: items.length, pages: items.length ? 1 : 0 } });

// ---------------------------------------------------------------------------
// Subscription and billing
// ---------------------------------------------------------------------------

export const PLANS: SubscriptionPlan[] = [
  { code: 'FREE', name: 'Free', description: 'Start practicing', priceInrPaise: 0, priceInr: 0, billingInterval: 'none', includedInterviews: 1, features: ['1 practice interview', 'Basic feedback'] },
  { code: 'PRO', name: 'Pro', description: 'For regular practice', priceInrPaise: 49900, priceInr: 499, billingInterval: 'month', includedInterviews: 10, features: ['10 interviews / month', 'Detailed reports'] },
  { code: 'PREMIUM', name: 'Premium', description: 'Unlimited preparation', priceInrPaise: 149900, priceInr: 1499, billingInterval: 'month', includedInterviews: 40, features: ['40 interviews / month', 'Coding assessments'] },
];

export const PACKS: CreditPack[] = [
  { code: 'PACK_5', name: 'Starter Pack', description: 'Five extra interviews', credits: 5, priceInrPaise: 19900, priceInr: 199 },
  { code: 'PACK_1', name: 'Single Credit', description: 'One interview', credits: 1, priceInrPaise: 4900, priceInr: 49 },
];

export const subscription = (overrides: Partial<CurrentSubscription> = {}): CurrentSubscription => ({
  status: 'active',
  currentPeriodStart: '2026-12-01T00:00:00.000Z',
  currentPeriodEnd: '2026-12-31T12:00:00.000Z',
  startedAt: '2026-11-01T12:00:00.000Z',
  cancelAtPeriodEnd: false,
  autoRenew: true,
  source: 'payment',
  ...overrides,
});

export const TRANSACTIONS: CreditTransaction[] = [
  { type: 'CONSUME', amount: -1, balanceAfter: 8, description: 'System Design interview', createdAt: '2026-12-10T10:00:00.000Z' },
  { type: 'CONSUME', amount: -1, balanceAfter: 9, description: 'Node.js interview', createdAt: '2026-12-08T09:00:00.000Z' },
  { type: 'PACK_GRANT', amount: 5, balanceAfter: 10, description: 'Starter Pack', createdAt: '2026-12-05T12:00:00.000Z' },
  { type: 'REFUND', amount: 1, balanceAfter: 5, description: 'Interview could not start', createdAt: '2026-12-03T12:00:00.000Z' },
  { type: 'PLAN_GRANT', amount: 10, balanceAfter: 4, description: 'Pro plan credits', createdAt: '2026-12-01T12:00:00.000Z' },
];

export const order = (overrides: Partial<PaymentOrder> = {}): PaymentOrder => ({
  id: ORDER_ID,
  purchaseType: 'subscription',
  planCode: 'PRO',
  planName: 'Pro', // QA-5: QA-BL-238 API shape (catalog display name)
  amountPaise: 49900,
  currency: 'INR',
  status: 'paid',
  receiptReference: 'rcpt_ord_1',
  providerPaymentId: 'pay_QA1',
  paidAt: '2026-12-02T12:00:00.000Z',
  createdAt: '2026-12-02T12:00:00.000Z',
  ...overrides,
});

export const ORDERS: PaymentOrder[] = [
  order(),
  order({ id: 'ord-2', purchaseType: 'credit_pack', planCode: undefined, creditPackCode: 'PACK_5', amountPaise: 19900, receiptReference: 'rcpt_ord_2', paidAt: '2026-12-05T12:00:00.000Z', createdAt: '2026-12-05T12:00:00.000Z' }),
  order({ id: 'ord-3', status: 'failed', providerPaymentId: undefined, paidAt: undefined, failureMessage: 'Payment was declined', receiptReference: 'rcpt_ord_3', createdAt: '2026-12-04T12:00:00.000Z' }),
  order({ id: 'ord-4', purchaseType: 'credit_pack', planCode: undefined, creditPackCode: 'PACK_1', amountPaise: 4900, status: 'refunded', receiptReference: 'rcpt_ord_4', refundedAt: '2026-12-07T12:00:00.000Z', createdAt: '2026-12-06T12:00:00.000Z' }),
];

export const RECEIPT: Receipt = {
  documentLabel: 'Payment Receipt',
  gstConfigured: false,
  merchant: { name: 'EnterSkill' },
  receiptNumber: 'RCPT-2026-0001',
  paymentDate: '2026-12-02T12:00:00.000Z',
  customer: { name: 'Indu Individual', email: 'individual@qa.example.com' },
  purchase: { type: 'subscription', planCode: 'PRO', planName: 'Pro' },
  amountPaise: 49900,
  currency: 'INR',
  paymentReference: 'pay_QA1',
  paymentStatus: 'paid',
};

const planByCode = (code: string) => PLANS.find((p) => p.code === code)!;

// ---------------------------------------------------------------------------
// Handler sets
// ---------------------------------------------------------------------------

export interface AccountOptions {
  plan?: string;
  balance?: number;
  sub?: Partial<CurrentSubscription>;
  transactions?: CreditTransaction[];
}

export const accountHandlers = (o: AccountOptions = {}) => {
  const balance = o.balance ?? 8;
  return [
    http.get(`${API}/subscription/plans`, () => ok(PLANS)),
    http.get(`${API}/subscription/me`, () =>
      ok({ plan: planByCode(o.plan ?? 'PRO'), subscription: subscription(o.sub), credits: { balance } })
    ),
    http.get(`${API}/subscription/credits`, () => ok({ balance, recentTransactions: o.transactions ?? TRANSACTIONS })),
    http.get(`${API}/billing/credit-packs`, () => ok(PACKS)),
  ];
};

export interface DashboardOptions {
  interviews?: InterviewHistoryItem[];
  stats?: typeof STATS;
}

export const interviewHandlers = (o: DashboardOptions = {}) => [
  http.get(`${API}/interview/history`, ({ request }) => {
    const limit = Number(new URL(request.url).searchParams.get('limit') || 10);
    return ok(page((o.interviews ?? HISTORY).slice(0, limit), limit));
  }),
  http.get(`${API}/interview/stats`, () => ok({ stats: o.stats ?? STATS })),
  http.get(`${API}/interview/report/:id`, () => ok({ report: report() })),
];

/** Everything an individual user's pages read, with realistic data. */
export const individualHandlers = (o: DashboardOptions & AccountOptions = {}) => [
  ...interviewHandlers(o),
  ...accountHandlers(o),
  http.get(`${API}/subscription/credits/history`, () => ok({ transactions: TRANSACTIONS, page: 1, limit: 20, total: TRANSACTIONS.length })),
  http.get(`${API}/billing/orders`, () => ok({ orders: ORDERS, page: 1, limit: 20, total: ORDERS.length })),
  http.get(`${API}/billing/orders/:id/receipt`, () => ok(RECEIPT)),
  ...privacyHandlers(),
];

export const privacyHandlers = () => [
  http.get(`${API}/privacy/consent`, () =>
    ok({
      consents: [
        { consentType: 'terms', version: '1.0', accepted: true, acceptedAt: '2026-11-01T12:00:00.000Z', source: 'registration' },
        { consentType: 'privacy_policy', version: '1.0', accepted: true, acceptedAt: '2026-11-01T12:00:00.000Z', source: 'registration' },
      ],
    })
  ),
  http.get(`${API}/privacy/export`, () =>
    ok({
      requests: [
        { id: 'exp-1', status: 'completed', requestedAt: '2026-12-02T12:00:00.000Z', completedAt: '2026-12-02T12:05:00.000Z', expiresAt: '2026-12-20T12:05:00.000Z' },
      ],
    })
  ),
];

/** The signed-in user with an unverified email (shows the verification banner). */
export const unverifiedUser = () => http.get(`${API}/auth/me`, () => ok({ ...USERS.individual, isVerified: false }));

/** A GET that never answers (loading state; open the screen with settle: false). */
export const hang = (path: string) => http.get(`${API}${path}`, async () => {
  await delay('infinite');
  return ok({});
});

/** A GET that fails like the backend does. */
export const failing = (path: string, status = 500, message = 'The service is temporarily unavailable. Please try again.') =>
  http.get(`${API}${path}`, () => fail(status, message));

export const emptyHistory = () => interviewHandlers({ interviews: [], stats: EMPTY_STATS });

/**
 * Screen `setup` that installs these handlers above the session defaults. Later arguments win, as with
 * successive server.use() calls: `use(...individualHandlers(), failing('/interview/history'))`.
 */
export const use = (...handlers: HttpHandler[]) => (app: App): void => {
  app.api.use(...[...handlers].reverse());
};
