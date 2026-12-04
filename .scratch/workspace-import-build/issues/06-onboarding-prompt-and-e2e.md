# 06: Empty-workspace onboarding prompt & Playwright E2E coverage

**What to build:** Surface a lightweight, dismissible "Import existing code or stories" prompt on newly provisioned workspaces and verify the entire Workspace Import experience end-to-end across desktop and narrow viewports with Playwright against local mock fixtures.

**Blocked by:** 02: Destructive Code replacement, cancellation, and retry recovery; 04: Jira Cloud & Data Center Story import; 05: GitLab Story import

**Status:** ready-for-agent

- [ ] Newly provisioned Workspace Overview pages (when the managed primary application repo is seed-only and/or 0 stories are published) show a dismissible "Import existing code or stories" callout linking to `/workspaces/:workspaceId/import`, respecting `repositories.manage` and `product.use` visibility.
- [ ] Playwright E2E tests (`pnpm test:e2e`) run on both desktop and narrow viewports against local mock Git and issue-tracker fixtures (no live external SaaS accounts required in CI).
- [ ] E2E verifies all entry points (**Sources**, **Stories**, empty-workspace **Overview**, and `⌘K`) and RBAC section gating (a member with only `product.use` sees only Import Stories; a member with `repositories.manage` sees Import Code).
- [ ] E2E verifies happy-path Code import (seed-only and `replaceExisting: true` destructive-replace confirmation) and Story import (live progress polling, expandable warnings, PR/commit link, and imported **Features**/**Stories** visible in canonical context).
- [ ] E2E verifies failure visibility, cooperative cancellation, and pre-filled retry confirming one-time token inputs are cleared and never persisted.
