# 10: Add account-level dark mode

**What to build:** Let Concord follow the operating-system color scheme by default while allowing each user to persist a Light, Dark, or System preference across browsers and devices.

**Blocked by:** 02: Enforce workspace roles and capabilities.

**Status:** completed

- [x] Every user has an account-level theme preference with the values `system`, `light`, and `dark`; existing and new users default to `system`.
- [x] A signed-in user can change the preference from the Concord interface, and the API returns the effective preference without permitting one user to change another user's setting.
- [x] The selected theme applies before authenticated application content renders and does not flash the wrong theme during navigation, reload, sign-in, or sign-out.
- [x] `system` responds to `prefers-color-scheme` changes without a reload, while explicit Light and Dark choices remain stable.
- [x] Concord's semantic colors, controls, focus states, status indicators, rendered artifacts, diffs, and code surfaces remain readable and meet WCAG AA contrast in both themes.
- [x] The theme control works on desktop and mobile and exposes its current state and choices to assistive technology.
- [x] Tests cover preference authorization and persistence, system changes, explicit overrides, first render, both authenticated and signed-out screens, and representative desktop and mobile visual states.

## Comments

2026-09-06: User approved completing the existing implementation and the following testing seams:

- Account/session API with disposable PostgreSQL for persisted defaults, preference updates, session readback, and user isolation.
- Playwright browser workflows on desktop and mobile for persistence across sessions, first render, system changes, explicit overrides, accessibility, and contrast.

Keep the existing migration, self-only API, theme control, and pre-render bootstrap. Verify them against the acceptance criteria and fix confirmed gaps, including investigating save-error feedback and synchronization when account preferences refresh. Use TDD at the approved seams, run typechecks and targeted tests regularly, run the full suite at the end, and perform standards/specification code review before committing this issue separately. Approval does not mark the unchecked acceptance criteria complete.

2026-09-06: Completed and verified. Preserved the approval above and unrelated ticket changes.

### Implementation and red-green evidence

- Preserved the existing database migration, account/session API, semantic palette, theme controller, and HTML bootstrap. Only `apps/web/src/main.tsx` changed in production code.
- A failed PATCH previously rolled back silently. The browser regression failed because no alert existed. Added an accessible save-error alert below the header; retry clears it and failure restores the saved selection.
- A refreshed session previously selected Dark while leaving the document Light. The regression failed on the document class after confirming the refreshed API response and pressed button. A layout effect now applies the selected preference before paint, including refreshed preferences and pending choices.
- Navigation during a pending save previously reapplied the cached preference. The regression failed after clicking the Concord navigation link. Removed the redundant route-level theme write; the bootstrap and layout effect retain first-render behavior.
- A session response started before a successful save could overwrite the saved choice afterward. The regression failed with `aria-pressed="false"` for Dark. Successful saves now cancel outstanding session-query results before caching the returned preference. The delayed-response test passed five consecutive times on each viewport after the fix.
- Expanded real-PostgreSQL API coverage for new-account defaults, the original migration applied to an existing account, all three preference values, non-administrator updates, anonymous and revoked sessions, CSRF rejection, invalid inputs, actual cross-user targeting rejection, and persistence after a fresh login. Assertions read through the account/session API; direct database access only prepares fixtures.

### Exact checks

- `TEST_DATABASE_URL=postgres://concord:concord@localhost:55410/concord_test pnpm --filter @concord/api exec vitest run src/app.test.ts -t 'theme|bootstrap is idempotent'`: 3 passed. Used a dedicated PostgreSQL 17 container with tmpfs storage, separate from the browser database.
- `pnpm exec playwright test tests/e2e/account-theme.spec.ts --retries=0 --output=/tmp/opencode/concord-issue10-targeted`: 14 passed after the fixes.
- `pnpm exec playwright test tests/e2e/account-theme.spec.ts --grep 'started before' --retries=0 --repeat-each=5 --output=/tmp/opencode/concord-issue10-stale-green`: 10 passed.
- `pnpm check`: passed repeatedly and after the final edits.
- `pnpm --filter @concord/web test`: 2 passed throughout the implementation.
- `pnpm exec tsc --noEmit --target ES2022 --module ESNext --moduleResolution bundler --esModuleInterop --skipLibCheck tests/e2e/account-theme.spec.ts tests/e2e/contrast.ts tests/e2e/walking-skeleton.spec.ts playwright.config.ts`: passed, including browser files not covered by workspace typechecks.
- `pnpm test`: passed after the final edits, with 19 runner-host tests and 165 workspace tests passing. Its 149 environment-gated integration tests were skipped in this invocation and all ran successfully in the acceptance gate below.
- `COMPOSE_PROJECT_NAME=concord-issue10-acceptance POSTGRES_PORT=55411 WEB_PORT=4181 API_HOST_PORT=4110 FORGEJO_PORT=3101 MINIO_API_PORT=9101 MINIO_CONSOLE_PORT=9102 KEEP_ACCEPTANCE_ON_FAILURE=true pnpm test:acceptance`: passed against rebuilt production images. All 22 browser tests passed without retries, followed by 55 API tests, 89 worker tests, and 5 real Forgejo integration tests. The Compose build also ran `pnpm build` successfully.
- `git diff --check`: passed.

Browser coverage used Chromium at 1440x900 and Pixel 7 emulation at 412x839 with touch enabled. It verified system changes, explicit overrides, fresh-browser persistence, sign-in/out, reload, first authenticated content, bootstrap-endpoint failure fallback, refresh/save ordering, keyboard operation, focus visibility, accessible group labels, pressed states, and mobile layout. Rendered contrast checks composite actual background colors and require at least 4.5:1 for sampled text and 3:1 for sampled control/focus borders. Samples include account and login controls, dialog descriptions, error feedback, artifact text and links, unresolved status badges, source code, exact Git diffs, and Markdown previews in both themes. Desktop/mobile screenshots for these representative states were inspected.

### Review and remaining limits

- Standards self-review against `AGENTS.md`, repository conventions, and the issue-scoped diff from `HEAD`: no remaining findings. Existing components and semantic colors were reused, with no new dependencies or unrelated refactoring.
- Specification self-review against this ticket: no remaining findings. Navigation and stale-refresh races found during review were reproduced and fixed before completion. No subagent tool was available, so this was a direct review rather than an independent parallel review.
- No implementation or acceptance blockers remain. Verification covers representative WCAG AA contrast and accessibility states, not an exhaustive accessibility certification. Firefox, WebKit, physical devices, and spoken screen-reader output were not tested. The build retains the existing Vite warning about a bundle over 500 kB.
- One intermediate acceptance run used an image built before the final stale-refresh fix and reproduced that bug on mobile. The final rebuilt run passed all 22 tests. One earlier development-server setup timeout did not recur in the isolated rerun or final production gate.
- Final acceptance log: `/tmp/opencode/concord-issue10-acceptance-verified.log`. Final check and suite logs: `/tmp/opencode/concord-issue10-check.log` and `/tmp/opencode/concord-issue10-test.log`. Screenshots remain under the git-ignored `test-results/` directories; targeted-run evidence is under `/tmp/opencode/concord-issue10-targeted`.
- Removed only this session's disposable PostgreSQL container and `concord-issue10-acceptance` containers/volumes. Stopped this session's local API/web processes. Existing Compose projects and volumes were not touched.

### Independent review follow-up: selected-state contrast

2026-09-06: Addressed the independent P2 finding that the theme control's selected fill was not sufficiently distinct. Earlier contrast coverage checked text and focus borders but missed the selected-state indicator.

- Added the Playwright regression first. `pnpm exec playwright test tests/e2e/account-theme.spec.ts --grep 'visually distinct' --retries=0 --output=/tmp/opencode/concord-issue10-contrast-red` failed all four desktop/mobile cases. The selected fill measured 1.1791:1 against the header in Light and 1.2923:1 in Dark, below 3:1.
- Extended the existing contrast helper to compare a background fill with its surrounding background or another rendered element. The new tests cover Light, Dark, and System selections in both color schemes, including rest, selected-button hover, and unselected-button hover. They require selected-state contrast of at least 3:1 against the header and unselected button, plus text contrast of at least 4.5:1.
- Changed only `ThemeControl` styling in production. Selected buttons use `bg-primary` and `text-primary-foreground`, including on hover. Shared toggle components, global colors, and theme behavior remain unchanged.
- The first style change passed the new tests but exposed a focus-border regression in the existing tests: 1.0596:1 against the new dark-mode fill. Added a selected-only `focus-visible:border-primary-foreground` override while retaining the outer focus ring. The existing focus checks then passed without weakening their 3:1 threshold.
- `pnpm exec playwright test tests/e2e/account-theme.spec.ts --retries=0 --output=/tmp/opencode/concord-issue10-contrast-green`: all 18 passed. Inspected desktop Light and mobile Dark screenshots with System selected and an unselected choice hovered.
- `pnpm check`: passed. `pnpm exec tsc --noEmit --target ES2022 --module ESNext --moduleResolution bundler --esModuleInterop --skipLibCheck tests/e2e/account-theme.spec.ts tests/e2e/contrast.ts tests/e2e/walking-skeleton.spec.ts playwright.config.ts`: passed.
- Final `pnpm test`: 184 passed. All 149 environment-gated tests skipped by this invocation passed in the isolated acceptance gate below.
- `COMPOSE_PROJECT_NAME=concord-issue10-contrast-acceptance POSTGRES_PORT=55411 WEB_PORT=4181 API_HOST_PORT=4110 FORGEJO_PORT=3101 MINIO_API_PORT=9101 MINIO_CONSOLE_PORT=9102 KEEP_ACCEPTANCE_ON_FAILURE=true pnpm test:acceptance`: production builds passed, then all 26 browser tests passed without retries, followed by 55 API, 89 worker, and 5 real Forgejo integration tests.
- `git diff --check`: passed. Logs are `/tmp/opencode/concord-issue10-contrast-check.log`, `/tmp/opencode/concord-issue10-contrast-test.log`, and `/tmp/opencode/concord-issue10-contrast-acceptance.log`. Red traces and green screenshots are in the output directories named above; production screenshots are under git-ignored `test-results/`.
- Removed the misleading implementation-session commit note. This correction is ready for the parent's independent re-review and commit. No verification blockers remain; the browser/device and accessibility-certification limits recorded above still apply.
- Cleaned up only the new `concord-issue10-contrast-postgres` tmpfs container, the isolated `concord-issue10-contrast-acceptance` project and its disposable volumes, and this follow-up's local API/web processes. Preserved all pre-existing worktree changes and other infrastructure.

2026-09-06: Final independent parallel code review against pre-work commit `1f7a68dd722826a48daaef47ed701c0cf49b408c` completed after the contrast correction. Standards: zero findings. Specification: zero remaining findings; the selected-state contrast finding is resolved. Reviewers inspected the implementation and tests; the verification runs above were performed during implementation.
