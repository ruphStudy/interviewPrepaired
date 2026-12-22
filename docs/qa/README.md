# EnterSkill QA documentation

This folder is the project's QA record: what the product does, what is tested, what is planned and what is broken. Everything except this README is generated from the catalog in [`qa/catalog`](../../qa/catalog) and checked in CI, so the documents cannot drift from the automation.

| Document | What it answers |
| --- | --- |
| [Functionality inventory](functionality-inventory.md) | What the product does: modules, endpoints, screens, roles, permission matrix, account and organization states |
| [Master test case inventory](test-case-inventory.md) | Which test cases exist or are planned, with permanent IDs, priority, role, layer and automation status |
| [Coverage matrix](coverage-matrix.md) | How much of each module is covered today, the recorded coverage baseline, and every existing test file by module |
| [QA backlog](backlog.md) | Confirmed security issues, defects and test-infrastructure work, prioritized, with root cause and fix for each. S1 (candidate account linking) was fixed in Phase 1A; QA-BL-046 and QA-BL-047 need a recorded decision before production |
| [Implementation roadmap](roadmap.md) | The QA phases, effort, status, exit criteria, what each phase delivered and the remaining gaps |
| [Test execution](test-execution.md) | The latest run: per project and per case, with steps, expected and actual results, and every failing case (open defects) |
| [Permission matrix](permission-matrix.md) | Every backend route with its guard chain, and which identity each chain lets through, generated from the live route stack |

## Keeping the documents in sync

1. Change the source in `qa/catalog/*.json`, never the generated `.md` files.
2. Run `npm run qa:docs` to regenerate them.
3. `npm run qa:docs:check` (run in CI) fails when:
   - a test file is added or removed without being listed in `qa/catalog/existing-tests.json`;
   - a test uses a case ID (`TC-…`) that is not in `qa/catalog/test-cases.json`;
   - a case marked automated names a file that does not exist or does not contain its ID;
   - a backlog item links to a case that does not exist;
   - S1 is no longer a launch-blocking P0 while it is unfixed;
   - any generated document differs from what the catalog produces.
4. After a full backend run, refresh the baseline and the per-case results:
   `cd backend && npx jest --ci --selectProjects unit api --coverage --json --outputFile=../qa/reports/main.json` and
   `npx jest --ci --selectProjects defects --json --outputFile=../qa/reports/defects.json`, then from the root
   `node qa/scripts/docs.js baseline --jest qa/reports/main.json --label "<what changed>"`,
   `node qa/scripts/docs.js results --jest qa/reports/main.json --jest qa/reports/defects.json` and `npm run qa:docs`.
   The previous baseline's totals are kept in `history` for comparison.
5. When a route or guard changes, the permission-matrix test fails until the inventory is regenerated:
   `QA_UPDATE_ROUTE_INVENTORY=1 npm run test:backend:api`, then review the diff of `qa/catalog/route-inventory.json`.

Automated tests carry their case ID in the test title, for example `it('[TC-QA-SAFETY-005] blocks fetch to the OpenAI API', …)`, or in a `// Catalog: TC-…` comment at the top of the file.

## Test safety

Every automated run is isolated from development data, production and paid services. The guard lives in [`qa/safety/guard.js`](../../qa/safety/guard.js) and is applied automatically:

| Risk | Control | Verified by |
| --- | --- | --- |
| Production database | MongoDB must be loopback (`127.0.0.1`, `localhost`, `::1`); `mongodb+srv://` is refused; `MONGODB_URI_PROD` must be empty | `TC-QA-SAFETY-001`, `-007`, `-101`, `-102`, `-108` |
| Development data | The database name must end in `_qa` or `_qa_<run>`; `interview-coach` and system databases are refused by name. QA tooling only drops a database that carries its own marker document | `TC-QA-SAFETY-102`, `-104`; drop refusal checked in Phase 0 |
| Paid OpenAI calls | The key is replaced with an inert `sk-qa-offline-…` value and the SDK base URL is pinned to loopback; outbound network is blocked | `TC-QA-SAFETY-003`, `-005`, `-109` |
| Live payments | Razorpay keys are cleared; a `rzp_live_` key is refused | `TC-QA-SAFETY-004`, `-105`, `-006` |
| Real email | The Resend key is cleared and `EMAIL_DEV_MODE=true` selects the console provider | `TC-QA-SAFETY-004`, `-105`, `-006` |
| Developer secrets | `backend/.env` is never read by tests or QA processes (`dotenv` is made inert) | `TC-QA-SAFETY-002`, `-107` |
| Anything missed | Every non-loopback TCP or TLS connection is refused for the whole process | `TC-QA-SAFETY-005`, `-006`, `-007`, `-106`, `-109` |

Where it applies:

- **Backend Jest:** `backend/jest.config.js` loads `backend/test/setup/qaSafety.setup.js` before every test file and maps `dotenv` to an inert stub.
- **Backend API tests (Phase 1):** the `api` and `defects` Jest projects start their own MongoDB in memory (`mongodb-memory-server`, MongoDB 7.0.21, `127.0.0.1`, random port) and a local OpenAI mock. Each test file gets its own `api_qa_…` database; before any test runs, the setup proves it is connected to that run's in-memory server (a random marker written at start-up) and refuses port 27017. The database is dropped when the file ends and the server is stopped when the run ends. Emails are captured from the console provider; nothing is sent.
- **QA processes** (QA database tool, QA backend): started with `node -r qa/safety/register.js`, which applies the same rules before any application code loads, and exits with code 78 if the configuration is unsafe.
- **Phases 3 and 4:** Vitest and Playwright setup will call the same module.

## QA database and fixtures

The QA database is `enterskill_qa` on the local MongoDB (override with `QA_MONGODB_URI`, which is validated by the same rules). It is separate from the development database `interview-coach` and from every other database on the server.

| Command (repo root) | What it does |
| --- | --- |
| `npm run qa:db:status` | Shows the guard checks, QA databases on the server and collection counts |
| `npm run qa:db:seed` | Drops and recreates `enterskill_qa` (marker-checked), then loads `qa/fixtures/users.json` |
| `npm run qa:db:reset` | Drops and recreates it empty except for the marker |
| `npm run qa:db:cleanup` | Drops it (marker-checked) and removes the local credentials file |
| `npm run qa:db:cleanup:runs` | Drops every per-run `enterskill_qa_<run>` database that carries the marker |
| `npm run qa:backend` | Starts the real backend on port 3101 against the QA database, under the guard |

Fixtures are deterministic: fixed IDs, names, `@qa.example.com` emails and timestamps. Passwords are never stored in the repository: each seed generates one (or uses `QA_FIXTURE_PASSWORD`) and writes it to `qa/.local/fixture-credentials.json`, which is git-ignored.

## Commands

| Command (repo root) | Runs |
| --- | --- |
| `npm test` | QA safety self-tests, then the backend unit and API tests |
| `npm run test:backend:api` | Backend API tests only (in-memory MongoDB, OpenAI mock) |
| `npm run test:backend:defects` | Regression tests for every confirmed defect. **Fails while any of them is open**, by design; fixed ones must keep passing |
| `npm run qa:openai-mock` | Starts the deterministic OpenAI mock on 127.0.0.1:4010 (for `qa:backend`) |
| `npm run qa` | Secret scan, safety self-tests, docs sync check, backend tests, defect regressions |
| `npm run ci` | Everything CI runs: scan, safety, docs check, lint ratchet, typecheck, backend tests with coverage, builds, defect regressions |
| `npm --prefix backend run test:unit` / `test:api` / `test:defects` / `test:all` | Single Jest projects, or all three |
| `npm run typecheck` / `lint` / `build` | Backend and frontend together (`:backend` and `:frontend` variants exist) |
| `npm run qa:scan` | Secret, machine-path and private-email scan of tests, QA files and docs |
| `npm run qa:docs` / `qa:docs:check` | Regenerate or verify this folder |
