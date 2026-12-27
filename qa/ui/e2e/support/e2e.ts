/**
 * QA Phase 5 full-stack E2E fixtures. Import `test` and `expect` from here in every e2e spec.
 *
 * Fixtures:
 *   stack    connection details of this run's isolated stack (frontend, backend, control server, database).
 *   mail     email captured from the real backend (verification codes, reset links, invitations).
 *   rzp      the Razorpay provider stand-in: ledger state, simulated provider failure, signed webhooks.
 *   db       a MongoDB handle on THIS run's in-memory QA database (guarded), for verifying saved state.
 *   api      real HTTP calls to the backend (setup steps and verification only; journeys go through the UI).
 *   page     a normal page whose network is limited to the stack: fonts are served locally, the Razorpay
 *            checkout script is a local stand-in that "pays" through the control server, everything else
 *            outside 127.0.0.1 is aborted and recorded in `blocked` (asserted empty at the end of each test).
 */
import { test as base, expect, type APIRequestContext, type Page, type BrowserContext } from '@playwright/test';
import { MongoClient, ObjectId, type Db } from '../../../../backend/node_modules/mongodb';
import { installLocalFonts } from '../../support/fonts';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const guard = require('../../../safety/guard.js');

export interface StackInfo {
  base: number;
  origin: string;
  apiBase: string;
  backend: string;
  control: string;
  mongoUri: string;
  dbName: string;
  storage: string;
  runDir: string;
}

export function stackInfo(): StackInfo {
  const raw = process.env.QA_E2E_STACK;
  if (!raw) throw new Error('QA_E2E_STACK is not set: run through playwright.e2e.config.ts');
  return JSON.parse(raw);
}

/** Unique, readable synthetic identifiers: every test creates its own accounts and organizations. */
let counter = 0;
export function uid(prefix = 'e2e'): string {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${process.pid.toString(36)}${counter.toString(36)}`.toLowerCase();
}
export const qaEmail = (label: string) => `qa.${label}.${uid('')}@qa.example.com`.replace(/\.\./g, '.');
export const QA_PASSWORD = 'QaE2E#Pass2026!';

// ---------------------------------------------------------------------------------------------
// Control server clients (external providers)
// ---------------------------------------------------------------------------------------------
export interface CapturedEmail {
  to: string;
  subject: string;
  html?: string;
  text?: string;
  capturedAt: string;
  [key: string]: unknown;
}

async function control<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${stackInfo().control}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`control ${method} ${path} -> ${res.status} ${text}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

export const mailbox = {
  list: (to?: string) => control<CapturedEmail[]>('GET', `/emails${to ? `?to=${encodeURIComponent(to)}` : ''}`),
  /** Waits for an email to `to` whose subject matches, sent after `since` (ISO) if given. */
  async waitFor(to: string, subject: RegExp, { since, timeout = 20_000 }: { since?: string; timeout?: number } = {}): Promise<CapturedEmail> {
    const started = Date.now();
    for (;;) {
      const found = (await mailbox.list(to)).filter((m) => subject.test(m.subject) && (!since || m.capturedAt >= since));
      if (found.length) return found[found.length - 1];
      if (Date.now() - started > timeout) {
        const all = await mailbox.list(to);
        throw new Error(`No email to ${to} matching ${subject} within ${timeout} ms. Got: ${all.map((m) => m.subject).join(' | ') || 'none'}`);
      }
      await new Promise((r) => setTimeout(r, 300));
    }
  },
  /** Text body of a captured email (plain text part, or HTML stripped of tags). */
  textOf(m: CapturedEmail): string {
    return String(m.text || String(m.html || '').replace(/<[^>]+>/g, ' ')).replace(/&amp;/g, '&').replace(/\s+/g, ' ');
  },
  /** First link in the email whose URL contains `fragment`. */
  linkIn(m: CapturedEmail, fragment: string | RegExp): string {
    const links = [...String(m.html || m.text || '').matchAll(/https?:\/\/[^\s"'<>]+/g)].map((x) => x[0].replace(/&amp;/g, '&'));
    const hit = links.find((l) => (typeof fragment === 'string' ? l.includes(fragment) : fragment.test(l)));
    if (!hit) throw new Error(`No link matching ${fragment} in email "${m.subject}". Links: ${links.join(' ')}`);
    return hit;
  },
  /** The 6-digit verification code in a verification email. */
  codeIn(m: CapturedEmail): string {
    const match = /verification code:?\s*(\d{6})/i.exec(mailbox.textOf(m)) || /\b(\d{6})\b/.exec(mailbox.textOf(m));
    if (!match) throw new Error(`No 6-digit code in email "${m.subject}"`);
    return match[1];
  },
};

export const razorpay = {
  state: () => control<{ orders: any[]; payments: any[]; refunds: any[]; calls: any[] }>('GET', '/razorpay/state'),
  /** The shopper pays (or fails) in the checkout widget, outside the browser. */
  pay: (orderId: string, outcome: 'success' | 'failed' | 'authorized' = 'success') =>
    control<{ paymentId: string; orderId: string; signature: string }>('POST', '/razorpay/pay', { orderId, outcome }),
  /** The next provider call of this kind fails (simulated outage). */
  failNext: (op: 'createOrder' = 'createOrder') => control('POST', '/razorpay/fail-next', { op }),
  /** Razorpay delivers a signed webhook to the real backend endpoint. */
  webhook: (body: unknown, opts: { badSignature?: boolean; eventId?: string } = {}) =>
    control<{ backendStatus: number; backendBody: string }>('POST', '/razorpay/webhook', { body, ...opts }),
  paymentEvent(event: 'payment.captured' | 'payment.failed' | 'payment.authorized', p: { id: string; orderId: string; amountPaise: number }) {
    return {
      entity: 'event',
      account_id: 'acc_QAE2E',
      event,
      contains: ['payment'],
      payload: {
        payment: {
          entity: {
            id: p.id,
            entity: 'payment',
            amount: p.amountPaise,
            currency: 'INR',
            status: event === 'payment.captured' ? 'captured' : event === 'payment.failed' ? 'failed' : 'authorized',
            order_id: p.orderId,
            error_code: event === 'payment.failed' ? 'BAD_REQUEST_ERROR' : null,
            error_description: event === 'payment.failed' ? 'QA simulated failure' : null,
          },
        },
      },
      created_at: Math.floor(Date.now() / 1000),
    };
  },
  refundEvent(p: { id: string; orderId: string; amountPaise: number; amountRefunded: number; refundId: string; refundAmount?: number }) {
    return {
      entity: 'event',
      account_id: 'acc_QAE2E',
      event: 'refund.processed',
      contains: ['payment', 'refund'],
      payload: {
        payment: { entity: { id: p.id, entity: 'payment', amount: p.amountPaise, currency: 'INR', status: 'captured', order_id: p.orderId, amount_refunded: p.amountRefunded } },
        refund: { entity: { id: p.refundId, entity: 'refund', payment_id: p.id, amount: p.refundAmount ?? p.amountRefunded, currency: 'INR', status: 'processed' } },
      },
      created_at: Math.floor(Date.now() / 1000),
    };
  },
};

export const seed = {
  /** Super Admins are created out of band in production (backend/setup-admin.js); same here. */
  superAdmin: (email: string, password = QA_PASSWORD, name = 'QA E2E Super Admin') => control<{ id: string }>('POST', '/seed/super-admin', { email, password, name }),
};

// ---------------------------------------------------------------------------------------------
// Database (this run's in-memory QA database only)
// ---------------------------------------------------------------------------------------------
let client: MongoClient | null = null;
export async function database(): Promise<Db> {
  const { mongoUri, dbName } = stackInfo();
  const parsed = guard.assertSafeMongoUri(mongoUri);
  if (parsed.hosts.some((h: { port: number }) => h.port === 27017)) throw new Error('[QA SAFETY] E2E database must not be on 27017');
  if (!client) client = await MongoClient.connect(mongoUri, { serverSelectionTimeoutMS: 5000 });
  return client.db(dbName);
}
export { ObjectId };

// ---------------------------------------------------------------------------------------------
// Backend API helpers (setup and verification; user journeys themselves go through the browser)
// ---------------------------------------------------------------------------------------------
export interface Account {
  email: string;
  password: string;
  name: string;
  token: string;
  id: string;
}

export class Api {
  constructor(private readonly request: APIRequestContext) {}

  async call<T = any>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, { token, data, expected }: { token?: string; data?: unknown; expected?: number | number[] } = {}): Promise<{ status: number; body: T }> {
    const res = await this.request.fetch(`${stackInfo().apiBase}${path}`, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(data !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      data: data === undefined ? undefined : JSON.stringify(data),
    });
    const text = await res.text();
    let body: any = text;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      /* non-JSON */
    }
    const want = expected === undefined ? undefined : Array.isArray(expected) ? expected : [expected];
    if (want && !want.includes(res.status())) throw new Error(`${method} ${path} -> ${res.status()} (expected ${want.join('/')}): ${text.slice(0, 500)}`);
    return { status: res.status(), body };
  }

  /** Register through the real endpoint, then verify with the code from the captured email. */
  async registerVerified(label: string, opts: { name?: string; email?: string; password?: string; verify?: boolean } = {}): Promise<Account> {
    const email = opts.email || qaEmail(label);
    const password = opts.password || QA_PASSWORD;
    const name = opts.name || `QA ${label.replace(/[^a-z0-9]+/gi, ' ').trim()} User`;
    const reg = await this.call('POST', '/auth/register', { data: { name, email, password, acceptedTerms: true, acceptedPrivacyPolicy: true }, expected: [200, 201] });
    const token = reg.body.data.token as string;
    const id = String(reg.body.data.user?._id || reg.body.data.user?.id);
    if (opts.verify !== false) {
      const m = await mailbox.waitFor(email, /verify/i);
      await this.call('POST', '/auth/verify-email-code', { token, data: { code: mailbox.codeIn(m) }, expected: 200 });
    }
    return { email, password, name, token, id };
  }

  async login(email: string, password = QA_PASSWORD): Promise<string> {
    const res = await this.call('POST', '/auth/login', { data: { email, password }, expected: 200 });
    return res.body.data.token as string;
  }
}

// ---------------------------------------------------------------------------------------------
// Browser
// ---------------------------------------------------------------------------------------------
/** Local stand-in for https://checkout.razorpay.com/v1/checkout.js (the real widget is an external provider). */
function fakeCheckoutScript(controlUrl: string): string {
  return `(() => {
  const CONTROL = ${JSON.stringify(controlUrl)};
  window.__QA_RZP_OPENED = [];
  window.Razorpay = function (opts) {
    const handlers = {};
    this.on = (ev, cb) => { (handlers[ev] = handlers[ev] || []).push(cb); };
    this.open = () => {
      window.__QA_RZP_OPENED.push({ key: opts.key, order_id: opts.order_id, amount: opts.amount, currency: opts.currency, name: opts.name });
      const outcome = window.__QA_RZP_OUTCOME || 'success';
      if (outcome === 'dismiss') { setTimeout(() => opts.modal && opts.modal.ondismiss && opts.modal.ondismiss(), 0); return; }
      fetch(CONTROL + '/razorpay/pay', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderId: opts.order_id, outcome }) })
        .then((r) => r.json())
        .then((j) => {
          window.__QA_RZP_LAST = j;
          if (outcome === 'failed') {
            (handlers['payment.failed'] || []).forEach((cb) => cb({ error: { code: 'BAD_REQUEST_ERROR', description: 'QA simulated failure', metadata: { order_id: opts.order_id, payment_id: j.paymentId } } }));
            if (opts.modal && opts.modal.ondismiss) opts.modal.ondismiss();
            return;
          }
          if (outcome === 'pending') { if (opts.modal && opts.modal.ondismiss) opts.modal.ondismiss(); return; }
          opts.handler({ razorpay_payment_id: j.paymentId, razorpay_order_id: j.orderId, razorpay_signature: j.signature });
        });
    };
  };
})();`;
}

async function limitNetwork(context: BrowserContext, blocked: string[]) {
  const { control } = stackInfo();
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1' || url.protocol === 'data:' || url.protocol === 'blob:') return route.continue();
    blocked.push(route.request().url());
    return route.abort('blockedbyclient');
  });
  await installLocalFonts(context);
  await context.route('https://checkout.razorpay.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: fakeCheckoutScript(control) })
  );
}

/** Opens the app already signed in with a token obtained through the real API (session handling has its own UI tests). */
export async function signIn(page: Page, token: string, opts: { activeOrganizationId?: string; theme?: 'light' | 'dark' } = {}) {
  await page.addInitScript(
    ([t, org, theme]) => {
      if (sessionStorage.getItem('__qa_e2e_seeded')) return;
      sessionStorage.setItem('__qa_e2e_seeded', '1');
      localStorage.setItem('authToken', t as string);
      if (org) localStorage.setItem('activeOrganizationId', org as string);
      if (theme) localStorage.setItem('theme', theme as string);
    },
    [token, opts.activeOrganizationId || '', opts.theme || ''] as const
  );
}

interface Fixtures {
  stack: StackInfo;
  mail: typeof mailbox;
  rzp: typeof razorpay;
  db: Db;
  api: Api;
  blocked: string[];
  consoleErrors: string[];
}

export const test = base.extend<Fixtures>({
  stack: async ({}, use) => use(stackInfo()),
  mail: async ({}, use) => use(mailbox),
  rzp: async ({}, use) => use(razorpay),
  db: async ({}, use) => use(await database()),
  api: async ({ request }, use) => use(new Api(request)),
  blocked: async ({}, use) => use([]),
  consoleErrors: async ({}, use) => use([]),
  context: async ({ context, blocked }, use) => {
    await limitNetwork(context, blocked);
    await use(context);
  },
  page: async ({ page, blocked, consoleErrors }, use) => {
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
    await use(page);
    expect.soft(blocked, 'requests outside the local stack').toEqual([]);
  },
});

export { expect };
