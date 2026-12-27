#!/usr/bin/env node
/**
 * Test-asset secret and private-data scanner (QA Phase 0).
 *
 * Scans test sources, QA tooling, fixtures and QA docs for:
 *   - credentials (OpenAI, Razorpay live, AWS, Resend, GitHub, Slack, Sentry, private keys, JWTs)
 *   - database URIs that carry credentials or point at a hosted cluster
 *   - machine-specific paths (home folders)
 *   - email addresses on domains that are not reserved for testing
 *
 * Exit code 1 when any finding is reported. No dependencies; safe to run in CI.
 *
 * Usage: node qa/scripts/scan-secrets.js [path ...]
 */
'use strict';

const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const DEFAULT_TARGETS = [
  'backend/src', // only test files are scanned inside src (see isTestAsset)
  'backend/test',
  'frontend/src',
  'qa',
  'docs/qa',
  '.github',
];

// '.e2e-runs' and '.build' are git-ignored per-run output of the QA Playwright stacks (qa/ui/.gitignore): logs and
// stack.json with local paths, never committed (QA Phase 5).
const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', 'reports', 'test-results', '.git', 'storage-dev', 'storage-qa', '.e2e-runs', '.build']);
const TEXT_EXT = new Set(['.ts', '.tsx', '.js', '.cjs', '.mjs', '.json', '.md', '.yml', '.yaml', '.env', '.example', '.txt', '.csv']);

/** Inside application source folders only test assets are in scope. */
function isTestAsset(rel) {
  if (/(^|\/)(__tests__|__mocks__|fixtures)\//.test(rel)) return true;
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(rel)) return true;
  return !/^(backend|frontend)\/src\//.test(rel);
}

const RULES = [
  { id: 'openai-key', re: /\bsk-(?:proj|svcacct|admin|live)-[A-Za-z0-9_-]{16,}/g },
  { id: 'openai-legacy-key', re: /\bsk-[A-Za-z0-9]{40,}\b/g },
  { id: 'razorpay-live-key', re: /\brzp_live_[A-Za-z0-9]{6,}/g },
  { id: 'aws-access-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { id: 'private-key-block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { id: 'resend-key', re: /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}/g },
  { id: 'github-token', re: /\b(?:ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{20,}/g },
  { id: 'slack-token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { id: 'sentry-dsn', re: /https:\/\/[a-f0-9]{32}@[a-z0-9.-]+\/\d+/g },
  { id: 'jwt', re: /\beyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{20,}/g },
  { id: 'mongodb-srv-uri', re: /mongodb\+srv:\/\/[^\s'"`]+/g },
  { id: 'mongodb-uri-with-credentials', re: /mongodb:\/\/[^\s'"`/@]+:[^\s'"`/@]+@[^\s'"`]+/g },
  { id: 'home-directory-path', re: /(?:\/Users\/[A-Za-z0-9._-]+\/|\/home\/[A-Za-z0-9._-]+\/|[A-Z]:\\Users\\[A-Za-z0-9._-]+\\)/g },
];

// Domains reserved for documentation and testing (RFC 2606 / RFC 6761) plus loopback.
const SAFE_EMAIL_DOMAIN = /(^|\.)(example\.(com|org|net)|test|invalid|localhost|local)$/i;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)\b/g;

/**
 * Reviewed exceptions. Every entry needs a reason; keep this list short.
 * Matching is by rule id + exact matched text.
 */
const ALLOW = [
  {
    rule: 'non-reserved-email',
    text: 'sales@enterskill.com',
    reason:
      'QA Phase 3: the product\'s own Contact Sales mailto link on the employer and institute billing pages ' +
      '(EmployerBillingPage, InstituteBillingPage); frontend tests assert the rendered href. No mail is sent.',
  },
  {
    rule: 'non-reserved-email',
    text: 'someone@deleted.inv',
    reason:
      'QA-BL-129 (Phase 2D): tests that the legacy deletion placeholder domain deleted.inv, used by rows written before ' +
      'Phase 2D, is still recognised and refused for live accounts; deleted.inv is never a deliverable address.',
  },
  {
    rule: 'non-reserved-email',
    text: 'deleted.abc@deleted.inv',
    reason:
      'QA-BL-129 (Phase 2D): tests that the legacy deletion placeholder domain deleted.inv, used by rows written before ' +
      'Phase 2D, is still recognised and refused for live accounts; deleted.inv is never a deliverable address.',
  },
  {
    rule: 'non-reserved-email',
    text: 'a@notdeleted.inv',
    reason:
      'QA-BL-129 (Phase 2D): negative case proving that only the exact placeholder domains are reserved (a look-alike ' +
      'domain is not treated as a deletion placeholder). Not a real address; never sent.',
  },
  {
    rule: 'non-reserved-email',
    text: 'a@deleted.in',
    reason:
      'QA-BL-129 (Phase 2D): negative case proving that only the exact placeholder domains are reserved (a look-alike ' +
      'domain is not treated as a deletion placeholder). Not a real address; never sent.',
  },
  {
    rule: 'mongodb-uri-with-credentials',
    text: 'mongodb://qa-fake-user:qa-fake-password@db.example.com:27017/app',
    reason:
      'TC-ADM-SETUP-003 proves setup-admin.js redacts credentials before logging a connection string, which needs a URI ' +
      'with credentials in it; these are labelled fakes on a reserved domain (Phase 2C, QA-BL-003).',
  },
  {
    rule: 'non-reserved-email',
    text: 'deleted.candidate-1@deleted.inv',
    reason:
      'Asserts the exact anonymized address produced by EmployerCandidateService (`deleted.<id>@deleted.inv`). ' +
      'Changing the test would break the assertion; the product domain itself is tracked as QA-BL-019.',
  },
];

function walk(abs, out) {
  let st;
  try {
    st = fs.statSync(abs);
  } catch {
    return;
  }
  if (st.isDirectory()) {
    if (SKIP_DIRS.has(path.basename(abs))) return;
    for (const name of fs.readdirSync(abs)) walk(path.join(abs, name), out);
    return;
  }
  const ext = path.extname(abs);
  if (!TEXT_EXT.has(ext) && !path.basename(abs).startsWith('.env')) return;
  out.push(abs);
}

function scanFile(abs, { text: given, allFiles = false } = {}) {
  const rel = path.relative(REPO_ROOT, abs).split(path.sep).join('/');
  if (!allFiles && !isTestAsset(rel)) return [];
  if (rel === 'qa/scripts/scan-secrets.js') return []; // contains the patterns themselves
  const text = given !== undefined ? given : fs.readFileSync(abs, 'utf8');
  const findings = [];
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    for (const rule of RULES) {
      rule.re.lastIndex = 0;
      let m;
      while ((m = rule.re.exec(line))) {
        if (ALLOW.some((a) => a.rule === rule.id && a.text === m[0])) continue;
        findings.push({ file: rel, line: i + 1, rule: rule.id, match: redact(m[0]) });
      }
    }
    EMAIL_RE.lastIndex = 0;
    let e;
    while ((e = EMAIL_RE.exec(line))) {
      const domain = e[1];
      if (SAFE_EMAIL_DOMAIN.test(domain)) continue;
      if (/\.(png|jpe?g|svg|gif|webp)$/i.test(domain)) continue; // asset@2x.png style names
      if (ALLOW.some((a) => a.rule === 'non-reserved-email' && a.text === e[0])) continue;
      findings.push({ file: rel, line: i + 1, rule: 'non-reserved-email', match: e[0] });
    }
  });
  return findings;
}

function redact(s) {
  if (s.length <= 12) return s;
  return `${s.slice(0, 8)}…(${s.length} chars)`;
}

/** Scan the staged version (git index) of every staged text file, application code included. */
function scanStaged() {
  const { execFileSync } = require('child_process');
  const git = (...a) => execFileSync('git', a, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const names = git('diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z').split('\0').filter(Boolean);
  const findings = [];
  let scanned = 0;
  for (const name of names) {
    const ext = path.extname(name);
    if (!TEXT_EXT.has(ext) && !path.basename(name).startsWith('.env') && !['.gitignore', '.dockerignore'].includes(path.basename(name))) continue;
    if (/(^|\/)\.env(\.|$)/.test(name) && !name.endsWith('.example')) {
      findings.push({ file: name, line: 0, rule: 'env-file-staged', match: name });
      continue;
    }
    scanned++;
    findings.push(...scanFile(path.join(REPO_ROOT, name), { text: git('show', `:${name}`), allFiles: true }));
  }
  return { findings, scanned };
}

function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--staged') {
    const { findings, scanned } = scanStaged();
    if (findings.length) {
      console.error(`[qa:scan --staged] ${findings.length} finding(s) in ${scanned} staged file(s):`);
      for (const f of findings) console.error(`  ${f.file}:${f.line}  ${f.rule}  ${f.match}`);
      process.exit(1);
    }
    console.log(`[qa:scan --staged] OK: ${scanned} staged file(s) contain no secrets, machine paths, env files or non-reserved emails.`);
    return;
  }
  const targets = (args.length ? args : DEFAULT_TARGETS).map((t) => path.resolve(REPO_ROOT, t));
  const files = [];
  for (const t of targets) walk(t, files);
  const findings = files.flatMap(scanFile);
  const scanned = files.filter((f) => isTestAsset(path.relative(REPO_ROOT, f).split(path.sep).join('/'))).length;
  if (findings.length) {
    console.error(`[qa:scan] ${findings.length} finding(s) in ${scanned} scanned file(s):`);
    for (const f of findings) console.error(`  ${f.file}:${f.line}  ${f.rule}  ${f.match}`);
    console.error('\nReplace real-looking values with labelled fakes (for example sk-test-key, rzp_test_key) and');
    console.error('use @example.com addresses. Add an ALLOW entry only with a written reason.');
    process.exit(1);
  }
  console.log(`[qa:scan] OK: no secrets, machine paths or non-reserved emails in ${scanned} test/QA file(s).`);
}

if (require.main === module) main();

module.exports = { scanFile, RULES, SAFE_EMAIL_DOMAIN };
