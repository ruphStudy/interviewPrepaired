#!/usr/bin/env node
/**
 * Lint ratchet: the existing lint debt stays documented and non-blocking, but no
 * new lint error may be introduced.
 *
 *   node qa/scripts/lint-ratchet.js check    fail if any file has more errors of a rule than the baseline
 *   node qa/scripts/lint-ratchet.js update   rewrite qa/lint-baseline.json from the current state
 *
 * The baseline (qa/lint-baseline.json) counts errors per file and rule. Fixing
 * errors lowers the counts (run `update` to lock the improvement in); adding an
 * error anywhere fails `check`. Raising the baseline is a reviewed change to that
 * file, never automatic. Warnings are not counted. No dependencies.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const BASELINE = path.join(ROOT, 'qa', 'lint-baseline.json');

const PACKAGES = {
  backend: ['src/**/*.ts', 'test/**/*.ts'],
  frontend: ['.', '--ext', 'ts,tsx', '--report-unused-disable-directives'],
};

function lint(pkg) {
  const cwd = path.join(ROOT, pkg);
  const bin = path.join(cwd, 'node_modules', '.bin', 'eslint');
  const r = spawnSync(bin, [...PACKAGES[pkg], '-f', 'json'], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (!r.stdout || !r.stdout.trim().startsWith('[')) {
    throw new Error(`eslint did not produce results for ${pkg}:\n${r.stderr || r.stdout}`);
  }
  const counts = {};
  for (const file of JSON.parse(r.stdout)) {
    const rel = path.relative(ROOT, file.filePath).split(path.sep).join('/');
    for (const m of file.messages) {
      if (m.severity !== 2) continue;
      const key = `${rel} :: ${m.ruleId || 'eslint (directive or parse)'}`;
      counts[key] = (counts[key] || 0) + 1;
    }
  }
  return counts;
}

const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);

function main() {
  const cmd = process.argv[2];
  const current = Object.fromEntries(Object.keys(PACKAGES).map((p) => [p, lint(p)]));

  if (cmd === 'update') {
    const sorted = Object.fromEntries(
      Object.entries(current).map(([p, c]) => [p, Object.fromEntries(Object.entries(c).sort(([a], [b]) => a.localeCompare(b)))])
    );
    fs.writeFileSync(
      BASELINE,
      `${JSON.stringify({ $comment: 'Lint error baseline (errors per file and rule). Lower is better. See qa/scripts/lint-ratchet.js.', ...sorted }, null, 2)}\n`
    );
    console.log(`[lint:ratchet] baseline written: ${Object.entries(current).map(([p, c]) => `${p} ${sum(c)} errors`).join(', ')}`);
    return;
  }
  if (cmd !== 'check') {
    console.error('Usage: lint-ratchet.js <check|update>');
    process.exit(2);
  }

  const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
  const added = [];
  let improved = 0;
  for (const [pkg, counts] of Object.entries(current)) {
    const base = baseline[pkg] || {};
    for (const [key, n] of Object.entries(counts)) {
      const allowed = base[key] || 0;
      if (n > allowed) added.push(`${key}: ${n} error(s), baseline ${allowed}`);
    }
    for (const [key, n] of Object.entries(base)) if ((counts[key] || 0) < n) improved += n - (counts[key] || 0);
  }
  const summary = Object.entries(current)
    .map(([p, c]) => `${p} ${sum(c)} errors (baseline ${sum(baseline[p] || {})})`)
    .join(', ');
  if (added.length) {
    console.error(`[lint:ratchet] FAILED: ${added.length} new lint error group(s). ${summary}`);
    for (const a of added) console.error(`  ${a}`);
    console.error('Fix the new errors. The baseline is only for errors that existed before QA Phase 0.');
    process.exit(1);
  }
  console.log(`[lint:ratchet] OK: no new lint errors. ${summary}.${improved ? ` ${improved} baseline error(s) fixed: run \`npm run lint:ratchet:update\` to lock that in.` : ''}`);
}

main();
