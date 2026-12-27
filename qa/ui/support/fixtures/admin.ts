/**
 * Super Admin fake-API fixtures for the QA Phase 4 browser suite (AdminDashboard and OrganizationsAdminPage).
 *
 * Shapes follow the Vitest fixtures in frontend/src/__tests__/ws3/adminFixtures.ts and
 * OrganizationsAdminPage.test.tsx (that file imports vitest, so the factories are mirrored here, not imported).
 * Every value is fixed, so screenshots are deterministic.
 */
import { http, delay, type HttpHandler } from '../msw';
import { API, ok, fail } from '../../../../frontend/src/test/fakeBackend';

const T = '2026-12-01T12:00:00.000Z';

const NAMES = ['Aarav Sharma', 'Diya Patel', 'Kabir Mehta', 'Meera Iyer', 'Rohan Gupta', 'Sara Khan', 'Vikram Rao', 'Zoya Ali'];

export const adminUser = (i: number, overrides: Record<string, unknown> = {}) => ({
  _id: `u${i}`,
  name: NAMES[(i - 1) % NAMES.length],
  email: `user${i}@qa.example.com`,
  role: 'user' as const,
  isActive: true,
  createdAt: '2026-11-01T12:00:00.000Z',
  ...overrides,
});

export const adminInterview = (i: number, overrides: Record<string, unknown> = {}) => ({
  id: `int-${i}`,
  topic: ['React', 'System Design', 'Node.js', 'SQL'][(i - 1) % 4],
  difficulty: ['easy', 'medium', 'hard'][(i - 1) % 3],
  status: 'evaluated',
  totalQuestions: 5,
  overallScore: 7.456,
  userName: NAMES[(i - 1) % NAMES.length],
  userEmail: `user${i}@qa.example.com`,
  createdAt: T,
  ...overrides,
});

export const adminOrder = (i: number, overrides: Record<string, unknown> = {}) => ({
  id: `po-${i}`,
  userId: `u${i}`,
  userEmail: `user${i}@qa.example.com`,
  purchaseType: 'subscription',
  planCode: 'PRO',
  amountPaise: 49900,
  currency: 'INR',
  status: 'paid',
  providerOrderId: `order_QA${1000 + i}`,
  createdAt: '2026-12-02T12:00:00.000Z',
  ...overrides,
});

export const adminJob = (i: number, overrides: Record<string, unknown> = {}) => ({
  id: `job-${i}`,
  jobType: 'email.send',
  status: 'dead_letter',
  attemptCount: 5,
  maxAttempts: 5,
  nextAttemptAt: '2026-12-02T12:00:00.000Z',
  failureCode: 'PROVIDER_TIMEOUT',
  manualRetryCount: 0,
  createdAt: '2026-12-02T12:00:00.000Z',
  ...overrides,
});

export const adminDelivery = (i: number, overrides: Record<string, unknown> = {}) => ({
  id: `del-${i}`,
  recipientMasked: `u***${i}@qa.example.com`,
  templateCode: 'auth.verify_email',
  status: 'failed',
  provider: 'resend',
  subjectSnapshot: `Verify your email`,
  attemptCount: 2,
  maxAttempts: 5,
  failureCode: 'BOUNCE',
  failureMessage: 'Mailbox does not exist',
  relatedEntityType: 'user',
  relatedEntityId: `u${i}`,
  createdAt: '2026-12-02T12:00:00.000Z',
  ...overrides,
});

export const DASHBOARD = {
  stats: { totalUsers: 120, activeUsers: 95, totalInterviews: 640, completedInterviews: 500, evaluatedInterviews: 480, averageScore: 6.789 },
  topicStats: [
    { topic: 'React', count: 42 },
    { topic: 'System Design', count: 17 },
    { topic: 'Node.js', count: 9 },
  ],
  recentInterviews: [adminInterview(1, { status: 'in-progress' }), adminInterview(2), adminInterview(3, { status: 'completed' })],
};

export const USERS_LIST = [
  adminUser(1),
  adminUser(2, { role: 'admin' }),
  adminUser(3, { isActive: false }),
  adminUser(4),
  adminUser(5),
  adminUser(6),
];

/** A list endpoint answering `{ [key]: items, ... }` in the tab's own total shape. */
const list = (path: string, key: string, items: unknown[], shape: 'pagination' | 'flat') =>
  http.get(`${API}${path}`, () =>
    ok(
      shape === 'pagination'
        ? { [key]: items, pagination: { page: 1, limit: 10, total: items.length, pages: Math.max(1, Math.ceil(items.length / 10)) } }
        : { [key]: items, page: 1, limit: 10, total: items.length }
    )
  );

/** QA-5 (QA-BL-141): GET /admin/users/:userId/credits — balance and ledger for the credit-adjustment dialog. */
export const userCreditsHandler = (): HttpHandler =>
  http.get(`${API}/admin/users/:userId/credits`, () =>
    ok({
      balance: 3,
      page: 1,
      limit: 10,
      total: 2,
      transactions: [
        {
          type: 'ADMIN_ADJUSTMENT',
          amount: -2,
          balanceAfter: 3,
          description: 'Correction for ticket QA-77',
          referenceType: 'admin',
          createdAt: '2026-12-10T10:00:00.000Z',
          actor: { id: 'admin-1', name: 'Priya Admin', email: 'priya.admin@qa.example.com' },
        },
        { type: 'PLAN_GRANT', amount: 5, balanceAfter: 5, description: 'Pro plan credits', referenceType: 'subscription', createdAt: T, actor: null },
      ],
    })
  );

/** QA-5 (QA-BL-297): GET /admin/organizations/:id/interview-credits with the acting Super Admin per row (QA-BL-295). */
export const organizationCreditsHandler = (): HttpHandler =>
  http.get(`${API}/admin/organizations/:id/interview-credits`, () =>
    ok({
      balance: 120,
      page: 1,
      limit: 10,
      total: 2,
      transactions: [
        {
          type: 'ADMIN_ADJUSTMENT',
          amount: 20,
          balanceAfter: 120,
          description: 'Pilot cohort allowance',
          referenceType: 'admin',
          createdAt: '2026-12-10T10:00:00.000Z',
          actor: { id: 'admin-1', name: 'Priya Admin', email: 'priya.admin@qa.example.com' },
        },
        { type: 'GRANT', amount: 100, balanceAfter: 100, description: 'Contract CTR-101 allowance', referenceType: 'contract', createdAt: T, actor: null },
      ],
    })
  );

/** Every AdminDashboard endpoint with representative data. */
export const adminDashboardHandlers = (): HttpHandler[] => [
  http.get(`${API}/admin/dashboard`, () => ok(DASHBOARD)),
  list('/admin/users', 'users', USERS_LIST, 'pagination'),
  list('/admin/interviews', 'interviews', [adminInterview(1), adminInterview(2, { status: 'in-progress', overallScore: 0 }), adminInterview(3), adminInterview(4)], 'pagination'),
  http.get(`${API}/admin/analytics`, () =>
    ok({
      interviewTrend: [
        { _id: '2026-12-01', count: 4 },
        { _id: '2026-12-02', count: 7 },
        { _id: '2026-12-03', count: 5 },
        { _id: '2026-12-04', count: 9 },
        { _id: '2026-12-05', count: 6 },
      ],
      scoresByDifficulty: [
        { _id: 'easy', averageScore: 7.2 },
        { _id: 'medium', averageScore: 6.4 },
        { _id: 'hard', averageScore: 5.1 },
      ],
    })
  ),
  list(
    '/admin/payment-orders',
    'orders',
    [
      adminOrder(1),
      adminOrder(2, { status: 'created', planCode: undefined, purchaseType: 'credit_pack', creditPackCode: 'CREDITS_10', amountPaise: 19900 }),
      adminOrder(3, { status: 'failed', failureCode: 'PAYMENT_DECLINED' }),
      adminOrder(4, { status: 'refunded', refundedAt: '2026-12-05T12:00:00.000Z', refundedAmountPaise: 49900 }),
    ],
    'flat'
  ),
  list('/admin/operational-jobs', 'jobs', [adminJob(1), adminJob(2, { status: 'pending', jobType: 'billing.reconcile', attemptCount: 1, failureCode: undefined }), adminJob(3, { status: 'completed', attemptCount: 1, failureCode: undefined })], 'flat'),
  list(
    '/admin/privacy-audit',
    'entries',
    [
      { action: 'account_deletion', actorUserId: 'u-admin', subjectUserId: 'u9', status: 'completed', requestedAt: T, completedAt: '2026-12-01T12:05:00.000Z' },
      { action: 'data_export', subjectUserId: 'u4', status: 'pending', requestedAt: '2026-12-02T12:00:00.000Z' },
    ],
    'flat'
  ),
  list('/admin/email-deliveries', 'deliveries', [adminDelivery(1), adminDelivery(2, { status: 'delivered', failureCode: undefined, failureMessage: undefined, templateCode: 'billing.receipt', subjectSnapshot: 'Your EnterSkill receipt' }), adminDelivery(3, { status: 'queued', failureCode: undefined, failureMessage: undefined })], 'flat'),
  http.get(`${API}/admin/storage/orphan-scan`, () =>
    ok({
      providerAvailable: true,
      sampledResumes: 25,
      sampledKnowledgeDocuments: 8,
      orphanedMetadata: [{ collection: 'resumes', id: 'res-1', objectKey: 'resumes/org-1/res-1.pdf' }],
    })
  ),
];

/** A handler that never answers (loading state). */
export const hang = (method: 'get' | 'post', path: string): HttpHandler =>
  http[method](`${API}${path}`, async () => {
    await delay('infinite');
    return ok({});
  });

export const failing = (path: string, status: number, message: string): HttpHandler => http.get(`${API}${path}`, () => fail(status, message));

export const emptyList = (path: string, key: string, shape: 'pagination' | 'flat' = 'flat'): HttpHandler => list(path, key, [], shape);

// ---------------------------------------------------------------------------
// Organizations (Super Admin provisioning)
// ---------------------------------------------------------------------------

const ORG_NAMES = ['Sunrise Institute', 'Acme Hiring', 'Northwind Academy', 'Globex Talent', 'Lakeside College'];

export const orgRow = (i: number, overrides: Record<string, unknown> = {}) => ({
  id: `org-${i}`,
  name: ORG_NAMES[(i - 1) % ORG_NAMES.length],
  slug: ORG_NAMES[(i - 1) % ORG_NAMES.length].toLowerCase().replace(/\s+/g, '-'),
  type: i % 2 ? 'institute' : 'company',
  status: 'active',
  owner: { id: `owner-${i}`, name: `Owner ${i}`, email: `owner${i}@qa.example.com` },
  createdAt: T,
  ...overrides,
});

export const orgDetail = (i: number, overrides: Record<string, unknown> = {}) => ({
  ...orgRow(i),
  description: 'Campus placement training programme.',
  website: 'https://sunrise.qa.example.com',
  ownerInvitation: { id: `inv-${i}`, status: 'pending', email: `owner${i}@qa.example.com`, expiresAt: '2026-12-30T12:00:00.000Z' },
  subscription: { planCode: 'INSTITUTE_STARTER', status: 'active', currentPeriodEnd: '2027-01-01T00:00:00.000Z' },
  ...overrides,
});

export const contract = (i: number, overrides: Record<string, unknown> = {}) => ({
  id: `c-${i}`,
  organizationId: 'org-1',
  contractCode: `CTR-${100 + i}`,
  status: 'draft',
  startDate: '2027-01-01T00:00:00.000Z',
  endDate: '2027-12-31T00:00:00.000Z',
  billingModel: 'annual',
  planCode: 'INSTITUTE_STARTER',
  contractValueInrPaise: 12000000,
  creditAllowance: 500,
  createdAt: T,
  ...overrides,
});

export const manualPayment = (i: number, overrides: Record<string, unknown> = {}) => ({
  id: `mp-${i}`,
  organizationId: 'org-1',
  method: 'bank_transfer',
  amountPaise: 2500050,
  currency: 'INR',
  referenceNote: `UTR 99887${i}`,
  paymentDate: '2026-12-10T00:00:00.000Z',
  source: 'admin',
  createdAt: '2026-12-10T00:00:00.000Z',
  ...overrides,
});

export const ORGS = [orgRow(1), orgRow(2), orgRow(3, { status: 'suspended' }), orgRow(4), orgRow(5, { status: 'archived' })];

export const organizationsAdminHandlers = (orgs = ORGS): HttpHandler[] => [
  http.get(`${API}/admin/organizations`, () =>
    ok({ organizations: orgs, pagination: { page: 1, limit: 10, total: orgs.length, pages: Math.max(1, Math.ceil(orgs.length / 10)) } })
  ),
  http.get(`${API}/admin/organizations/:id`, ({ params }) => {
    const i = Number(String(params.id).replace('org-', ''));
    return i ? ok(orgDetail(i, { ...orgs.find((o) => o.id === params.id) })) : fail(404, 'Organization not found');
  }),
  http.get(`${API}/admin/organizations/:id/contracts`, () =>
    ok({ contracts: [contract(1, { status: 'active', activatedAt: T }), contract(2)], total: 2 })
  ),
  http.get(`${API}/admin/organizations/:id/manual-payments`, () =>
    ok({ payments: [manualPayment(1), manualPayment(2, { method: 'invoice', amountPaise: 4999999, referenceNote: 'INV-2026-77' })], total: 2 })
  ),
];
