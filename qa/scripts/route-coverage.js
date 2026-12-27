#!/usr/bin/env node
/**
 * Route coverage from recorded API-test traffic (QA Phase 2).
 *
 *   QA_ROUTE_HITS_DIR=<dir> npx jest --selectProjects api --setupFilesAfterEnv ...   (see docs/qa/README.md)
 *   node qa/scripts/route-coverage.js <hits-dir> [--out <file.json>]
 *
 * Each recorded request is matched to the inventory route it would reach
 * (method + path pattern; a literal segment beats a parameter, as in Express now
 * that QA-BL-045 is fixed). Reports, for every route: requests seen, 2xx answers,
 * and the distinct statuses. "Exercised successfully" means at least one 2xx.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const inventory = JSON.parse(fs.readFileSync(path.join(ROOT, 'qa/catalog/route-inventory.json'), 'utf8')).routes;

const args = process.argv.slice(2);
const hitsDir = args[0];
const outIdx = args.indexOf('--out');
const outFile = outIdx >= 0 ? args[outIdx + 1] : null;
if (!hitsDir || !fs.existsSync(hitsDir)) {
  console.error('Usage: route-coverage.js <hits-dir> [--out <file.json>]');
  process.exit(2);
}

const compiled = inventory.map((r) => {
  const segments = r.path.split('/');
  const params = segments.filter((s) => s.startsWith(':')).length;
  const re = new RegExp(`^${segments.map((s) => (s.startsWith(':') ? '[^/]+' : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/')}/?$`);
  return { ...r, re, params, key: `${r.method} ${r.path}` };
});

const stats = new Map(compiled.map((r) => [r.key, { method: r.method, path: r.path, guards: r.guards, requests: 0, ok: 0, statuses: {} }]));
let unmatched = 0;
for (const file of fs.readdirSync(hitsDir).filter((f) => f.endsWith('.jsonl'))) {
  for (const line of fs.readFileSync(path.join(hitsDir, file), 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const hit = JSON.parse(line);
    const candidates = compiled.filter((r) => r.method === hit.method && r.re.test(hit.path));
    if (!candidates.length) {
      unmatched += 1;
      continue;
    }
    candidates.sort((a, b) => a.params - b.params);
    const s = stats.get(candidates[0].key);
    s.requests += 1;
    if (hit.status >= 200 && hit.status < 300) s.ok += 1;
    s.statuses[hit.status] = (s.statuses[hit.status] || 0) + 1;
  }
}

const routes = [...stats.values()];
const isMutation = (r) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method);
const area = (p) => {
  const parts = p.split('/');
  if (p.startsWith('/api/v1/organizations/:organizationId/')) return `organizations/${parts[5]}`;
  if (p.startsWith('/api/v1/')) return parts[3];
  return p;
};
const summarize = (list) => ({
  routes: list.length,
  requested: list.filter((r) => r.requests > 0).length,
  succeeded: list.filter((r) => r.ok > 0).length,
});
const byArea = {};
for (const r of routes) (byArea[area(r.path)] = byArea[area(r.path)] || []).push(r);

const report = {
  total: summarize(routes),
  mutations: summarize(routes.filter(isMutation)),
  reads: summarize(routes.filter((r) => !isMutation(r))),
  unmatchedRequests: unmatched,
  byArea: Object.fromEntries(Object.entries(byArea).sort().map(([k, v]) => [k, summarize(v)])),
  routes: routes.map((r) => ({ route: `${r.method} ${r.path}`, area: area(r.path), guards: r.guards, requests: r.requests, ok: r.ok, statuses: r.statuses })),
};

if (outFile) fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
const pct = (s) => (s.routes ? ((100 * s.succeeded) / s.routes).toFixed(1) : '0.0');
console.log(`[route-coverage] routes with a 2xx: ${report.total.succeeded}/${report.total.routes} (${pct(report.total)}%); requested at all: ${report.total.requested}`);
console.log(`[route-coverage] mutations with a 2xx: ${report.mutations.succeeded}/${report.mutations.routes} (${pct(report.mutations)}%); reads: ${report.reads.succeeded}/${report.reads.routes} (${pct(report.reads)}%)`);
console.log(`[route-coverage] unmatched requests: ${unmatched}`);
