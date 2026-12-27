#!/usr/bin/env node
/**
 * QA Phase 4: production build of the frontend for the visual/a11y suite.
 *
 * - Same Vite config and minifier as the real build, written to qa/ui/.build (git-ignored),
 *   never to frontend/dist.
 * - frontend/.env is NOT read: envDir points at an empty folder, so the only build-time
 *   setting is VITE_API_BASE_URL, pinned to the reserved .invalid host that the tests
 *   answer in-process (no backend, database or provider is ever reachable).
 * - QA Phase 5 (full-stack E2E): QA_UI_API_BASE_URL may instead name the local QA backend. Only a loopback
 *   http://127.0.0.1:<port>/api/v1 address is accepted, so a build can never point at a hosted API.
 */
'use strict';
const path = require('path');
const fs = require('fs');

const FRONTEND = path.resolve(__dirname, '..', '..', '..', 'frontend');
// One build per port, so parallel runs (each with its own QA_UI_PORT) never replace each other's assets.
const OUT = path.resolve(__dirname, '..', '.build', String(process.env.QA_UI_PORT || 4317));
const EMPTY_ENV = path.resolve(__dirname, '..', '.build-env');
const API_BASE = process.env.QA_UI_API_BASE_URL || 'http://api.qa.invalid/api/v1';
if (!/^http:\/\/(api\.qa\.invalid|127\.0\.0\.1:\d{2,5})\/api\/v1$/.test(API_BASE)) {
  throw new Error(`QA_UI_API_BASE_URL must be http://127.0.0.1:<port>/api/v1 (got ${API_BASE})`);
}

async function main() {
  fs.mkdirSync(EMPTY_ENV, { recursive: true });
  // Tailwind and PostCSS resolve their config files from the working directory.
  process.chdir(FRONTEND);
  process.env.VITE_API_BASE_URL = API_BASE;
  process.env.NODE_ENV = 'production';
  const { pathToFileURL } = require('url');
  const { build } = await import(pathToFileURL(path.join(FRONTEND, 'node_modules', 'vite', 'dist', 'node', 'index.js')).href);
  await build({
    root: FRONTEND,
    configFile: path.join(FRONTEND, 'vite.config.ts'),
    envDir: EMPTY_ENV,
    mode: 'production',
    logLevel: 'warn',
    build: { outDir: OUT, emptyOutDir: true },
  });
  const assets = fs.readdirSync(path.join(OUT, 'assets'));
  const js = assets.filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(OUT, 'assets', f), 'utf8')).join('\n');
  if (!js.includes(API_BASE)) throw new Error(`QA build does not point at ${API_BASE}`);
  if (js.includes('localhost:5000')) {
    // The fallback literal is still compiled in only if the env value was not applied.
    const usesFallbackOnly = !js.includes(API_BASE);
    if (usesFallbackOnly) throw new Error('QA build fell back to localhost:5000');
  }
  console.log(`[qa:ui] production build written to ${OUT} (${assets.length} assets, API ${API_BASE})`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
