# 41. Audit codebase for loose ends and clean them up

Status: ready-for-agent

## Problem

After rapid iterations on the Workbench, Stories, Drafts, Delivery, Code viewer, Penpot integration, and Account Settings, there are likely loose ends across frontend and backend: unused helpers/components, stale copy or links, dead endpoints or UI affordances (e.g., unused manual compact/fork routes, `StorySteps`, `EvidenceLink`, `propertyValue`, `PublicationIntent`, `RepositoryProvenance`), and inconsistent styling or terminology.

## Goal

Audit the frontend (`apps/web`), API (`apps/api`), worker (`apps/worker`), and shared packages for loose ends and remove dead code, broken links, unused exports, and leftover UI chrome.

## Scope

1. **Unused frontend components & helpers (`apps/web/src/`)**:
   - Audit and remove dead code such as `StorySteps`, `PublicationIntent`, `EvidenceLink`, `propertyValue`, `RepositoryProvenance` (if no longer referenced), unused `pageTitle` constants, and unused imports.
   - Check all routes and navigation links for broken paths, redundant back-links, or stale terminology (e.g. any lingering internal system names in user-facing copy).
2. **Unused backend endpoints & contracts (`apps/api`, `packages/contracts`)**:
   - Check whether removed UI features (such as manual `/workbench/threads/:threadId/compact` and `/fork`) should be removed or deprecated cleanly.
   - Verify no orphaned schemas, unused exports, or stale error messages remain.
3. **E2E & unit test alignment (`tests/e2e/`, `apps/*/src/*.test.ts`)**:
   - Update any tests referencing moved/renamed UI controls (e.g., theme control moved into Account Settings in `tests/e2e/account-theme.spec.ts`).
4. **Verification**:
   - Run `pnpm check`, `pnpm build`, and `pnpm -r test` to verify a clean, warning-free build.

## Acceptance criteria

- Zero unused components, helpers, or dead UI routes remain in `apps/web/src/`.
- User-facing copy and terminology are consistent across all pages.
- Typechecks, builds, and tests pass cleanly.

## Comments
