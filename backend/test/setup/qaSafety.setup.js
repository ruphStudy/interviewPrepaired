/**
 * Jest setupFiles entry (QA Phase 0). Runs before every test file, before any
 * application module is imported.
 *
 * - Forces the QA-safe environment: loopback QA database name, inert OpenAI key
 *   pinned to a loopback base URL, no Razorpay/Resend/AWS/Sentry credentials,
 *   dev-console email, NODE_ENV=test. See qa/safety/guard.js.
 * - Blocks every non-loopback network connection for the whole test file.
 * - backend/.env is never read: `dotenv` is mapped to ./dotenvDisabled.js in
 *   jest.config.js, so results do not depend on a developer's local secrets.
 *
 * Tests may still set their own labelled fake values (for example
 * OPENAI_API_KEY='sk-test-key') inside a test; the network guard keeps those
 * from ever reaching a real service.
 */
const os = require('os');
const path = require('path');
const guard = require('../../../qa/safety/guard');

guard.applyQaEnvironment(process.env, {
  storagePath: path.join(os.tmpdir(), 'enterskill-qa-jest-storage'),
});
guard.installNetworkGuard();
