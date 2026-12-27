# QA-BL-177: closed mobile drawer stays focusable (fixed in QA-4)

Found by `qa/ui/specs/shell.spec.ts` against the production build at 390×844 before the fix.
The issue is off-screen, so a screenshot would show nothing; the evidence is the checker output:

```
[TC-UI-ACCESS-002] Organization the user cannot access (mobile-360, mobile-390)
axe violations (light):
- [serious] aria-hidden-focus: ARIA hidden element must not be focusable or contain focusable elements (1x) e.g. .fixed

focus issues (light):
"EnterSkill" is focused outside the viewport
"Close menu" is focused outside the viewport
"Acme Hiring" is focused outside the viewport
... (every sidebar link of the hidden drawer)
```

After the fix (`inert` on the closed drawer, focus moved in on open and restored on close), the same
specs pass at every width, and TC-UI-SHELL-007 guards the behaviour.
