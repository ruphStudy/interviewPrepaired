# EnterSkill QA documentation

This folder is the project's QA record: what the product does, what is tested, what is planned and what is broken. Everything except this README is generated from the catalog in [`qa/catalog`](../../qa/catalog) and checked in CI, so the documents cannot drift from the automation.

| Document | What it answers |
| --- | --- |
| [Functionality inventory](functionality-inventory.md) | What the product does: modules, endpoints, screens, roles, permission matrix, account and organization states |
| [Master test case inventory](test-case-inventory.md) | Which test cases exist or are planned, with permanent IDs, priority, role, layer and automation status |
| [Coverage matrix](coverage-matrix.md) | How much of each module is covered today, the recorded coverage baseline, and every existing test file by module |
| [QA backlog](backlog.md) | Confirmed security issues, defects and test-infrastructure work, prioritized. S1 (candidate account linking) is a launch-blocking P0 |
| [Implementation roadmap](roadmap.md) | The QA phases, effort, status, exit criteria and acceptance criteria |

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
4. After a full backend run, refresh the baseline:
   `cd backend && npx jest --ci --coverage --json --outputFile=../qa/reports/jest-results.json`, then
   `node qa/scripts/docs.js baseline --jest qa/reports/jest-results.json` and `npm run qa:docs`.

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
| `npm test` | QA safety self-tests, then the backend Jest suite |
| `npm run qa` | Secret scan, safety self-tests, docs sync check, backend tests |
| `npm run ci` | Everything CI runs: scan, safety, docs check, typecheck, backend tests with coverage, builds |
| `npm run typecheck` / `lint` / `build` | Backend and frontend together (`:backend` and `:frontend` variants exist) |
| `npm run qa:scan` | Secret, machine-path and private-email scan of tests, QA files and docs |
| `npm run qa:docs` / `qa:docs:check` | Regenerate or verify this folder |
