# 47: Illustrate 404 and 500 pages

**What to build:** Keep the goose joke, status and safe navigation usable without an API response. Test both themes, narrow screens and reduced motion.

**Blocked by:** None

**Status:** completed

Public collaboration | [Local acceptance](../spec.md#testing-decisions)

- [x] Illustrate a goose stealing the zero from 404 and the same goose tangled in server cables on 500. Keep complete codes and readable explanations with reduced motion.
- [x] Keep the workspace overview or a safe home route available without an API response. Retry reads only. Never expose private resource existence, stack traces or repeat writes.
- [x] Exercise both pages signed in and out on desktop and narrow screens, in light and dark themes. Verify keyboard navigation and unchanged API errors. Capture comparable screenshots.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Comments

Local verification on Linux, 2026-12-14. Candidate `4707108d` ran with Node 24.22.0, the production web build, the local API and disposable PostgreSQL 17.11 under rootless Podman. The database image was `postgres:17-alpine@sha256:aa90e97ee862e558111d34cfb8b2c4bec768c2b039fb791341686928560263b3`. No hosted credentials were required.

On `a9799058`, a stalled theme request blocked startup and a failed session read redirected to sign-in. On the candidate, `pnpm test:e2e error-pages.spec.ts` passed all ten Chromium cases. A stalled API allowed navigation home from 404 and produced a readable 500. Injected failures exposed no server message. Keyboard retry sent no writes. The tests save both screenshots for each session, viewport and theme.

With real signed-in and anonymous sessions, blocking workspace or session reads produced 500. After restoring connectivity, retry opened Workspaces or sign-in. Direct requests still returned JSON for an unknown API route and an unauthenticated session, with status 404 and 401 respectively. Both illustrations fit at 390 and 1440 pixels in light and dark themes with reduced motion.

Deploy the web build as a unit. No database or configuration changes are required. If navigation or sign-in fails after deployment, restore the previous web build and reload the page.
