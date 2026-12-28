/**
 * [TC-QA-SAFETY-101..] Unit tests for the QA safety guard and the Node preload.
 * Runs with Node's built-in runner (no dependencies): `npm run qa:safety:test`.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');
const guard = require('./guard');

const REGISTER = path.join(__dirname, 'register.js');

// Credential-shaped fakes are assembled at runtime so the repository never contains a literal
// that looks like a real secret (qa/scripts/scan-secrets.js scans this file too).
const fake = (...parts) => parts.join('');
const SRV = fake('mongodb', '+srv://');
const OPENAI_PROJECT_KEY = fake('sk-', 'proj-', 'NOT-A-REAL-KEY-0000000000000000000000');
const RZP_LIVE = fake('rzp_', 'live_', 'FAKE00000');
const AWS_KEY = fake('AKIA', 'EXAMPLEEXAMPLE00');
const BACKEND = path.resolve(__dirname, '..', '..', 'backend');

function safeEnv(overrides = {}) {
  const env = {};
  guard.applyQaEnvironment(env);
  return { ...env, ...overrides };
}

test('[TC-QA-SAFETY-101] accepts loopback QA databases', () => {
  for (const uri of [
    'mongodb://127.0.0.1:27017/enterskill_qa',
    'mongodb://localhost/enterskill_qa',
    'mongodb://[::1]:27017/enterskill_qa_run-42',
    'mongodb://127.0.0.1:51234/enterskill_qa?directConnection=true',
  ]) {
    assert.doesNotThrow(() => guard.assertSafeMongoUri(uri), uri);
  }
});

test('[TC-QA-SAFETY-102] refuses production, hosted and development databases', () => {
  const cases = {
    [`${SRV}cluster0.example.mongodb.net/enterskill_qa`]: /mongodb\+srv/,
    'mongodb://db.example.com:27017/enterskill_qa': /not loopback/,
    'mongodb://127.0.0.1:27017,10.0.0.5:27017/enterskill_qa': /10\.0\.0\.5.*not loopback/,
    'mongodb://127.0.0.1:27017/interview-coach': /development or system database/,
    'mongodb://127.0.0.1:27017/enterskill': /not a QA database/,
    'mongodb://127.0.0.1:27017/qa_enterskill': /not a QA database/,
    'mongodb://127.0.0.1:27017/admin': /system database/,
    'mongodb://127.0.0.1:27017': /must name a database/,
    '': /empty/,
  };
  for (const [uri, re] of Object.entries(cases)) {
    assert.throws(() => guard.assertSafeMongoUri(uri), re, uri || '(empty)');
  }
});

test('[TC-QA-SAFETY-103] applyQaEnvironment overwrites real-looking and production values', () => {
  const env = {
    NODE_ENV: 'production',
    MONGODB_URI: 'mongodb://127.0.0.1:27017/interview-coach',
    MONGODB_URI_PROD: `${SRV}prod.example.mongodb.net/enterskill`,
    OPENAI_API_KEY: OPENAI_PROJECT_KEY,
    RAZORPAY_KEY_ID: RZP_LIVE,
    RAZORPAY_KEY_SECRET: 'secret',
    RESEND_API_KEY: 're_fake_key',
    EMAIL_DEV_MODE: 'false',
    STORAGE_PROVIDER: 's3',
    AWS_ACCESS_KEY_ID: AWS_KEY,
    SENTRY_DSN: 'https://abc@sentry.example.com/1',
    JWT_SECRET: 'development-secret',
    DEV_EXPOSE_INVITATION_TOKENS: 'true',
  };
  guard.applyQaEnvironment(env);
  assert.equal(env.NODE_ENV, 'test');
  assert.equal(env.MONGODB_URI, guard.DEFAULT_QA_MONGODB_URI);
  assert.equal(env.MONGODB_URI_PROD, '');
  assert.equal(env.OPENAI_API_KEY, guard.QA_OPENAI_API_KEY);
  assert.match(env.OPENAI_BASE_URL, /^http:\/\/127\.0\.0\.1:/);
  assert.equal(env.RAZORPAY_KEY_ID, '');
  assert.equal(env.RAZORPAY_KEY_SECRET, '');
  assert.equal(env.RESEND_API_KEY, '');
  assert.equal(env.EMAIL_DEV_MODE, 'true');
  assert.equal(env.STORAGE_PROVIDER, 'local');
  assert.equal(env.AWS_ACCESS_KEY_ID, '');
  assert.equal(env.SENTRY_DSN, '');
  assert.notEqual(env.JWT_SECRET, 'development-secret');
  assert.equal(env.DEV_EXPOSE_INVITATION_TOKENS, 'false');
});

test('[TC-QA-SAFETY-104] QA_MONGODB_URI override is validated too', () => {
  assert.throws(
    () => guard.applyQaEnvironment({ QA_MONGODB_URI: 'mongodb://127.0.0.1:27017/interview-coach' }),
    /development or system database/
  );
  assert.throws(
    () => guard.applyQaEnvironment({ QA_OPENAI_BASE_URL: 'https://api.openai.com/v1' }),
    /OPENAI_BASE_URL host api\.openai\.com is not loopback/
  );
});

test('[TC-QA-SAFETY-105] assertSafeEnvironment refuses each unsafe setting', () => {
  const unsafe = {
    'NODE_ENV=production': [{ NODE_ENV: 'production' }, /NODE_ENV=production/],
    'MONGODB_URI_PROD set': [{ MONGODB_URI_PROD: 'mongodb://127.0.0.1/x_qa' }, /MONGODB_URI_PROD/],
    'real OpenAI key': [{ OPENAI_API_KEY: OPENAI_PROJECT_KEY }, /inert QA key/],
    'remote OpenAI base URL': [{ OPENAI_BASE_URL: 'https://api.openai.com/v1' }, /not loopback/],
    'missing OpenAI base URL': [{ OPENAI_BASE_URL: '' }, /local OpenAI mock/],
    'live Razorpay key': [{ RAZORPAY_KEY_ID: RZP_LIVE }, /live credential/],
    'unknown Razorpay key': [{ RAZORPAY_KEY_ID: 'abc123' }, /rzp_test_/],
    'Resend key': [{ RESEND_API_KEY: 're_x' }, /never deliver real email/],
    'email dev mode off': [{ EMAIL_DEV_MODE: 'false' }, /EMAIL_DEV_MODE/],
    'S3 storage': [{ STORAGE_PROVIDER: 's3' }, /STORAGE_PROVIDER/],
    'AWS key': [{ AWS_SECRET_ACCESS_KEY: 'x' }, /AWS credentials/],
    'Sentry DSN': [{ SENTRY_DSN: 'https://x@sentry.example.com/1' }, /SENTRY_DSN/],
  };
  for (const [label, [overrides, re]] of Object.entries(unsafe)) {
    assert.throws(() => guard.assertSafeEnvironment(safeEnv(overrides)), re, label);
  }
  assert.doesNotThrow(() => guard.assertSafeEnvironment(safeEnv({ RAZORPAY_KEY_ID: 'rzp_test_abc123' })));
});

test('[TC-QA-SAFETY-106] network guard blocks external hosts and allows loopback', async (t) => {
  guard.installNetworkGuard();
  t.after(() => guard.uninstallNetworkGuard());
  const net = require('net');
  const https = require('https');

  assert.throws(() => net.connect(443, 'api.openai.com'), /\[QA SAFETY\].*api\.openai\.com:443/);
  assert.throws(() => net.connect({ host: '8.8.8.8', port: 53 }), /8\.8\.8\.8:53/);
  assert.throws(() => https.get('https://api.razorpay.com/'), /api\.razorpay\.com:443/);
  const err = await fetch('https://api.resend.com/emails').then(() => null, (e) => e);
  assert.match(String(err && (err.cause ? err.cause.message : err.message)), /api\.resend\.com:443/);

  const server = require('http').createServer((_q, r) => r.end('ok'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const res = await fetch(`http://127.0.0.1:${server.address().port}/`);
  assert.equal(await res.text(), 'ok');
  await new Promise((r) => server.close(r));
});

function runWithRegister(code, env) {
  return spawnSync(process.execPath, ['-r', REGISTER, '-e', code], {
    cwd: BACKEND,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
    encoding: 'utf8',
    timeout: 30000,
  });
}

test('[TC-QA-SAFETY-107] preload ignores backend/.env and a hostile shell environment', () => {
  const r = runWithRegister(
    `require('dotenv').config();
     console.log(JSON.stringify({
       uri: process.env.MONGODB_URI, key: process.env.OPENAI_API_KEY,
       node: process.env.NODE_ENV, rzp: process.env.RAZORPAY_KEY_ID, resend: process.env.RESEND_API_KEY }));`,
    {
      QA_SAFETY_QUIET: 'true',
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/interview-coach',
      OPENAI_API_KEY: OPENAI_PROJECT_KEY,
      RAZORPAY_KEY_ID: RZP_LIVE,
      RESEND_API_KEY: 're_fake',
    }
  );
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.deepEqual(out, {
    uri: guard.DEFAULT_QA_MONGODB_URI,
    key: guard.QA_OPENAI_API_KEY,
    node: 'test',
    rzp: '',
    resend: '',
  });
});

test('[TC-QA-SAFETY-108] preload refuses to start with an unsafe QA database override', () => {
  const r = runWithRegister('console.log("should not run")', {
    QA_MONGODB_URI: `${SRV}cluster0.example.mongodb.net/enterskill_qa`,
  });
  assert.equal(r.status, 78);
  assert.match(r.stderr, /\[QA SAFETY\] mongodb\+srv/);
  assert.doesNotMatch(r.stdout, /should not run/);
});

test('[TC-QA-SAFETY-109] preload blocks outbound calls made by application code', () => {
  const r = runWithRegister(
    `fetch('https://api.openai.com/v1/models').then(() => console.log('REACHED'), (e) => console.log('BLOCKED', (e.cause || e).message));`,
    { QA_SAFETY_QUIET: 'true' }
  );
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /BLOCKED \[QA SAFETY\].*api\.openai\.com:443/);
  assert.doesNotMatch(r.stdout, /REACHED/);
});

test('[TC-QA-SAFETY-110] interview TTS never reaches a paid provider (QA-BL-502)', () => {
  const env = { GOOGLE_TTS_API_KEY: 'fake-google-key', TTS_PROVIDER: 'google' };
  guard.applyQaEnvironment(env);
  assert.equal(env.GOOGLE_TTS_API_KEY, '');
  assert.equal(env.TTS_PROVIDER, 'none');
  const mock = {};
  guard.applyQaEnvironment(mock);
  assert.equal(mock.TTS_PROVIDER, 'none');
  const chosen = { QA_TTS_PROVIDER: 'mock' };
  guard.applyQaEnvironment(chosen);
  assert.equal(chosen.TTS_PROVIDER, 'mock');
  const hostile = { QA_TTS_PROVIDER: 'google' };
  guard.applyQaEnvironment(hostile);
  assert.equal(hostile.TTS_PROVIDER, 'none');
  assert.throws(() => guard.assertSafeEnvironment(safeEnv({ TTS_PROVIDER: 'google' })), /TTS_PROVIDER/);
  assert.throws(() => guard.assertSafeEnvironment(safeEnv({ GOOGLE_TTS_API_KEY: 'x' })), /GOOGLE_TTS_API_KEY/);
  assert.doesNotThrow(() => guard.assertSafeEnvironment(safeEnv({ TTS_PROVIDER: 'mock' })));
});
