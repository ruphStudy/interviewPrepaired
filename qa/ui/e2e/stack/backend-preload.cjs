/**
 * QA Phase 5 full-stack E2E: preload for the REAL backend process.
 *
 * Loaded after qa/safety/register.js (QA environment, no backend/.env, loopback-only network) and
 * ts-node/register. The application's own code, routes, database access and API responses are untouched;
 * only the EXTERNAL provider boundaries are replaced, exactly as the backend API suite does with Jest spies:
 *
 *   - Razorpay: the product's real RazorpayPaymentProvider is built with labelled test-mode secrets, so
 *     payment and webhook signature verification run the product's own HMAC code. Only the four calls that
 *     would reach Razorpay over the network (createOrder, fetchPayment, fetchOrder, refundPayment) are served
 *     from an in-memory provider ledger.
 *   - Email: the dev-console provider (already selected by the QA guard) records messages in memory instead
 *     of printing them, so tests can read verification codes, reset links and invitations.
 *   - OpenAI: already pinned by the guard to the deterministic local mock (qa/mocks/openai-server.js).
 *   - Rate limits: express-rate-limit is replaced by the test-only passthrough the API suite already uses
 *     (backend/test/api/helpers/rateLimitPassthrough.ts); every E2E request comes from 127.0.0.1, so the
 *     product limits (100 requests / 15 min globally) would otherwise stop a browser run after a few screens.
 *     Product limits are unchanged and stay covered by backend/test/api/auth/rateLimit.api.test.ts.
 *     Set QA_E2E_RATE_LIMITS=real to keep the real limiter.
 *
 * A loopback-only control server (QA_E2E_CONTROL_PORT) lets tests act as those providers: read captured
 * email, "pay" a Razorpay order in the fake checkout widget, deliver signed webhooks, and seed the one thing
 * the product only creates out of band: a Super Admin (as backend/setup-admin.js does).
 */
'use strict';

const path = require('path');
const http = require('http');
const crypto = require('crypto');
const Module = require('module');

if (process.env.QA_SAFETY_GUARD !== 'on') {
  throw new Error('[QA SAFETY] backend-preload must be loaded after qa/safety/register.js');
}

const BACKEND = path.resolve(__dirname, '..', '..', '..', '..', 'backend');
const CONTROL_PORT = Number(process.env.QA_E2E_CONTROL_PORT || 0);
const BACKEND_PORT = Number(process.env.PORT || 0);

// --- rate limits -----------------------------------------------------------------------------
if (process.env.QA_E2E_RATE_LIMITS !== 'real') {
  const passthrough = () => (_req, _res, next) => next();
  const stub = { __esModule: true, default: passthrough, rateLimit: passthrough };
  const originalLoad = Module._load;
  Module._load = function qaE2eLoad(request, parent, isMain) {
    if (request === 'express-rate-limit') return stub;
    return originalLoad.call(this, request, parent, isMain);
  };
}

// --- Razorpay (test mode, in-memory provider ledger) ------------------------------------------
const RZP_KEY_ID = 'rzp_test_qaE2EFake';
const RZP_KEY_SECRET = 'qa-e2e-key-secret-not-real';
const RZP_WEBHOOK_SECRET = 'qa-e2e-webhook-secret-not-real';
process.env.RAZORPAY_KEY_ID = RZP_KEY_ID;
process.env.RAZORPAY_KEY_SECRET = RZP_KEY_SECRET;
process.env.RAZORPAY_WEBHOOK_SECRET = RZP_WEBHOOK_SECRET;
const { env } = require(path.join(BACKEND, 'src', 'config', 'environment'));
env.paymentProvider = 'razorpay';
env.razorpayKeyId = RZP_KEY_ID;
env.razorpayKeySecret = RZP_KEY_SECRET;
env.razorpayWebhookSecret = RZP_WEBHOOK_SECRET;

const payments = require(path.join(BACKEND, 'src', 'payments'));
const provider = payments.getPaymentProvider();
if (!provider) throw new Error('[QA E2E] payment provider did not initialise');
const ledger = { orders: new Map(), payments: new Map(), refunds: [], calls: [] };
let seq = 0;
const ref = (prefix) => `${prefix}_QAE2E${Date.now().toString(36)}${(++seq).toString(36)}${crypto.randomBytes(3).toString('hex')}`;
provider.createOrder = async (params) => {
  ledger.calls.push({ op: 'createOrder', params });
  if (ledger.failNext === 'createOrder') {
    ledger.failNext = null;
    throw new Error('QA fake Razorpay: order creation failed (simulated provider outage)');
  }
  const order = { id: ref('order'), amountPaise: params.amountPaise, currency: params.currency, status: 'created', receipt: params.receipt, notes: params.notes };
  ledger.orders.set(order.id, order);
  return { id: order.id, amountPaise: order.amountPaise, currency: order.currency, status: order.status };
};
provider.fetchPayment = async (paymentId) => {
  ledger.calls.push({ op: 'fetchPayment', paymentId });
  const p = ledger.payments.get(paymentId);
  if (!p) throw new Error(`QA fake Razorpay: unknown payment ${paymentId}`);
  return { ...p };
};
provider.fetchOrder = async (orderId) => {
  ledger.calls.push({ op: 'fetchOrder', orderId });
  const o = ledger.orders.get(orderId);
  if (!o) throw new Error(`QA fake Razorpay: unknown order ${orderId}`);
  return { id: o.id, amountPaise: o.amountPaise, currency: o.currency, status: o.status };
};
provider.refundPayment = async (params) => {
  ledger.calls.push({ op: 'refundPayment', params });
  const p = ledger.payments.get(params.paymentId);
  const refund = { id: ref('rfnd'), paymentId: params.paymentId, amountPaise: params.amountPaise ?? (p ? p.amountPaise : 0), status: 'processed' };
  ledger.refunds.push(refund);
  return refund;
};
const signPayment = (orderId, paymentId) => crypto.createHmac('sha256', RZP_KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex');
const signWebhook = (raw) => crypto.createHmac('sha256', RZP_WEBHOOK_SECRET).update(Buffer.from(raw)).digest('hex');

// --- email capture ---------------------------------------------------------------------------
const { DevConsoleEmailProvider } = require(path.join(BACKEND, 'src', 'emails', 'DevConsoleEmailProvider'));
const mailbox = [];
DevConsoleEmailProvider.prototype.sendEmail = async function qaCapture(params) {
  mailbox.push({ ...params, capturedAt: new Date().toISOString() });
  return { provider: 'dev-console', providerMessageId: `qa-e2e-${mailbox.length}`, accepted: true, status: 'accepted' };
};

// --- control server --------------------------------------------------------------------------
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(text ? JSON.parse(text) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function postToBackend(pathname, raw, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: BACKEND_PORT, path: pathname, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw), ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      }
    );
    req.on('error', reject);
    req.end(raw);
  });
}

const routes = {
  'GET /health': async () => ({ ok: true }),
  'GET /emails': async (_b, url) => {
    const to = url.searchParams.get('to');
    return mailbox.filter((m) => !to || String(m.to).toLowerCase() === to.toLowerCase());
  },
  'DELETE /emails': async () => {
    mailbox.length = 0;
    return { ok: true };
  },
  'GET /razorpay/state': async () => ({
    orders: [...ledger.orders.values()],
    payments: [...ledger.payments.values()],
    refunds: ledger.refunds,
    calls: ledger.calls,
  }),
  /** The shopper completes (or fails) payment in the checkout widget. */
  'POST /razorpay/pay': async (b) => {
    const order = ledger.orders.get(b.orderId);
    if (!order) return { status: 404, body: { error: `unknown order ${b.orderId}` } };
    const status = b.outcome === 'failed' ? 'failed' : b.outcome === 'authorized' ? 'authorized' : 'captured';
    const payment = { id: ref('pay'), orderId: order.id, amountPaise: b.amountPaise ?? order.amountPaise, currency: order.currency, status };
    ledger.payments.set(payment.id, payment);
    if (status === 'captured') order.status = 'paid';
    return { paymentId: payment.id, orderId: order.id, signature: signPayment(order.id, payment.id), payment };
  },
  'POST /razorpay/fail-next': async (b) => {
    ledger.failNext = b.op || 'createOrder';
    return { ok: true };
  },
  /** Razorpay delivers a webhook: sign the exact raw body and POST it to the real backend endpoint. */
  'POST /razorpay/webhook': async (b) => {
    const raw = typeof b.raw === 'string' ? b.raw : JSON.stringify(b.body);
    const signature = b.badSignature ? 'f'.repeat(64) : signWebhook(raw);
    const res = await postToBackend('/api/v1/billing/webhooks/razorpay', raw, {
      'x-razorpay-signature': signature,
      'x-razorpay-event-id': b.eventId || ref('evt'),
    });
    return { backendStatus: res.status, backendBody: res.body };
  },
  /** Out-of-band Super Admin creation, as backend/setup-admin.js does in production. */
  'POST /seed/super-admin': async (b) => {
    const { User } = require(path.join(BACKEND, 'src', 'models', 'user.model'));
    const email = String(b.email || '').toLowerCase();
    if (!/@qa\.example\.com$/.test(email)) return { status: 400, body: { error: 'QA seed emails must use @qa.example.com' } };
    const existing = await User.findOne({ email });
    if (existing) return { id: String(existing._id) };
    const user = await User.create({ name: b.name || 'QA Super Admin', email, password: b.password, role: 'admin', isVerified: true, isActive: true });
    return { id: String(user._id) };
  },
};

if (CONTROL_PORT) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const headers = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS' };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers).end();
      return;
    }
    const handler = routes[`${req.method} ${url.pathname}`];
    if (!handler) {
      res.writeHead(404, headers).end(JSON.stringify({ error: 'unknown control route' }));
      return;
    }
    try {
      const out = await handler(await readBody(req), url);
      const status = out && typeof out === 'object' && 'status' in out && 'body' in out && Object.keys(out).length === 2 ? out.status : 200;
      const body = status === 200 ? out : out.body;
      res.writeHead(status, headers).end(JSON.stringify(body));
    } catch (err) {
      res.writeHead(500, headers).end(JSON.stringify({ error: String(err && err.message) }));
    }
  });
  server.listen(CONTROL_PORT, '127.0.0.1', () => console.log(`[qa:e2e] provider control server on http://127.0.0.1:${CONTROL_PORT}`));
  server.unref();
}
