/**
 * setupFilesAfterEnv for the `api` and `defects` projects (QA Phase 1).
 *
 * Each test file gets its own database (`api_qa_<worker>-<random>`) on the run's
 * in-memory MongoDB. Before ANY test in the file runs, isolation is verified:
 *   1. the URI passes the QA safety guard (loopback, `_qa` database name);
 *   2. it is not the development port 27017;
 *   3. the connected server holds this run's marker token, proving it is the
 *      ephemeral server started by apiGlobalSetup.js and not a real MongoDB.
 * If any check fails the file stops before touching data. The database is
 * dropped when the file finishes.
 */
import crypto from 'crypto';
import mongoose from 'mongoose';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const guard = require('../../../qa/safety/guard');

// Real HTTP + database round trips: allow more than Jest's 5s default (per-project testTimeout is not supported in Jest 29).
jest.setTimeout(30000);

let connected = false;

beforeAll(async () => {
  const base = process.env.QA_MMS_URI;
  const token = process.env.QA_MMS_RUN_TOKEN;
  if (!base || !token) {
    throw new Error('[QA SAFETY] No in-memory MongoDB for this run. Run API tests through the `api` or `defects` Jest project.');
  }
  const dbName = `api_qa_w${process.env.JEST_WORKER_ID || '0'}-${crypto.randomBytes(4).toString('hex')}`;
  const uri = `${base}${dbName}`;
  const parsed = guard.assertSafeMongoUri(uri);
  if (parsed.hosts.some((h: { port: number }) => h.port === 27017)) {
    throw new Error('[QA SAFETY] Refusing the development MongoDB port 27017.');
  }

  // Generous: under a full parallel run with coverage the in-memory server can be slow to answer. Isolation is still proven by the marker check below.
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 60000 });
  const marker = await mongoose.connection.getClient().db('run-marker_qa').collection('marker').findOne({ _id: 'run' as unknown as never });
  if (!marker || marker.token !== token) {
    await mongoose.disconnect();
    throw new Error('[QA SAFETY] Connected MongoDB does not carry this run\'s marker; it is not the in-memory test server. No data was touched.');
  }
  connected = true;
  process.env.MONGODB_URI = uri;
  // Build every model's indexes so unique constraints behave exactly as in a real database.
  await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).init()));
  // Same catalogue seeding the server performs at startup (server.ts), so flows such as
  // registration's FREE subscription behave as they do in a running backend.
  /* eslint-disable @typescript-eslint/no-var-requires */
  await require('../../src/services/SubscriptionPlanService').subscriptionPlanService.ensureDefaultPlans();
  await require('../../src/services/CreditPackService').creditPackService.ensureDefaultPacks();
  /* eslint-enable @typescript-eslint/no-var-requires */
}, 120000);

afterAll(async () => {
  if (!connected) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});
