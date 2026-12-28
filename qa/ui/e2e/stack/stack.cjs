/**
 * QA Phase 5: one isolated full stack per E2E run, all on 127.0.0.1.
 *
 *   MongoDB   ephemeral mongodb-memory-server (binary pinned in backend/package.json), random port, never 27017.
 *             Database `enterskill-e2e_qa_<base>`, accepted only by the QA guard's naming rule.
 *   OpenAI    the deterministic local mock (qa/mocks/openai-server.js), random port.
 *   Backend   the real Express app (`backend/src/server.ts` via ts-node) under qa/safety/register.js and
 *             e2e/stack/backend-preload.cjs (provider fakes + control server). Port base+1, control base+2.
 *   Frontend  the production build (scripts/build-app.cjs) pointing at that backend, served on port base.
 *
 * Every process is started and stopped by this module only. Logs: qa/ui/.e2e-runs/<base>/.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { spawn, spawnSync } = require('child_process');

const UI = path.resolve(__dirname, '..', '..');
const REPO = path.resolve(UI, '..', '..');
const BACKEND = path.join(REPO, 'backend');
const REGISTER = path.join(REPO, 'qa', 'safety', 'register.js');
const PRELOAD = path.join(__dirname, 'backend-preload.cjs');
const guard = require(path.join(REPO, 'qa', 'safety', 'guard.js'));

function wait(url, timeoutMs, label, child) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (child && child.exitCode !== null) return reject(new Error(`${label} exited with code ${child.exitCode} before becoming ready`));
      const req = http.get(url, (res) => {
        res.resume();
        if (res.statusCode && res.statusCode < 500) return resolve();
        retry();
      });
      req.on('error', retry);
      req.setTimeout(2000, () => req.destroy());
    };
    const retry = () => {
      if (Date.now() - started > timeoutMs) return reject(new Error(`${label} not ready at ${url} after ${timeoutMs} ms`));
      setTimeout(tick, 500);
    };
    tick();
  });
}

/** Playwright's locally installed Chromium, for the backend's puppeteer PDF export (empty if unavailable). */
function localChromium() {
  try {
    const exe = require('@playwright/test').chromium.executablePath();
    return exe && fs.existsSync(exe) ? { PUPPETEER_EXECUTABLE_PATH: exe } : {};
  } catch {
    return {};
  }
}

async function startStack({ base = Number(process.env.QA_E2E_PORT || 4400), log = console.log } = {}) {
  const ports = { frontend: base, backend: base + 1, control: base + 2 };
  if (Object.values(ports).some((p) => p === 27017 || p === 3001 || p === 5173)) throw new Error('E2E ports collide with development services');
  const runDir = path.join(UI, '.e2e-runs', String(base));
  fs.rmSync(runDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(runDir, 'storage'), { recursive: true });
  const stopFns = [];
  const stop = async () => {
    for (const fn of stopFns.reverse()) {
      try {
        await fn();
      } catch (e) {
        log(`[qa:e2e] stop error: ${e.message}`);
      }
    }
  };

  try {
    // 1. MongoDB (in memory, pinned binary already in the local cache; never downloads)
    const mmsVersion = require(path.join(BACKEND, 'package.json')).config.mongodbMemoryServer.version;
    const cached = path.join(os.homedir(), '.cache', 'mongodb-binaries');
    if (!fs.existsSync(cached) || !fs.readdirSync(cached).some((f) => f.includes(mmsVersion) && !f.endsWith('.md5'))) {
      throw new Error(`mongod ${mmsVersion} is not in ${cached}; run the backend API suite once to fetch it`);
    }
    const { MongoMemoryServer } = require(path.join(BACKEND, 'node_modules', 'mongodb-memory-server'));
    const mongod = await MongoMemoryServer.create({ instance: { ip: '127.0.0.1' }, binary: { version: mmsVersion } });
    stopFns.push(() => mongod.stop());
    const mongoBase = mongod.getUri();
    const dbName = `enterskill-e2e_qa_${base}`;
    const mongoUri = `${mongoBase}${dbName}`;
    const parsed = guard.assertSafeMongoUri(mongoUri);
    if (parsed.hosts.some((h) => h.port === 27017)) throw new Error('[QA SAFETY] in-memory MongoDB came up on 27017');

    // 2. OpenAI mock
    const { startOpenAIMock } = require(path.join(REPO, 'qa', 'mocks', 'openai-server.js'));
    const openai = await startOpenAIMock({ port: 0 });
    stopFns.push(() => openai.close());
    // Deterministic interview prompt answers (provider boundary only; see openai-fixtures.cjs).
    require('./openai-fixtures.cjs').installE2EFixtures(openai);

    // 3. Frontend production build pointing at the QA backend, then the static server
    const apiBase = `http://127.0.0.1:${ports.backend}/api/v1`;
    const origin = `http://127.0.0.1:${ports.frontend}`;
    if (process.env.QA_E2E_SKIP_BUILD !== '1' || !fs.existsSync(path.join(UI, '.build', String(ports.frontend), 'index.html'))) {
      const build = spawnSync(process.execPath, [path.join(UI, 'scripts', 'build-app.cjs')], {
        env: { ...process.env, QA_UI_PORT: String(ports.frontend), QA_UI_API_BASE_URL: apiBase },
        encoding: 'utf8',
      });
      fs.writeFileSync(path.join(runDir, 'build.log'), `${build.stdout}\n${build.stderr}`);
      if (build.status !== 0) throw new Error(`frontend build failed (see ${path.join(runDir, 'build.log')})`);
    }
    const front = spawn(process.execPath, [path.join(UI, 'scripts', 'serve.cjs')], {
      env: { ...process.env, QA_UI_PORT: String(ports.frontend) },
      stdio: ['ignore', fs.openSync(path.join(runDir, 'frontend.log'), 'a'), fs.openSync(path.join(runDir, 'frontend.log'), 'a')],
    });
    stopFns.push(() => front.kill('SIGTERM'));

    // 4. Real backend
    const backendLog = fs.openSync(path.join(runDir, 'backend.log'), 'a');
    const backend = spawn(process.execPath, ['-r', REGISTER, '-r', 'ts-node/register', '-r', PRELOAD, 'src/server.ts'], {
      cwd: BACKEND,
      env: {
        ...process.env,
        QA_MONGODB_URI: mongoUri,
        QA_OPENAI_BASE_URL: openai.baseURL,
        QA_STORAGE_PATH: path.join(runDir, 'storage'),
        // IX2: interview voice uses the offline mock provider (silent WAVs); the guard refuses any paid provider.
        QA_TTS_PROVIDER: process.env.QA_E2E_TTS_PROVIDER || 'mock',
        QA_E2E_CONTROL_PORT: String(ports.control),
        PORT: String(ports.backend),
        CORS_ORIGIN: origin,
        FRONTEND_URL: origin,
        APP_BASE_URL: origin,
        RUN_JOBS_IN_PROCESS: 'true',
        TS_NODE_FILES: 'true',
        TS_NODE_TRANSPILE_ONLY: 'true',
        LOG_LEVEL: process.env.QA_E2E_LOG_LEVEL || 'warn',
        // The report PDF export renders with puppeteer, whose own Chromium download is not installed locally;
        // point it at Playwright's already-installed Chrome for Testing so the real PDF pipeline runs (no install).
        ...(process.env.PUPPETEER_EXECUTABLE_PATH ? {} : localChromium()),
      },
      stdio: ['ignore', backendLog, backendLog],
    });
    stopFns.push(
      () =>
        new Promise((resolve) => {
          if (backend.exitCode !== null) return resolve();
          backend.once('exit', resolve);
          backend.kill('SIGTERM');
          setTimeout(() => {
            if (backend.exitCode === null) backend.kill('SIGKILL');
          }, 8000).unref();
        })
    );
    await wait(`http://127.0.0.1:${ports.backend}/health`, 180000, 'backend', backend);
    await wait(`http://127.0.0.1:${ports.control}/health`, 20000, 'control server', backend);
    await wait(`${origin}/`, 20000, 'frontend', front);

    const info = {
      base,
      origin,
      apiBase,
      backend: `http://127.0.0.1:${ports.backend}`,
      control: `http://127.0.0.1:${ports.control}`,
      mongoUri,
      dbName,
      openaiBase: openai.baseURL,
      storage: path.join(runDir, 'storage'),
      runDir,
      pids: { backend: backend.pid, frontend: front.pid },
    };
    fs.writeFileSync(path.join(runDir, 'stack.json'), JSON.stringify(info, null, 2));
    log(`[qa:e2e] stack up: frontend ${origin}, backend ${info.backend}, db ${dbName} (in-memory)`);
    return { info, stop };
  } catch (err) {
    await stop();
    throw err;
  }
}

module.exports = { startStack };

if (require.main === module) {
  // Manual use: node e2e/stack/stack.cjs  (Ctrl+C stops everything it started)
  startStack().then(({ info, stop }) => {
    console.log(JSON.stringify(info, null, 2));
    const end = () => stop().then(() => process.exit(0));
    process.on('SIGINT', end);
    process.on('SIGTERM', end);
  }, (err) => {
    console.error(err);
    process.exit(1);
  });
}
