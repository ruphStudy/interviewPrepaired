/**
 * Node preload for any process that runs backend code for QA:
 *
 *   node -r ./qa/safety/register.js ...           (QA database tooling)
 *   ts-node -r ../qa/safety/register.js src/server.ts   (QA backend, see qa/scripts/qa-backend.js)
 *
 * Before any application module loads it:
 *   1. forces and validates the QA-safe environment (qa/safety/guard.js),
 *   2. turns `dotenv` into a no-op so backend/.env (dev database, real keys) is never read,
 *   3. blocks every non-loopback network connection.
 * The application source is not modified.
 */
'use strict';

const Module = require('module');
const guard = require('./guard');

function disableDotenv() {
  const flag = Symbol.for('enterskill.qa.dotenvDisabled');
  if (Module[flag]) return;
  const stub = {
    config: () => ({ parsed: {} }),
    configDotenv: () => ({ parsed: {} }),
    parse: () => ({}),
    populate: () => undefined,
  };
  const originalLoad = Module._load;
  Module._load = function qaLoad(request, parent, isMain) {
    if (request === 'dotenv') return stub;
    if (request === 'dotenv/config') return {};
    return originalLoad.call(this, request, parent, isMain);
  };
  Module[flag] = true;
}

let checks;
try {
  checks = guard.applyQaEnvironment(process.env, { storagePath: process.env.QA_STORAGE_PATH });
} catch (err) {
  console.error(err.message);
  process.exit(78); // EX_CONFIG: refuse to start
}
disableDotenv();
guard.installNetworkGuard({
  onBlocked: (where) => console.error(`[QA SAFETY] blocked outbound connection to ${where}`),
});

if (process.env.QA_SAFETY_QUIET !== 'true') {
  console.log(`[QA SAFETY] guard active: ${checks.join(' | ')} | network: loopback only | backend/.env: not loaded`);
}
