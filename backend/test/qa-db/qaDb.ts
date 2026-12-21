/**
 * QA database management (QA Phase 0).
 *
 * Always started through the safety preload, never directly:
 *   npm run qa:db:status | qa:db:reset | qa:db:seed | qa:db:cleanup   (repo root)
 * which runs:
 *   node -r ../qa/safety/register.js -r ts-node/register/transpile-only test/qa-db/qaDb.ts <command>
 *
 * Safety rules (on top of qa/safety/guard.js):
 *   - Only a loopback MongoDB and a database named `*_qa` or `*_qa_<run>` (guard).
 *   - A database is dropped only if it is empty or carries the QA marker document
 *     written by this tool, so a database that happens to match the name pattern
 *     but was not created here is never deleted.
 *   - Development and other databases on the same server are never opened.
 *
 * Commands:
 *   status            guard checks, QA databases on the server, collection counts
 *   reset             drop (marker-checked) and recreate the QA database, empty except the marker
 *   seed              reset, then load the deterministic fixtures in qa/fixtures
 *   cleanup           drop the configured QA database (marker-checked)
 *   cleanup --runs    drop every per-run database `<name>_qa_<run>` that carries the marker
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import { MongoClient } from 'mongodb';
import { User } from '../../src/models/user.model';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const guard = require('../../../qa/safety/guard');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const FIXTURES = path.join(REPO_ROOT, 'qa', 'fixtures', 'users.json');
const LOCAL_DIR = path.join(REPO_ROOT, 'qa', '.local');
const CREDENTIALS_FILE = path.join(LOCAL_DIR, 'fixture-credentials.json');

const MARKER_COLLECTION = '_qa_meta';
const MARKER_ID = 'enterskill-qa';

interface FixtureUser {
  key: string;
  _id: string;
  name: string;
  email: string;
  role: 'user' | 'admin';
  isActive: boolean;
  isVerified: boolean;
  roleCode: string;
}

function fail(message: string): never {
  console.error(`[qa:db] ${message}`);
  process.exit(1);
}

function target(): { uri: string; dbName: string; serverUri: string } {
  if (process.env.QA_SAFETY_GUARD !== 'on') fail('Refusing to run without the QA safety preload (qa/safety/register.js).');
  const uri = process.env.MONGODB_URI as string;
  const parsed = guard.assertSafeMongoUri(uri);
  const hosts = parsed.hosts.map((h: { host: string; port: number }) => `${h.host.includes(':') ? `[${h.host}]` : h.host}:${h.port}`);
  return { uri, dbName: parsed.dbName, serverUri: `mongodb://${hosts.join(',')}/` };
}

async function withClient<T>(serverUri: string, fn: (c: MongoClient) => Promise<T>): Promise<T> {
  const client = await MongoClient.connect(serverUri, { serverSelectionTimeoutMS: 5000 });
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

async function listQaDatabases(client: MongoClient): Promise<string[]> {
  const { databases } = await client.db().admin().listDatabases({ nameOnly: true });
  return databases.map((d) => d.name).filter((n) => guard.QA_DB_NAME_RE.test(n));
}

/** Drop a QA database only if it is empty or carries this tool's marker. */
async function safeDrop(client: MongoClient, dbName: string): Promise<'dropped' | 'absent'> {
  guard.assertSafeMongoUri(`mongodb://127.0.0.1/${dbName}`); // name check, independent of the caller
  const existing = await client.db().admin().listDatabases({ nameOnly: true });
  if (!existing.databases.some((d) => d.name === dbName)) return 'absent';
  const db = client.db(dbName);
  const collections = await db.listCollections({}, { nameOnly: true }).toArray();
  if (collections.length) {
    const marker = await db.collection(MARKER_COLLECTION).findOne({ _id: MARKER_ID as unknown as never });
    if (!marker) {
      fail(`Database "${dbName}" has data but no QA marker; it was not created by QA tooling. Not dropping it.`);
    }
  }
  await db.dropDatabase();
  return 'dropped';
}

async function writeMarker(client: MongoClient, dbName: string, extra: Record<string, unknown>): Promise<void> {
  await client
    .db(dbName)
    .collection(MARKER_COLLECTION)
    .replaceOne(
      { _id: MARKER_ID as unknown as never },
      { purpose: 'EnterSkill automated QA only. Safe to drop.', createdBy: 'backend/test/qa-db/qaDb.ts', updatedAt: new Date(), ...extra },
      { upsert: true }
    );
}

function fixturePassword(): { password: string; generated: boolean } {
  const fromEnv = process.env.QA_FIXTURE_PASSWORD;
  if (fromEnv) {
    if (fromEnv.length < 12) fail('QA_FIXTURE_PASSWORD must be at least 12 characters.');
    return { password: fromEnv, generated: false };
  }
  return { password: `Qa-${crypto.randomBytes(12).toString('base64url')}-9`, generated: true };
}

async function seed(dbName: string, uri: string): Promise<void> {
  const fixtures = JSON.parse(fs.readFileSync(FIXTURES, 'utf8')) as { version: number; createdAt: string; users: FixtureUser[] };
  const { password, generated } = fixturePassword();
  const createdAt = new Date(fixtures.createdAt);

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  try {
    if (mongoose.connection.name !== dbName) fail(`Connected to "${mongoose.connection.name}", expected "${dbName}".`);
    await User.init(); // build indexes (unique email) so fixtures meet the real constraints
    for (const f of fixtures.users) {
      const doc = new User({
        _id: new mongoose.Types.ObjectId(f._id),
        name: f.name,
        email: f.email,
        password,
        role: f.role,
        isActive: f.isActive,
        isVerified: f.isVerified,
        emailVerifiedAt: f.isVerified ? createdAt : undefined,
        createdAt,
        updatedAt: createdAt,
      });
      await doc.save({ timestamps: false }); // runs schema validation and the password hashing hook
    }
  } finally {
    await mongoose.disconnect();
  }

  fs.mkdirSync(LOCAL_DIR, { recursive: true });
  const credentials = {
    $comment: 'Local QA fixture credentials. Git-ignored. Valid only for the loopback QA database below.',
    database: dbName,
    seededAt: new Date().toISOString(),
    password,
    users: Object.fromEntries(fixtures.users.map((u) => [u.key, { email: u.email, role: u.role, roleCode: u.roleCode }])),
  };
  fs.writeFileSync(CREDENTIALS_FILE, `${JSON.stringify(credentials, null, 2)}\n`, { mode: 0o600 });
  console.log(
    `[qa:db] seeded ${fixtures.users.length} users (fixtures v${fixtures.version}); ` +
      `password ${generated ? 'generated for this run' : 'from QA_FIXTURE_PASSWORD'} -> ${path.relative(REPO_ROOT, CREDENTIALS_FILE)}`
  );
}

async function main(): Promise<void> {
  const [command, flag] = process.argv.slice(2);
  const { uri, dbName, serverUri } = target();

  switch (command) {
    case 'status': {
      await withClient(serverUri, async (client) => {
        const qaDbs = await listQaDatabases(client);
        console.log(`[qa:db] target: ${dbName} on ${serverUri}`);
        console.log(`[qa:db] QA databases on this server: ${qaDbs.length ? qaDbs.join(', ') : '(none)'}`);
        if (qaDbs.includes(dbName)) {
          const db = client.db(dbName);
          const marker = await db.collection(MARKER_COLLECTION).findOne({ _id: MARKER_ID as unknown as never });
          console.log(`[qa:db] marker: ${marker ? 'present' : 'MISSING'}`);
          for (const { name } of await db.listCollections({}, { nameOnly: true }).toArray()) {
            console.log(`[qa:db]   ${name}: ${await db.collection(name).countDocuments()}`);
          }
        }
      });
      return;
    }
    case 'reset':
    case 'seed': {
      await withClient(serverUri, async (client) => {
        const result = await safeDrop(client, dbName);
        console.log(`[qa:db] ${dbName}: ${result === 'dropped' ? 'dropped' : 'did not exist'}`);
        await writeMarker(client, dbName, { command });
      });
      if (command === 'seed') {
        await seed(dbName, uri);
        await withClient(serverUri, (client) => writeMarker(client, dbName, { command, fixtures: 'qa/fixtures/users.json' }));
      }
      console.log(`[qa:db] ${command} complete: ${dbName}`);
      return;
    }
    case 'cleanup': {
      await withClient(serverUri, async (client) => {
        const names =
          flag === '--runs'
            ? (await listQaDatabases(client)).filter((n) => n.startsWith(`${dbName}_`))
            : [dbName];
        if (!names.length) console.log('[qa:db] nothing to clean up');
        for (const n of names) console.log(`[qa:db] ${n}: ${await safeDrop(client, n)}`);
      });
      const credentials = fs.existsSync(CREDENTIALS_FILE) ? JSON.parse(fs.readFileSync(CREDENTIALS_FILE, 'utf8')) : null;
      if (flag !== '--runs' && credentials?.database === dbName) fs.rmSync(CREDENTIALS_FILE);
      return;
    }
    default:
      fail('Usage: qaDb.ts <status|reset|seed|cleanup [--runs]>');
  }
}

main().catch((err) => {
  console.error(`[qa:db] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
