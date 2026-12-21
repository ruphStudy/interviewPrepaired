/**
 * Jest globalSetup for the `api` and `defects` projects (QA Phase 1).
 *
 * Starts ONE ephemeral in-memory MongoDB (mongodb-memory-server, pinned to the
 * local server's version in backend/package.json) and ONE deterministic OpenAI
 * mock for the whole run, both on 127.0.0.1 random ports, and writes a unique
 * run marker into the in-memory server. Every API test file then connects to
 * its own database on that server and proves it is talking to it (marker
 * check in apiDatabase.setup.ts) before any mutation.
 *
 * Nothing here can reach the development MongoDB on 27017, any hosted
 * database, or the paid OpenAI API.
 */
const crypto = require('crypto');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient } = require('mongodb');
const guard = require('../../../qa/safety/guard');
const { startOpenAIMock } = require('../../../qa/mocks/openai-server');

module.exports = async () => {
  const mongod = await MongoMemoryServer.create({ instance: { ip: '127.0.0.1' } });
  const uri = mongod.getUri(); // mongodb://127.0.0.1:<random>/
  const parsed = guard.assertSafeMongoUri(`${uri}run-marker_qa`);
  if (parsed.hosts.some((h) => h.port === 27017)) {
    await mongod.stop();
    throw new Error('[QA SAFETY] in-memory MongoDB came up on 27017, the development port; refusing to run.');
  }

  const runToken = crypto.randomUUID();
  const client = await MongoClient.connect(uri);
  await client.db('run-marker_qa').collection('marker').insertOne({ _id: 'run', token: runToken, startedAt: new Date() });
  await client.close();

  const openai = await startOpenAIMock({ port: 0 });

  process.env.QA_MMS_URI = uri;
  process.env.QA_MMS_RUN_TOKEN = runToken;
  process.env.QA_OPENAI_BASE_URL = openai.baseURL; // picked up by qaSafety.setup.js in every worker
  globalThis.__QA_MONGOD__ = mongod;
  globalThis.__QA_OPENAI_MOCK__ = openai;
};
