/**
 * EnterSkill QA safety guard (QA Phase 0).
 *
 * One shared, dependency-free module used by every automated test entry point:
 *   - backend Jest (backend/test/setup/qaSafety.setup.js)
 *   - the QA backend launcher and QA database tooling (qa/safety/register.js)
 *   - future Vitest / Playwright setup (phases 3 and 4)
 *
 * It enforces five rules and fails closed:
 *   1. No production or hosted database: MongoDB must be loopback-only and the
 *      database name must end in `_qa` or `_qa_<run>`.
 *   2. No modification of development data: the dev database (`interview-coach`
 *      or whatever MONGODB_URI names in backend/.env) can never pass rule 1.
 *   3. No paid OpenAI calls: the key is replaced with an inert QA value and the
 *      SDK base URL is pinned to loopback (the local mock server in phase 1).
 *   4. No live payments: Razorpay keys are cleared; a live key is refused.
 *   5. No real email delivery: the Resend key is cleared and the app's
 *      dev-console provider is selected (EMAIL_DEV_MODE=true, NODE_ENV=test).
 * On top of that, installNetworkGuard() refuses every outbound TCP/TLS
 * connection that is not to a loopback address, so a missed setting still
 * cannot reach OpenAI, Razorpay, Resend, S3, Sentry or a remote database.
 */
'use strict';

const net = require('net');

const DEFAULT_QA_DB_NAME = 'enterskill_qa';
const DEFAULT_QA_MONGODB_URI = `mongodb://127.0.0.1:27017/${DEFAULT_QA_DB_NAME}`;
/** Inert key: the format is clearly fake, so it can never authenticate anywhere. */
const QA_OPENAI_API_KEY = 'sk-qa-offline-not-a-real-key';
/** Loopback; nothing listens here until the phase 1 OpenAI mock server is started. */
const QA_TTS_PROVIDERS = ['none', 'mock'];
const DEFAULT_QA_OPENAI_BASE_URL = 'http://127.0.0.1:4010/v1';
const QA_JWT_SECRET = 'qa-only-jwt-secret-not-used-outside-local-tests';

/** Database names accepted for QA use: `<name>_qa` or `<name>_qa_<run-id>`. */
const QA_DB_NAME_RE = /^[A-Za-z0-9-]+_qa(?:_[A-Za-z0-9-]{1,40})?$/;
/** Names that must never be touched by QA tooling, whatever their host. */
const PROTECTED_DB_NAMES = new Set(['interview-coach', 'admin', 'local', 'config', 'test', 'production', 'prod']);

class QaSafetyError extends Error {
  constructor(message) {
    super(`[QA SAFETY] ${message}`);
    this.name = 'QaSafetyError';
  }
}

function isLoopbackHost(host) {
  if (host === undefined || host === null || host === '') return true; // Node defaults to localhost
  const h = String(host).trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h === '::1' || h === '0:0:0:0:0:0:0:1') return true;
  if (/^127(?:\.\d{1,3}){3}$/.test(h)) return true;
  if (/^::ffff:127(?:\.\d{1,3}){3}$/.test(h)) return true;
  return false;
}

/**
 * Parse a mongodb:// URI without the driver. mongodb+srv:// is always refused
 * (it only resolves hosted clusters).
 */
function parseMongoUri(uri) {
  if (typeof uri !== 'string' || !uri.trim()) throw new QaSafetyError('MongoDB URI is empty.');
  const value = uri.trim();
  if (/^mongodb\+srv:\/\//i.test(value)) {
    throw new QaSafetyError('mongodb+srv:// URIs point at hosted clusters and are never allowed in QA runs.');
  }
  const m = /^mongodb:\/\/(?:([^@/]*)@)?([^/?]+)(?:\/([^?]*))?(?:\?(.*))?$/i.exec(value);
  if (!m) throw new QaSafetyError('MongoDB URI is not a valid mongodb:// URI.');
  const hosts = m[2].split(',').map((hp) => {
    const ipv6 = /^\[([^\]]+)\](?::(\d+))?$/.exec(hp);
    if (ipv6) return { host: ipv6[1], port: ipv6[2] ? Number(ipv6[2]) : 27017 };
    const [host, port] = hp.split(':');
    return { host, port: port ? Number(port) : 27017 };
  });
  return { hasCredentials: Boolean(m[1]), hosts, dbName: decodeURIComponent(m[3] || ''), query: m[4] || '' };
}

/** Throws unless the URI is a loopback MongoDB with a QA database name. Returns the parsed URI. */
function assertSafeMongoUri(uri) {
  const parsed = parseMongoUri(uri);
  const remote = parsed.hosts.filter((h) => !isLoopbackHost(h.host));
  if (remote.length) {
    throw new QaSafetyError(
      `MongoDB host ${remote.map((h) => h.host).join(', ')} is not loopback. QA runs may only use a local MongoDB.`
    );
  }
  if (!parsed.dbName) throw new QaSafetyError('MongoDB URI must name a database explicitly (for example /enterskill_qa).');
  if (PROTECTED_DB_NAMES.has(parsed.dbName.toLowerCase())) {
    throw new QaSafetyError(`Database "${parsed.dbName}" is a development or system database and is never used by QA runs.`);
  }
  if (!QA_DB_NAME_RE.test(parsed.dbName)) {
    throw new QaSafetyError(`Database "${parsed.dbName}" is not a QA database. Its name must end in "_qa" or "_qa_<run-id>".`);
  }
  return parsed;
}

function assertNotLiveKey(name, value, liveRe) {
  if (value && liveRe.test(value)) throw new QaSafetyError(`${name} holds a live credential. QA runs never use live keys.`);
}

/**
 * Validate an environment object that is about to be used by QA code.
 * Returns a list of human-readable checks that passed (for reporting).
 */
function assertSafeEnvironment(env) {
  const checks = [];
  if ((env.NODE_ENV || '').toLowerCase() === 'production') throw new QaSafetyError('NODE_ENV=production is not allowed.');
  checks.push(`NODE_ENV=${env.NODE_ENV}`);

  if (env.MONGODB_URI_PROD) throw new QaSafetyError('MONGODB_URI_PROD must be empty in QA runs.');
  const db = assertSafeMongoUri(env.MONGODB_URI);
  checks.push(`MongoDB ${db.hosts.map((h) => `${h.host}:${h.port}`).join(',')}/${db.dbName}`);

  if (env.OPENAI_API_KEY && env.OPENAI_API_KEY !== QA_OPENAI_API_KEY) {
    throw new QaSafetyError('OPENAI_API_KEY must be the inert QA key; real keys are never loaded in QA runs.');
  }
  const base = env.OPENAI_BASE_URL;
  if (!base) throw new QaSafetyError('OPENAI_BASE_URL must point at the local OpenAI mock.');
  let baseHost;
  try {
    baseHost = new URL(base).hostname;
  } catch {
    throw new QaSafetyError('OPENAI_BASE_URL is not a valid URL.');
  }
  if (!isLoopbackHost(baseHost)) throw new QaSafetyError(`OPENAI_BASE_URL host ${baseHost} is not loopback.`);
  checks.push(`OpenAI -> ${base} (inert key)`);

  assertNotLiveKey('RAZORPAY_KEY_ID', env.RAZORPAY_KEY_ID, /^rzp_live_/i);
  if (env.RAZORPAY_KEY_ID && !/^rzp_test_/i.test(env.RAZORPAY_KEY_ID)) {
    throw new QaSafetyError('RAZORPAY_KEY_ID must be empty or a rzp_test_ key.');
  }
  checks.push(env.RAZORPAY_KEY_ID ? 'Razorpay test-mode key only' : 'Razorpay disabled (no keys)');

  if (env.RESEND_API_KEY) throw new QaSafetyError('RESEND_API_KEY must be empty; QA runs never deliver real email.');
  if (env.EMAIL_DEV_MODE !== 'true') throw new QaSafetyError('EMAIL_DEV_MODE must be "true" (dev console email provider).');
  checks.push('Email -> dev console provider (no delivery)');

  if ((env.STORAGE_PROVIDER || 'local') !== 'local') throw new QaSafetyError('STORAGE_PROVIDER must be "local" in QA runs.');
  if (env.AWS_ACCESS_KEY_ID || env.AWS_SECRET_ACCESS_KEY) throw new QaSafetyError('AWS credentials must be empty in QA runs.');
  checks.push('Storage -> local folder, no AWS credentials');

  if (env.SENTRY_DSN) throw new QaSafetyError('SENTRY_DSN must be empty in QA runs.');

  // QA-BL-502: interview voice never reaches a paid TTS provider in QA runs.
  if (env.GOOGLE_TTS_API_KEY) throw new QaSafetyError('GOOGLE_TTS_API_KEY must be empty in QA runs.');
  const tts = (env.TTS_PROVIDER || 'none').trim().toLowerCase();
  if (!QA_TTS_PROVIDERS.includes(tts)) throw new QaSafetyError('TTS_PROVIDER must be "none" or "mock" in QA runs.');
  checks.push(`TTS -> ${tts} (no paid provider)`);
  return checks;
}

/**
 * Force the QA-safe environment, then validate it. Values are *overwritten*,
 * not defaulted, for everything that could reach a paid or shared resource.
 * Only QA_* variables can change them (QA_MONGODB_URI, QA_OPENAI_BASE_URL),
 * and those are validated too.
 */
function applyQaEnvironment(env = process.env, { storagePath } = {}) {
  env.NODE_ENV = 'test';
  env.MONGODB_URI = env.QA_MONGODB_URI || DEFAULT_QA_MONGODB_URI;
  env.MONGODB_URI_PROD = '';
  env.OPENAI_API_KEY = QA_OPENAI_API_KEY;
  env.OPENAI_BASE_URL = env.QA_OPENAI_BASE_URL || DEFAULT_QA_OPENAI_BASE_URL;
  env.RAZORPAY_KEY_ID = '';
  env.RAZORPAY_KEY_SECRET = '';
  env.RAZORPAY_WEBHOOK_SECRET = '';
  env.RESEND_API_KEY = '';
  env.EMAIL_WEBHOOK_SECRET = '';
  env.EMAIL_DEV_MODE = 'true';
  // QA-BL-042: tests decide token exposure explicitly; a developer's shell setting must never change results.
  env.DEV_EXPOSE_INVITATION_TOKENS = 'false';
  env.STORAGE_PROVIDER = 'local';
  env.AWS_ACCESS_KEY_ID = '';
  env.AWS_SECRET_ACCESS_KEY = '';
  env.SENTRY_DSN = '';
  env.GOOGLE_TTS_API_KEY = '';
  // Only the offline providers can be chosen (QA_TTS_PROVIDER); anything else falls back to none.
  const qaTts = (env.QA_TTS_PROVIDER || '').trim().toLowerCase();
  env.TTS_PROVIDER = QA_TTS_PROVIDERS.includes(qaTts) ? qaTts : 'none';
  if (storagePath) env.LOCAL_STORAGE_PATH = storagePath;
  // The development JWT secret is never reused: tokens minted in QA are useless elsewhere.
  env.JWT_SECRET = QA_JWT_SECRET;
  // Non-sensitive values only filled in when absent, so runs stay deterministic without backend/.env.
  if (!env.LOG_LEVEL) env.LOG_LEVEL = 'warn';
  env.QA_SAFETY_GUARD = 'on';
  return assertSafeEnvironment(env);
}

// ---------------------------------------------------------------------------
// Network guard
// ---------------------------------------------------------------------------

const GUARD_FLAG = Symbol.for('enterskill.qa.networkGuard');
// The record of blocked targets lives on the shared socket prototype, not in this module:
// Jest loads a fresh copy of this module per test file, while the patch is per process.
const BLOCKED_KEY = Symbol.for('enterskill.qa.blockedConnections');
function blockedList() {
  const proto = net.Socket.prototype;
  if (!proto[BLOCKED_KEY]) Object.defineProperty(proto, BLOCKED_KEY, { value: [], configurable: true });
  return proto[BLOCKED_KEY];
}

function connectTarget(args) {
  let first = args[0];
  // net.connect()/tls.connect() pass Node's internal normalized [options, cb] array.
  if (Array.isArray(first)) first = first[0];
  if (first && typeof first === 'object') {
    if (first.path) return { ipc: true };
    return { host: first.host, port: first.port };
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return { ipc: true }; // unix socket path
  return { host: typeof args[1] === 'string' ? args[1] : undefined, port: first };
}

/**
 * Refuse every outbound socket that is not to loopback or a local IPC path.
 * Covers http, https, fetch (undici), the MongoDB driver and SDK clients, since
 * all of them end in net.Socket#connect. Idempotent.
 */
function installNetworkGuard({ onBlocked } = {}) {
  const proto = net.Socket.prototype;
  if (proto[GUARD_FLAG]) return;
  const original = proto.connect;
  proto.connect = function guardedConnect(...args) {
    const target = connectTarget(args);
    if (!target.ipc && !isLoopbackHost(target.host)) {
      const where = `${target.host}:${target.port}`;
      blockedList().push(where);
      if (onBlocked) onBlocked(where);
      throw new QaSafetyError(`Outbound network connection to ${where} blocked. QA runs may only reach loopback services.`);
    }
    return original.apply(this, args);
  };
  Object.defineProperty(proto, GUARD_FLAG, { value: original, configurable: true });
}

function uninstallNetworkGuard() {
  const proto = net.Socket.prototype;
  if (!proto[GUARD_FLAG]) return;
  proto.connect = proto[GUARD_FLAG];
  delete proto[GUARD_FLAG];
}

function blockedConnections() {
  return blockedList().slice();
}

module.exports = {
  DEFAULT_QA_DB_NAME,
  DEFAULT_QA_MONGODB_URI,
  DEFAULT_QA_OPENAI_BASE_URL,
  QA_OPENAI_API_KEY,
  QA_DB_NAME_RE,
  QaSafetyError,
  isLoopbackHost,
  parseMongoUri,
  assertSafeMongoUri,
  assertSafeEnvironment,
  applyQaEnvironment,
  installNetworkGuard,
  uninstallNetworkGuard,
  blockedConnections,
};
