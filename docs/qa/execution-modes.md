# QA execution modes

How to run the EnterSkill test suites without exhausting a developer machine, and which mode each situation needs.
Introduced in QA-5B. The modes only choose **which** tests run and **how many processes** run them at once. They do
not change any test, assertion, timeout, retry count or quality gate, and every test case ID stays in its suite.

## Choose a mode

| Mode | Command (repo root) | What runs | Typical duration* | Use it for |
|---|---|---|---|---|
| Smoke | `npm run qa:mode:smoke` | Secret scan, safety self-test, docs sync, typecheck, lint ratchet, 9 E2E tests (harness, role page-health, auth) on 1 worker | 5–8 min | Every working session, before handing work over |
| Targeted regression | See [Targeted regression](#targeted-regression) | Only the files or case IDs touched by a change, plus their direct consumers | 1–15 min | Verifying a fix or a feature |
| Full functional | `npm run qa:mode:functional` | Backend unit + API (2 workers, coverage), backend defects, frontend Vitest (coverage) and defects, full E2E on 1 worker | 30–40 min | End of a phase, before merge |
| Full visual | `npm run qa:mode:visual` | All 2,210 QA-4 visual, responsive and accessibility tests, 5 viewports, 2 workers | 15–25 min | UI changes across many screens; before release |
| Release acceptance | `npm run qa:mode:release` | All of the above in sequence plus both builds and the `qa/ui` typecheck | 60–80 min | Release candidate sign-off only |

\* On the reference 16 GB machine when it is idle, awake and on mains power. The recorded QA-4 visual baseline is
739 s for 2,210 tests on 4 workers.

Run **one** mode at a time. Never start a second heavy suite (backend API, E2E or visual) while one is running.

## Targeted regression

Pick the narrowest selector that still covers the change, then widen to the direct consumers.

```bash
# Backend: paths FIRST, then the project. (`--selectProjects api <path>` silently runs the whole project.)
cd backend && npx jest test/api/billing/creditIdempotency.api.test.ts --selectProjects=api --maxWorkers=2

# Frontend: files or a name pattern
cd frontend && npx vitest run src/__tests__/ws6/qa5-institute-archived-readonly.test.tsx
cd frontend && npx vitest run -t "TC-QA5A-INST"

# E2E: one spec file or case IDs, one worker
cd qa/ui && QA_E2E_WORKERS=1 npx playwright test -c playwright.e2e.config.ts e2e/specs/account.e2e.spec.ts
cd qa/ui && QA_E2E_WORKERS=1 npx playwright test -c playwright.e2e.config.ts --grep "TC-E2E-AUTH-016"

# Visual: only the screens a change touches, all viewports, 1–2 workers
cd qa/ui && QA_UI_WORKERS=2 npx playwright test --grep "TC-UI-INST-0(20|21)\]"
cd qa/ui && QA_UI_WORKERS=2 npx playwright test specs/institute.spec.ts --project=desktop-1440
```

Visual smoke (37 tests: public pages and app shell, desktop only): `npm run test:ui:smoke`.

## Resource rules for the reference machine (16 GB)

| Runner | Setting | Why |
|---|---|---|
| Backend Jest | `--maxWorkers=2` (`test:backend:constrained`); `--maxWorkers=1` under memory pressure | Each API worker runs its own in-memory MongoDB plus coverage instrumentation |
| Backend Jest | `workerIdleMemoryLimit: '1536MB'` in `backend/jest.config.js` | Recycles a worker whose heap has grown, instead of letting it reach the 4 GB V8 limit |
| Frontend Vitest | Default (forks pool, up to 4) | 1,453 tests finish in about 90 s; no pressure observed |
| E2E Playwright | `QA_E2E_WORKERS=1` (script default) | Each run starts a real backend, an in-memory MongoDB and a browser |
| Visual Playwright | `QA_UI_WORKERS=2` (script default; config default stays 4 for CI) | Five viewports of Chromium; 4 workers starve a busy laptop |

Before a long run (full visual or release acceptance):

1. Close the iOS simulator and other heavy apps. Check `uptime`: the 1-minute load average should be below the core count.
2. Keep the machine awake: `caffeinate -i npm run qa:mode:visual` (macOS). The run must not span sleep.
3. Confirm no earlier QA process or port is still in use: `lsof -nP -iTCP:4317 -iTCP:4400-4402 -sTCP:LISTEN`.
4. After the run, stop anything you started and confirm the ports are free.

Override the defaults only downwards on a busy machine (for example `QA_UI_WORKERS=1`). CI keeps its own
settings (`npm run ci`, `--maxWorkers=50%`).

## Why these modes exist: QA-5 stability findings

| Symptom (QA-5) | Evidence | Cause | Remedy |
|---|---|---|---|
| Visual suite took 8.5 h (30,574 s) instead of about 12 min; tests ran 691–1,026 s against a 60 s timeout; one browser launch timed out at 180 s | `qa/reports/ui/results*.json` durations; load average 13–19 with no QA process running | Host starvation, not the application: system network daemons (`airportd` ~60% CPU, `mDNSResponder`, `WiFiAgent`), an iOS simulator, the IDE, and the run spanning overnight sleep or throttling, with 4 Chromium workers on top | Run one heavy suite at a time on 2 workers, keep the machine awake, check the load first. The 76 failures passed when rerun on an idle machine; none were product defects. Timeouts were **not** raised. |
| Two backend API suites killed (SIGTERM) during the coverage run | `FATAL ERROR: Ineffective mark-compacts near heap limit … JavaScript heap out of memory` after 947 s, heap 4,033 MB | One long-lived Jest worker accumulated heap across many suites (coverage instrumentation, per-suite in-memory MongoDB, Mongoose models) | `workerIdleMemoryLimit` recycles the worker; `--maxWorkers=2` (or 1). Both suites passed alone (9/9). |
| An E2E run stalled for 6 minutes, then failed | E6 run log; same load-average pattern | Machine starvation while another heavy suite was running | E2E defaults to 1 worker; never run two heavy suites together |
| A targeted backend check ran the whole API project (22 min) | QA-5 A-3 log | `--selectProjects api <path>` treats the path as the project argument list | Always write paths first: `npx jest <paths> --selectProjects=api` |

Nothing in this list was fixed by adding retries, raising timeouts, skipping tests or loosening comparisons:
Playwright `retries` stays 0, and timeouts, screenshot tolerances and the lint baseline are unchanged.

## What the full visual suite still requires

The QA-5B closure ran only the visual cases whose screens changed. A complete visual run (`npm run qa:mode:visual`) is
still required before release acceptance, on an idle machine following the checklist above, so that all 2,210 results
are recorded in one run. The QA-4 record (2,210/2,210) remains the latest complete one.
