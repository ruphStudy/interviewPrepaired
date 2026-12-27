# QA Phase 4: visual, responsive and accessibility regression

Playwright suite that runs the **production build** of the frontend in Chromium and checks
every page layout for overflow, overlapping controls, WCAG 2.2 AA (axe-core), keyboard focus,
both themes, and screenshot baselines of key screens.

```
npm --prefix qa/ui ci                  # once: pinned test-only dependencies
npx --prefix qa/ui playwright install chromium   # once: the pinned browser build
npm run test:ui                        # repo root: full suite (builds the app, serves it on loopback)
npm run test:ui:defects                # recorded UI defects (fail until fixed)
npm --prefix qa/ui run typecheck
```

## How it stays safe and deterministic

- **No backend.** The build points at `http://api.qa.invalid/api/v1` (`scripts/build-app.cjs`, which
  never reads `frontend/.env`). Playwright intercepts every request to that host and answers it
  in-process with MSW handlers (`support/fakeApi.ts`). The handlers and role sessions are the same
  ones the Vitest suite uses (`frontend/src/test/fakeBackend.ts`), so no database, payment, email or
  AI provider is ever reached.
- **No other network.** Every other non-loopback request is aborted and listed in `app.blocked`.
  Google Fonts is answered from pinned `@fontsource` files (`support/fonts.ts`), so screenshots use
  the real design typefaces without the network.
- **Deterministic pages.** `Date.now()` is frozen at `FIXED_NOW` (2026-12-15), the locale is `en-IN` and
  the time zone `Asia/Kolkata`. CSS animations, transitions and the caret are disabled, and
  `reducedMotion` is `reduce`. `waitForChartsStable()` waits out Recharts' JavaScript animations, and
  `settle()` waits until no spinner or "Loading…" text is visible.
- **Baselines are never overwritten by a normal run.** `updateSnapshots` is `none`, so a missing or
  different screenshot fails. `--update-snapshots` is refused unless `QA_UI_APPROVE_BASELINES=1` is set.
  Use it only to approve a reviewed UI change, or to record baselines for a new screen with
  `--update-snapshots=missing`.

## Projects (viewports)

| Project | Viewport | Runs |
|---|---|---|
| `mobile-360` | 360×740, touch | `@layout` only (overflow at the narrowest phone) |
| `mobile-390` | 390×844, touch | everything |
| `tablet-768` | 768×1024, touch | everything |
| `desktop-1280` | 1280×800 | `@layout` only |
| `desktop-1440` | 1440×900 | everything |
| `defects` | 1440×900 | `@defect` only, with `QA_UI_DEFECTS=1` |

## Writing a screen spec

Each spec lists its screens, with permanent `TC-UI-…` IDs written in the spec file, and calls
`screenSuite()` (`support/screens.ts`):

```ts
screenSuite('Employer jobs', [
  { id: 'TC-UI-EMP-001', title: 'Jobs list', path: '/organizations/org-company/employer/jobs',
    role: 'COMPANY_OWNER', visual: true,
    setup: (app) => app.api.use(http.get(`${API}/organizations/:id/jobs`, () => ok({ ... }))),
    ready: (page) => expect(page.getByRole('heading', { name: 'Jobs' })).toBeVisible() },
]);
```

For each screen this generates:

- **`@layout` test** (all five widths, light theme): no horizontal page overflow, no control outside
  the viewport, no overlapping controls, no two chart (SVG) text labels overlapping, axe WCAG 2.2 AA, and
  every API request answered by a fixture.
- **`@visual` test** (390, 768 and 1440 px):
  - light screenshot (if `visual: true`);
  - Tab focus walk (each stop is in view and has a visible indicator);
  - switch to dark theme the way the app stores it, then reload;
  - axe again (contrast differs per theme) and a dark screenshot.
- **`@defect` test**, only when the screen lists `known` defects: the same checks without any filter.

Screenshots fail on more than 100 changed pixels or 0.2% of the image, whichever is smaller. That still
cannot see faint small text moving (an axis number sliding onto a label changes too few pixels, too
lightly), which is why chart text collisions are checked geometrically in the `@layout` test (QA-BL-178).

States (loading, empty, error, disabled), dialogs, tables and charts are covered by giving a screen the
fixtures for that state: a failing handler, an empty list, `delay('infinite')` with `settle: false`, or an
action in `ready` that opens the dialog. Each state is its own screen with its own ID.

## Recording a defect

A genuine failure is never hidden. It is either fixed (a safe presentation fix in the frontend), or it is:

1. recorded in `qa/catalog/backlog.json` with a `QA-BL-…` ID, a screenshot, reproduction steps and the
   expected result; and
2. listed on the screen as `known: [{ defect, check: 'axe' | 'layout' | 'focus', match }]`. The main run
   ignores only that exact rule or issue; the `@defect` test keeps failing until it is fixed.

Axe rules are never disabled globally.
