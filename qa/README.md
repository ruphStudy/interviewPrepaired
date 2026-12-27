# qa/

Shared QA tooling for EnterSkill. Documentation, safety rules and commands: [docs/qa/README.md](../docs/qa/README.md).

```
qa/
  catalog/                 single source of truth (JSON); docs/qa/*.md is generated from it
    modules.json           functionality inventory by module, planned case counts
    roles.json             roles, organization permission matrix, account states
    test-cases.json        master test cases with permanent TC- IDs
    existing-tests.json    every test file in the repo, mapped to a module
    backlog.json           prioritized QA backlog (security, defects, test infrastructure)
    roadmap.json           phases, status, acceptance criteria
    baseline.json          recorded test and coverage baseline
  safety/
    guard.js               QA safety rules (database, OpenAI, payments, email, storage, network)
    register.js            node -r preload: applies the guard before application code loads
    guard.test.js          self-tests (node:test, no dependencies)
  fixtures/users.json      deterministic synthetic fixtures (no passwords)
  scripts/
    scan-secrets.js        secret / machine-path / private-email scanner
    docs.js                docs generator, sync check and baseline recorder
    qa-backend.js          start the real backend against the QA database, under the guard
  ui/                      QA Phase 4 visual suite and QA-5 full-stack E2E suite (ui/e2e/)
  evidence/                durable review evidence (e.g. approved visual baseline diffs), committed
  .local/                  git-ignored: generated fixture credentials
  reports/                 git-ignored: run output
```

`ui/` (QA Phase 4) is the Playwright visual, responsive and accessibility suite, with its own pinned `package.json` (see [ui/README.md](ui/README.md)). `ui/e2e/` holds the QA-5 full-stack journeys. Which suite to run when, and with how many workers: [docs/qa/execution-modes.md](../docs/qa/execution-modes.md). Planned (not yet created): `catalog/cases/<module>.json` per-module case files.
