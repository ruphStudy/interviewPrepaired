# EnterSkill QA documentation

This folder is the project's QA record: what the product does, what is tested, what is planned and what is broken. Everything except this README and the migration runbook is generated from the catalog in [`qa/catalog`](../../qa/catalog) and checked in CI, so the documents cannot drift from the automation.

| Document | What it answers |
| --- | --- |
| [Functionality inventory](functionality-inventory.md) | What the product does: modules, endpoints, screens, roles, permission matrix, account and organization states |
| [Master test case inventory](test-case-inventory.md) | Which test cases exist or are planned, with permanent IDs, priority, role, layer and automation status |
| [Coverage matrix](coverage-matrix.md) | How much of each module is covered today, the recorded coverage baseline, and every existing test file by module |
| [QA backlog](backlog.md) | Confirmed security issues, defects and test-infrastructure work, prioritized, with root cause and fix for each. S1 (candidate account linking) was fixed in Phase 1A; QA-BL-046 and QA-BL-047 need a recorded decision before production |
| [Implementation roadmap](roadmap.md) | The QA phases, effort, status, exit criteria, what each phase delivered and the remaining gaps |
| [Test execution](test-execution.md) | The latest run: per project and per case, with steps, expected and actual results, and every failing case (open defects) |
| [Migration runbook](migration-runbook.md) | How to run the five controlled migrations: prerequisites, order, verification, recovery and rollback (hand-written, Phase 2D) |
| [Execution modes](execution-modes.md) | Smoke, targeted regression, full functional, full visual and release acceptance: commands, worker limits for a 16 GB machine, and the QA-5 stability findings behind them (hand-written, QA-5B) |
| [QA-5 visual baseline review](../../qa/evidence/QA-5/visual-baseline-review/README.md) | Before and diff images and the approval record for the 26 baselines re-recorded in QA-5 |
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
| `QA_ROUTE_HITS_DIR=<dir> npm --prefix backend run test:api` then `node qa/scripts/route-coverage.js <dir> --out qa/catalog/route-coverage.json` | Route coverage: records every request the API tests send (observation only; inert unless the variable is set) and maps it onto the route inventory. Feeds `traceability-matrix.md` |

## Phase 2 additions

- `traceability-matrix.md`: implemented routes (requirements) traced to routes exercised with a 2xx, to catalogued cases and results, to open defects and to known gaps.
- `qa/catalog/gaps.json`: functionality that is blocked, verified only against a mock at the provider boundary, or not covered. Rendered in `test-execution.md`; never counted as passed.
- `test-execution.md` now also reports results by account role.
- Backlog items from Phase 2 carry reproduction steps, actual behaviour and a recommended fix.
- Design proposal for QA-BL-046/047 (durable candidate identity links): `docs/design/candidate-identity-linking.md` (not implemented; awaiting approval).

## Required controlled migrations (deployment steps)

Phase 2A and 2B changed two unique indexes. Mongoose builds new indexes at start-up but never drops old ones, and it cannot build a unique index over data that violates it. Each change therefore ships with a migration script that an operator runs deliberately, once per environment, **after** the code is deployed. Both scripts were tested only against throwaway in-memory QA databases (`backend/test/api/billing/indexMigrations.api.test.ts`, `TC-MIG-CRD-*`, `TC-MIG-SUB-*`; plus `TC-CRD-IDEM-008`). They have never been run against the development database, production, a production backup or any shared environment.

| Order | Script | Fixes | What `--apply` does |
| --- | --- | --- | --- |
| 1 | `backend/src/migrations/creditLedgerIdempotencyIndex.ts` | QA-BL-051 | Creates `userId_1_idempotencyKey_1` (unique per user, partial on string keys), **then** drops the legacy global `idempotencyKey_1` |
| 2 | `backend/src/migrations/userSubscriptionCurrentIndex.ts` | QA-BL-056, QA-BL-084 | Creates `userId_1_createdAt_-1`, drops the non-unique `userId_1`, creates `userId_current_subscription_unique` (one active/trial/past_due subscription per user) and `paymentOrderId_1` (one subscription per payment order). Requires MongoDB 6.0+ |

Operator procedure for each script:

1. Take a backup or snapshot of the target database and confirm that you can restore it.
2. Build the backend (`npm run build:backend`), then run a **dry run**. Without `--apply` the script changes nothing; this is verified byte-for-byte by `TC-MIG-CRD-001` and `TC-MIG-SUB-001`:
   `MONGODB_URI=<target> node backend/dist/migrations/<script>.js`
3. Read the JSON report:
   - `actions` lists exactly what `--apply` will do.
   - Any action starting with `abort` means conflicting data exists, and nothing will be changed:
     - credit ledger: duplicate `(userId, idempotencyKey)` rows;
     - subscriptions: users with more than one current subscription, listed in `sampleUserIds`, or payment orders linked to more than one subscription.
   - Resolve conflicts by hand. Deciding which subscription to keep, and whether to refund or merge credits, is a business decision. The script never makes it.
4. Run with `--apply`. Re-running is safe: every step is skipped once done, and the report then says `nothing to do` (`TC-MIG-CRD-003`, `TC-MIG-SUB-002`).
5. If a step fails, for example a network error, re-run the same command.
   - The credit script always creates the new index before dropping the old one. A failure part-way leaves the old index in place, or both indexes, which is stricter and never weaker (`TC-MIG-CRD-002`, `-003`).
   - The subscription script's legacy index was never unique, so dropping it first loses no protection (`TC-MIG-SUB-004`).
6. Application traffic may continue during the migration. Credit operations running concurrently with it stay exactly-once, and the ledger reconciles with every balance (`TC-MIG-CRD-004`).

Rollback limitations:

- **Credit ledger.** After the migration, two users may legitimately use the same idempotency key. The legacy global unique index can then no longer be rebuilt (`TC-MIG-CRD-005` proves this), so rolling back the code alone is not possible. Rolling back requires restoring the pre-migration backup, which loses later ledger rows, or keeping the new index with older code. Older code is merely stricter: it refuses a cross-user key reuse and never misapplies it.
- **Subscriptions.** Dropping `userId_current_subscription_unique` and `paymentOrderId_1` and recreating `userId_1` restores the old indexes. The old code then runs without the database-level protection, and QA-BL-056 and QA-BL-084 reappear.
- **Before the migration runs:**
  - Credits: cross-user key reuse is refused. This is safe (`TC-MIG-CRD-007`).
  - Subscriptions: until the unique index exists, the service-level conflict checks still apply, but the concurrency guarantee of QA-BL-056 does not.

## Phase 2B additions

- New suites:
  - `backend/test/api/billing/financialIntegrity.api.test.ts`:
    - webhooks (QA-BL-059)
    - checkout concurrency (QA-BL-060)
    - fulfilment recovery (QA-BL-116)
    - refunds (QA-BL-054)
    - claim-first credit ledger
  - `backend/test/api/billing/indexMigrations.api.test.ts`
  - `backend/test/api/admin/lastSuperAdmin.api.test.ts` (QA-BL-055)
  - `backend/test/api/intelligence/integrationTenantIsolation.api.test.ts` (QA-BL-066)
  - `backend/test/defects/phase2B-financialAudit.defect.test.ts`: open audit findings QA-BL-117 to QA-BL-121.
- **Mocked-provider coverage.** Payment tests replace Razorpay at its network boundary only. Signature (HMAC) verification, settlement, the database and every business service run for real. No live Razorpay call is ever made, so the real provider's behaviour, for example refunds that stay pending or redelivery timing, is verified only against documented behaviour. See `qa/catalog/gaps.json`.
- **New environment variables** (documented in `backend/.env.example`): `RAZORPAY_WEBHOOK_SECRET_PREVIOUS` and `EMAIL_WEBHOOK_SECRET_PREVIOUS`. Each accepts the previous webhook secret during a secret rotation. Remove it once the provider uses the new secret.

## Phase 2C additions

### Additional controlled migrations

These follow the operator procedure above: back up, build, dry run, read the report, then `--apply`. Like the earlier scripts, they were tested only against throwaway in-memory QA databases and have never been run against the development database, production, a production backup or any shared environment.

| Order | Script | Fixes | What `--apply` does |
| --- | --- | --- | --- |
| 3 | `backend/src/migrations/paymentOrderIdempotencyScope.ts` | QA-BL-121 | Sets `buyerType: 'user'` on legacy orders that have none, creates `userId_1_idempotencyKey_1_personal` (unique, partial on `buyerType: 'user'`), **then** drops the legacy `userId_1_idempotencyKey_1`. Aborts, changing nothing, if an order has an `organizationId` but no `buyerType`, or if two personal orders share a key. Tests: `TC-MIG-KEY-001..004` in `backend/test/api/billing/phase2cFinancial.api.test.ts` |
| 4 | `backend/src/migrations/organizationInvitationPendingUniqueIndex.ts` | QA-BL-092 | Creates `organization_email_pending_unique` (one pending invitation per organization and email). Aborts if duplicate pending invitations exist. With `--apply --revoke-duplicates`, keeps the most recently updated pending row in each group and marks the others `revoked` (no row is deleted), then creates the index |

- Until script 3 runs, the legacy index stays in place. It is stricter, not weaker: a key already used for a personal checkout still blocks an organization checkout (the QA-BL-121 symptom), and no duplicate payment can occur.
- Mongoose tries to build the invitation index at start-up. If duplicate pending invitations exist, that build fails and is logged, and the service-level retry still prevents new duplicates in most cases. Run script 4 before or immediately after deploying.

### Financial reconciliation report (read-only)

`backend/src/migrations/financialReconciliationReport.ts` never writes. Run it as `MONGODB_URI=<target> node backend/dist/migrations/financialReconciliationReport.js`. It prints a JSON report with these sections:

- personal and organization balances that differ from their ledger;
- credit operations in flight, and stale credit claims (QA-BL-120);
- stalled payment fulfilments and stale refund locks;
- pending refunds (QA-BL-119), and refunds whose credits need manual review (QA-BL-072);
- unresolved payment orders;
- paid scheduled plans that were not activated (QA-BL-117);
- incomplete contract activations (QA-BL-118);
- failed webhook events.

It has been run only against in-memory QA data (`TC-FIN-REC-010`).

### Behaviour changes worth knowing

- **Refunds.** A refund the provider reports as pending is now recorded as `pending`, and only a processed refund changes the order and credits. A full refund removes exactly the credits that order granted. If those credits were already consumed, or the refund is partial, the order is flagged `manual_review_required` and no credits are removed. The policy for these cases awaits approval.
- **Scheduled paid downgrades.** A scheduled downgrade to a cheaper paid plan starts only after a confirmed payment. Without one, the subscription expires to FREE at the end of the period.
- **Uploads.** An over-size upload now returns 413 `FILE_TOO_LARGE` on every route, including résumés (previously 400).
- **Rate limits.** New per-IP, per-token and per-user limits apply to the public assessment routes and to AI practice interviews (`backend/src/middleware/abuseRateLimits.ts`). Their counters are in memory, kept separately by each process.
- **Mocked-provider coverage.** The Razorpay refund lifecycle and refund webhooks are verified only against the fake client. See `qa/catalog/gaps.json` (group 2C).

## Phase 2D additions

Phase 2D implements the approved business policies, closes the remaining backend coverage gaps and validates every controlled migration. Frontend defects are transferred to the UI/UX phase (backlog status `deferred-ui-phase`).

### Controlled migration 5 and the operator runbook

A fifth controlled migration, `backend/src/migrations/candidateAnonymizationStateBackfill.ts` (QA-BL-128), sets `employer_candidates.anonymizedAt` on rows anonymized before Phase 2D. It changes data only and creates no index. It has no abort condition. Rows that look anonymized but lack the full evidence are listed as `ambiguousRows` and are never changed.

The complete procedure for all five scripts is in [migration-runbook.md](migration-runbook.md). It covers server version, backup, application compatibility, order, maintenance window, verification, failure recovery and rollback. In short:

- **MongoDB server:** 6.0 or later for the full set. Script 2 needs 6.0 or later, script 3 needs 5.0 or later. Only 7.0.21 (in memory) has been tested.
- **Order of steps:** deploy the new code first, then run scripts 1 to 5 one at a time. Run a dry run, then `--apply`, then a dry run that must report `nothing to do`. Stop at the first `abort`. Each script writes only its own collection, and every order gives the same result (`TC-MIG-P2D-042`, `-045` to `-047`).
- **Downtime:** no window is needed. Run scripts 2, 4 and 5 at low traffic.
- **Rollback:**
  - Scripts 1 and 3 can be fully rolled back only from the backup.
  - Script 5's report lists at most 500 written ids, so a larger backfill can be reverted exactly only from the backup.
  - `--revoke-duplicates` (script 4) invalidates older invitation links without notifying anyone. This needs product confirmation.
- **Testing so far:** none of the scripts has been run against the development database, staging, production or a production backup.

### Behaviour changes (approved policies)

- **Candidate data permission (QA-BL-006).**
  - New organization permission `candidates:view`, held by owner, admin, trainer and recruiter, never by member. It guards 68 candidate-derived read routes.
  - A plain member keeps organization-level data only and gets 403 on every candidate read. Candidate writes still need `interviews:manage`.
  - Clients read the permission from the organization access payload. The sidebar and candidate pages already gate on it.
- **Suspended organizations (QA-BL-016).**
  - Accepting a public assessment invitation and creating its session return 409 `ASSESSMENT_UNAVAILABLE`. The message never reveals the suspension.
  - Assessments already in progress continue unchanged until QA-BL-130 is decided.
- **Organization credits (QA-BL-018).** Credits come only from purchases, approved contracts or audited Super Admin adjustments:
  - `GET /api/v1/admin/organizations/:organizationId/interview-credits`
  - `POST /api/v1/admin/organizations/:organizationId/interview-credits/adjust` (reason and idempotency key required; never below zero)
  - Both write an append-only `FinancialAdjustmentAudit` row. The legacy grant route writes the same audit row.
- **Refund credit reviews (QA-BL-072).** Partial refunds and refunds whose credits were already consumed wait for a Super Admin decision:
  - `GET /api/v1/admin/payment-orders/refund-credit-reviews`
  - `POST /api/v1/admin/payment-orders/:orderId/refund-credit-review/resolve`, with `remove_credits` (bounded by the balance) or `no_credit_change`, and a mandatory reason. Each decision is applied once and audited.
  - No negative balance is ever created.
- **Paid downgrade cancellation (QA-BL-117).** Unchanged: 409 while the schedule holds a confirmed payment. See the proposal below.
- **Essential account email (QA-BL-058).** A reused address whose previous account was deleted receives email verification, password reset and account setup mail while a live account owns it.
  - Organization and assessment invitations stay suppressed.
  - Bounces and complaints suppress everything.
  - Every template declares a category in `backend/src/constants/email.ts`. No marketing mail exists; a marketing template would need explicit consent, which does not exist yet.
- **Interview statistics (QA-BL-073).** `GET /users/stats` and `GET /interview/history` cover personal practice only. `?scope=all` is the explicit combined view, which includes institute-assigned attempts marked `source: organization`.
- **Final report retry (QA-BL-074).**
  - Failed generations back off from 1 minute, doubling to 1 hour, and stop after 5 failures.
  - A single-flight claim (5 minutes) prevents parallel provider calls.
  - `GET /interview/report/:id` adds `reportStatus` and `retryAfter`.
- **Question sets (QA-BL-087).** Reads return `version`. A PUT that sends it gets 409 `CONCURRENT_MODIFICATION` if the set changed meanwhile. Without it, the last write wins.
- **Integrations (QA-BL-099).** Only `POST /organizations/:organizationId/integrations/:connectionId/enable` re-enables a disabled connection. It needs `organization:update`, is validated first, applies conditionally and audits every attempt.
- **Jobs (QA-BL-110).**
  - Closed jobs are read-only (409 `JOB_CLOSED`). Their applications continue through the pipeline, and closed to archived is still allowed.
  - Reopening is not supported (QA-BL-131).
- **Deletion placeholders (QA-BL-128, QA-BL-129).**
  - Account deletion and candidate anonymization both write `deleted.<id>@deleted.invalid`. Rows written earlier with `@deleted.inv` are still recognised.
  - Candidate anonymization is decided by `anonymizedAt`, never by the email alone.
  - Both placeholder domains are refused for registration, profile changes and candidates.
- **Uploads.** 413 `FILE_TOO_LARGE` is approved as the response for every oversized upload.

### Rate limits: production requirement (QA-BL-132)

The current limits are kept unchanged for local testing (approved). Every limiter uses an in-memory store per process. Before more than one API instance serves traffic:

1. Back `express-rate-limit` with a shared store, for example Redis through `rate-limit-redis`. The store needs atomic increments and a TTL equal to each window.
2. Keep today's keys: client IP after `trust proxy`, token hash, user id.
3. Configure `trust proxy` for the real load balancer, so the client IP is not the balancer's.
4. Decide fail-open or fail-closed per limiter when the store is down. Recommended: fail-open for the global limiter, fail-closed for public token guessing.
5. Monitor 429 rates per limiter.

### Proposal: controlled paid-downgrade cancellation (not implemented)

Today, cancelling a scheduled downgrade that already holds a confirmed payment is refused (409). A controlled workflow would:

1. Mark the schedule `cancellation_requested`.
2. Create a refund for the scheduled plan's payment through the existing refund path, so that refund credit reviews (QA-BL-072) apply.
3. Clear `pendingPlanPaymentOrderId` and the schedule only after the refund is processed.
4. Audit each step and notify the user.

Until it is approved and built, the safe rejection stays.

### Dependency proposal (QA-BL-044)

Applied, offline from the local npm cache (no download), within existing semver ranges (lockfile only):

- Frontend: axios 1.17.0 to 1.21.1 (with follow-redirects 1.16.3 and form-data 4.0.7).
- Backend: ws 8.21.0 to 8.23.1 (transitive through openai and puppeteer).

Both are past the flagged ranges recorded in Phase 1. The advisories still need re-verification with `npm audit`.

Everything else needs approval, because it requires network access or a major upgrade:

| Package (installed) | Proposal | Risk |
| --- | --- | --- |
| compression 1.8.1 | 1.8.2 patch (flagged below 1.8.2); not in the local cache | Low |
| mongoose 8.24.0 / mongodb 6.20.0 (and nested mongodb 7.10.1) | Confirm whether a patched 8.x exists; otherwise mongoose 9 / driver 7 is a major upgrade with its own full regression | High |
| express 4.22.2, body-parser 1.20.5, proxy-addr 2.0.7 | Re-check the advisories against these versions (likely already patched); confirm `trust proxy` | Low |
| multer 2.3.0 | Next 2.x patch if the advisory covers 2.3.0 | Low |
| mammoth 1.12.2 | Patch if available; re-test résumé and JD parsing | Low |
| exceljs 4.4.0 (unzipper 0.10.14) | Never downgrade. Pin a patched unzipper through `overrides`, or confirm imports never extract to disk | Medium |
| puppeteer 24.43.1 (basic-ftp 5.3.1, transitive) | Next 24.x/25.x, or overrides for the transitive packages | Medium |
| react-router(-dom) 6.30.4 (frontend) | Confirm a 6.x fix; otherwise a v7 migration (UI/UX phase) | High |
| vite 5.4.21, postcss, @typescript-eslint 6, jest/istanbul chain (dev only) | Major upgrades, scheduled separately; keep the dev server on localhost | Medium |

Never use `npm audit fix --force`: it proposes downgrades, for example exceljs 1.7.0 and puppeteer 19.8.0.
