# QA-5 visual baseline review record

Durable evidence for the QA-4 screenshot baselines that were re-recorded during QA-5. A baseline is only
re-recorded after a reviewer has compared the old and new screenshots and confirmed that the change is
intended (`QA_UI_APPROVE_BASELINES=1`, see [qa/ui/README.md](../../../ui/README.md)).

- **Run:** QA-5 final verification, single worker, `--grep "(TC-UI-ADM-004|TC-UI-ADM-019|TC-UI-EMP-006|TC-UI-EMP-056|TC-UI-INST-020)\].*@visual" --update-snapshots=changed`
- **Baselines re-recorded:** 26 PNG files (13 project/screen pairs × light and dark theme). No other baseline changed.
- **Data:** all screens use the in-process fake API with synthetic fixtures (`@example.com` addresses, invented names).
  No real user data, tokens or machine paths appear in the images.

## Files kept here

For every changed screen and viewport, the **light** theme only:

| File suffix | Meaning |
|---|---|
| `-light-before.png` | The baseline as approved in QA-4 (before this change) |
| `-light-diff.png` | Playwright pixel diff: changed pixels in red/yellow over a faded copy of the page |

The approved "after" image is the current baseline itself, in
`qa/ui/baselines/<project>/<spec>.ts/<name>.png`, so it is not duplicated here. The dark-theme diffs were reviewed
in the same pass and showed the same changes; they are not kept, to limit repository size (about 5 MB here).
Playwright's `test-results/` and HTML reports stay under the git-ignored `qa/reports/`.

## Review decisions

| Case | Screen (spec) | Viewports | Change seen in the diff | Cause (QA-5 change) | Decision |
|---|---|---|---|---|---|
| TC-UI-ADM-004 | Admin users tab (`admin.spec.ts`) | desktop-1440 | New "Adjust credits" action on every user row; columns shift to make room | Super Admin credit adjustment for individual users (QA-5 Part A, `AdminCreditAdjustmentDialog`) | Approved |
| TC-UI-ADM-019 | Admin organizations manage panel (`admin.spec.ts`) | mobile-390, tablet-768, desktop-1440 | New "Interview credits" block; plan shown by name ("Pro") instead of code ("PRO") | Organization credit adjustment and plan display names (QA-BL-238, QA-BL-284, QA-BL-330) | Approved |
| TC-UI-EMP-006 | Employer job detail (`employer-hiring.spec.ts`) | mobile-390, tablet-768, desktop-1440 | Only the Status history line changes: the actor is shown by member name instead of an identifier | Membership display names (QA-BL-239, QA-BL-283) | Approved |
| TC-UI-EMP-056 | Employer billing with active plan (`employer-admin.spec.ts`) | mobile-390, tablet-768 (desktop unchanged) | Plan shown by name instead of code | Plan display names (QA-BL-238, QA-BL-284) | Approved |
| TC-UI-INST-020 | Institute interview assignments (`institute.spec.ts`) | mobile-390, tablet-768, desktop-1440 | Student dropdown replaced by a searchable student field | `StudentSearchCombobox` (QA-5 Part A institute fixes) | Approved |

Every diff was limited to the areas listed above. No layout break, overflow, clipped text or contrast regression
was found, and the axe accessibility checks (`@layout`) passed on the same screens.

## Retention

Keep this folder until the next approved baseline review supersedes it. A later review adds its own
`qa/evidence/<phase>/visual-baseline-review/` folder in the same format; do not overwrite this one.
