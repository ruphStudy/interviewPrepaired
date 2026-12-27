/**
 * Creates (or, with --promote-existing, promotes) a platform Super Admin account.
 *
 * QA-BL-003: there are NO built-in credentials, database or defaults. Everything comes from the operator:
 *
 *   SETUP_ADMIN_EMAIL=ops@company.example \
 *   SETUP_ADMIN_PASSWORD='<strong password>' \
 *   SETUP_ADMIN_MONGODB_URI='mongodb://127.0.0.1:27017/interview-coach-local' \
 *   node setup-admin.js [--name "Platform Admin"] [--promote-existing]
 *
 * Rules:
 *   - SETUP_ADMIN_EMAIL, SETUP_ADMIN_PASSWORD and SETUP_ADMIN_MONGODB_URI are required (the URI must name its
 *     database). The password is never accepted as a command-line argument (it would land in shell history and
 *     process listings) and is never printed.
 *   - The password must be strong: 12-128 characters with lower case, upper case, a digit and a symbol, and must not
 *     contain the email's local part or a well-known weak word.
 *   - Refuses to run when NODE_ENV is "production".
 *   - Never changes the password of an existing account. An existing non-admin account is only promoted when
 *     --promote-existing is given explicitly.
 */

const PASSWORD_MIN_LENGTH = 12;
const PASSWORD_MAX_LENGTH = 128;
const WEAK_PASSWORD_FRAGMENTS = ['password', 'admin', 'qwerty', '123456', 'letmein', 'welcome', 'changeme', 'interview'];
const EMAIL_PATTERN = /^[\w.+-]+@([\w-]+\.)+[\w-]{2,}$/;

class SetupAdminError extends Error {}

/** Returns a list of problems with the password (empty when acceptable). Never includes the password itself. */
function validateAdminPassword(password, email) {
  const problems = [];
  if (typeof password !== 'string' || password.length === 0) {
    return ['SETUP_ADMIN_PASSWORD is required'];
  }
  if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
    problems.push(`must be between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters`);
  }
  if (!/[a-z]/.test(password)) problems.push('must contain a lower-case letter');
  if (!/[A-Z]/.test(password)) problems.push('must contain an upper-case letter');
  if (!/\d/.test(password)) problems.push('must contain a digit');
  if (!/[^A-Za-z0-9]/.test(password)) problems.push('must contain a symbol');
  if (/\s/.test(password)) problems.push('must not contain whitespace');
  const lower = password.toLowerCase();
  if (WEAK_PASSWORD_FRAGMENTS.some((fragment) => lower.includes(fragment))) {
    problems.push('must not contain a common word such as "password" or "admin"');
  }
  const localPart = typeof email === 'string' ? email.split('@')[0].toLowerCase() : '';
  if (localPart.length >= 3 && lower.includes(localPart)) {
    problems.push('must not contain the email address');
  }
  return problems;
}

/** Reads and validates the operator-supplied configuration. Throws SetupAdminError on any problem. */
function readConfig(env, argv) {
  if ((env.NODE_ENV || '').trim().toLowerCase() === 'production') {
    throw new SetupAdminError('Refusing to run with NODE_ENV=production. Create production administrators through an audited, reviewed procedure.');
  }

  const args = argv.slice(2);
  if (args.some((arg) => arg === '--password' || arg.startsWith('--password='))) {
    throw new SetupAdminError('Passwords are never accepted on the command line. Set SETUP_ADMIN_PASSWORD in the environment instead.');
  }
  const known = new Set(['--promote-existing', '--name']);
  for (let i = 0; i < args.length; i++) {
    const flag = args[i].split('=')[0];
    if (!known.has(flag)) throw new SetupAdminError(`Unknown argument: ${flag}`);
    if (args[i] === '--name') i++; // skip its value
  }
  const nameIndex = args.indexOf('--name');
  const nameArg = args.find((arg) => arg.startsWith('--name='));
  const name = (nameArg ? nameArg.slice('--name='.length) : nameIndex >= 0 ? args[nameIndex + 1] : '') || 'Platform Admin';

  const email = (env.SETUP_ADMIN_EMAIL || '').trim().toLowerCase();
  if (!email) throw new SetupAdminError('SETUP_ADMIN_EMAIL is required.');
  if (!EMAIL_PATTERN.test(email)) throw new SetupAdminError('SETUP_ADMIN_EMAIL is not a valid email address.');

  const password = env.SETUP_ADMIN_PASSWORD || '';
  const problems = validateAdminPassword(password, email);
  if (problems.length > 0) {
    throw new SetupAdminError(`SETUP_ADMIN_PASSWORD is not acceptable: ${problems.join('; ')}.`);
  }

  const uri = (env.SETUP_ADMIN_MONGODB_URI || '').trim();
  if (!uri) throw new SetupAdminError('SETUP_ADMIN_MONGODB_URI is required (it must include the database name).');
  let dbName;
  try {
    const parsed = new URL(uri);
    if (parsed.protocol !== 'mongodb:' && parsed.protocol !== 'mongodb+srv:') throw new Error('protocol');
    dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  } catch {
    throw new SetupAdminError('SETUP_ADMIN_MONGODB_URI is not a valid MongoDB connection string.');
  }
  if (!dbName) throw new SetupAdminError('SETUP_ADMIN_MONGODB_URI must name the database explicitly (mongodb://host:port/<database>).');

  return { email, password, uri, dbName, name: name.trim().slice(0, 100), promoteExisting: args.includes('--promote-existing') };
}

/** Connection string with any credentials removed, for log output. */
function redactUri(uri) {
  try {
    const parsed = new URL(uri);
    parsed.username = '';
    parsed.password = '';
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return '<invalid uri>';
  }
}

async function setupAdminUser(config) {
  // Required lazily so that validating the configuration never loads a database driver.
  const { MongoClient } = require('mongodb');
  const bcrypt = require('bcryptjs');

  const client = new MongoClient(config.uri);
  try {
    await client.connect();
    console.log(`Connected to ${redactUri(config.uri)}`);
    const users = client.db(config.dbName).collection('users');

    const existing = await users.findOne({ email: config.email });
    if (!existing) {
      const hashedPassword = await bcrypt.hash(config.password, await bcrypt.genSalt(12));
      const now = new Date();
      const result = await users.insertOne({
        name: config.name,
        email: config.email,
        password: hashedPassword,
        role: 'admin',
        isActive: true,
        isVerified: true,
        preferences: { notifications: true, theme: 'auto' },
        stats: { totalInterviews: 0, completedInterviews: 0, averageScore: 0 },
        createdAt: now,
        updatedAt: now,
      });
      console.log(`Created Super Admin ${config.email} (id ${result.insertedId}). The password is the one you supplied; it is not shown.`);
      return;
    }

    if (existing.role === 'admin') {
      console.log(`${config.email} is already a Super Admin. Nothing changed (the existing password is never modified).`);
      return;
    }

    if (!config.promoteExisting) {
      throw new SetupAdminError(`${config.email} already exists as a non-admin account. Re-run with --promote-existing to promote it (its password is not changed).`);
    }
    await users.updateOne({ _id: existing._id }, { $set: { role: 'admin', updatedAt: new Date() } });
    console.log(`Promoted existing account ${config.email} to Super Admin. Its password was not changed.`);
  } finally {
    await client.close();
  }
}

async function main() {
  let config;
  try {
    config = readConfig(process.env, process.argv);
  } catch (error) {
    console.error(`setup-admin: ${error.message}`);
    process.exitCode = 1;
    return;
  }
  try {
    await setupAdminUser(config);
  } catch (error) {
    // Only the message — never the configuration (which holds the password).
    console.error(`setup-admin: ${error instanceof SetupAdminError ? error.message : 'failed: ' + (error && error.message)}`);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = { validateAdminPassword, readConfig, redactUri, SetupAdminError };
