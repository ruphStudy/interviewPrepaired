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
  .local/                  git-ignored: generated fixture credentials
  reports/                 git-ignored: run output
```

Planned (not yet created): `e2e/` and `ui/` Playwright suites (Phases 4 and 6), `mocks/openai-server` (Phase 1) and `catalog/cases/<module>.json` per-module case files (Phase 1). This folder has no dependencies yet; Phase 4 adds its own `package.json` for Playwright.
