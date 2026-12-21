#!/usr/bin/env node
/**
 * Start the real backend for QA runs, under the safety preload (QA Phase 0).
 *
 *   npm run qa:backend            (repo root)
 *
 * - Uses the QA database (default mongodb://127.0.0.1:27017/enterskill_qa; override with QA_MONGODB_URI).
 * - Never reads backend/.env; OpenAI is pinned to a loopback base URL with an inert key;
 *   no Razorpay/Resend/AWS/Sentry credentials; email goes to the dev console provider.
 * - Every non-loopback network connection from the process is refused.
 * - Listens on QA_BACKEND_PORT (default 3101) so it never collides with the dev backend on 3001.
 *
 * Application source code is not modified; protection comes from the preload.
 */
'use strict';

const path = require('path');
const { spawn } = require('child_process');

const BACKEND = path.resolve(__dirname, '..', '..', 'backend');
const REGISTER = path.resolve(__dirname, '..', 'safety', 'register.js');

const port = process.env.QA_BACKEND_PORT || '3101';
const frontend = process.env.QA_FRONTEND_URL || 'http://localhost:5174';

const env = {
  ...process.env,
  PORT: port,
  CORS_ORIGIN: process.env.QA_CORS_ORIGIN || frontend,
  FRONTEND_URL: frontend,
  APP_BASE_URL: frontend,
  RUN_JOBS_IN_PROCESS: process.env.QA_RUN_JOBS_IN_PROCESS || 'true',
  LOCAL_STORAGE_PATH: process.env.QA_STORAGE_PATH || path.join(BACKEND, 'storage-qa'),
  TS_NODE_FILES: 'true',
  TS_NODE_TRANSPILE_ONLY: 'true',
};

const child = spawn(process.execPath, ['-r', REGISTER, '-r', 'ts-node/register', 'src/server.ts'], {
  cwd: BACKEND,
  env,
  stdio: 'inherit',
});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
child.on('exit', (code, signal) => process.exit(signal ? 0 : code ?? 0));
