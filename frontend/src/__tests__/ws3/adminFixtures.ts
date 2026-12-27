/** Super Admin fake-backend fixtures for AdminDashboard tests (shapes from backend admin.controller responses as read by AdminDashboard.tsx). */
import { http } from 'msw';
import { vi } from 'vitest';
import { API, ok, server } from '../../test/fakeBackend';
import { recorder } from './helpers';

export const adminUser = (i: number, overrides: Record<string, unknown> = {}) => ({
  _id: `u${i}`,
  name: `User ${i}`,
  email: `user${i}@qa.example.com`,
  role: 'user' as const,
  isActive: true,
  createdAt: '2026-11-01T12:00:00.000Z',
  ...overrides,
});

export const adminInterview = (i: number, overrides: Record<string, unknown> = {}) => ({
  id: `int-${i}`,
  topic: `Topic ${i}`,
  difficulty: 'medium',
  status: 'evaluated',
  totalQuestions: 5,
  overallScore: 7.456,
  userName: `User ${i}`,
  userEmail: `user${i}@qa.example.com`,
  createdAt: '2026-12-01T12:00:00.000Z',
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
  subjectSnapshot: `Verify your email ${i}`,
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
  ],
  recentInterviews: [adminInterview(1, { status: 'in-progress' })],
};

/** Paged list endpoint: slices `items` by page/limit from the query; records every request. */
export function pagedList(path: string, key: string, items: unknown[], totalShape: 'pagination' | 'flat' = 'flat') {
  const rec = recorder();
  server.use(
    http.get(`${API}${path}`, async ({ request }) => {
      const c = await rec.record(request);
      const page = Number(c.search.get('page') || 1);
      const limit = Number(c.search.get('limit') || 10);
      const slice = items.slice((page - 1) * limit, page * limit);
      return ok(
        totalShape === 'pagination'
          ? { [key]: slice, pagination: { page, limit, total: items.length, pages: Math.ceil(items.length / limit) } }
          : { [key]: slice, page, limit, total: items.length }
      );
    })
  );
  return rec.calls;
}

/** Stubs window.confirm / window.prompt / window.alert (jsdom does not implement them). Undo with vi.unstubAllGlobals(). */
export function stubDialogs({ confirm = true, prompt = null as string | null } = {}) {
  const confirmFn = vi.fn(() => confirm);
  const promptFn = vi.fn((): string | null => prompt);
  const alertFn = vi.fn();
  vi.stubGlobal('confirm', confirmFn);
  vi.stubGlobal('prompt', promptFn);
  vi.stubGlobal('alert', alertFn);
  return { confirm: confirmFn, prompt: promptFn, alert: alertFn };
}
