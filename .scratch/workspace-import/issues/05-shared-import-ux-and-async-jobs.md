# 05: Shared Import UX and async job lifecycle

Type: grilling
Status: resolved
Blocked by: 03, 04

## Question

How should the shared one-time Import experience work across Concord's UI and background `pg-boss` worker, building on [03: Code import behavior and overwrite safety](./03-code-import-behavior-and-safety.md) and [04: Story import mapping and canonical context publication](./04-story-import-mapping-and-publication.md)?

Decisions to settle:

1. **Entry points & layout**: How Import appears in **Sources**, newly created workspaces, and `⌘K` across desktop and narrow viewports, respecting server-side RBAC/capability gating.
2. **Job lifecycle & visibility**: How users see progress (e.g., fetching issues / importing repo / indexing), partial failures (e.g., some issues skipped or rate-limited), cancellation, and retry—with no silent failures.
3. **Reverse states**: How users undo or recover from a failed or unwanted import (e.g., abandoning imported drafts/PR, retrying failed import).

## Answer

### 1. Entry Points & RBAC-Aware Layout

- **Dedicated `/workspaces/:workspaceId/import` view:** Accessible to any member with `repositories.manage` OR `product.use`, rendering only the **Import Code** (`repositories.manage`) and/or **Import Stories** (`product.use`) sections permitted for the user, stacking cleanly on narrow viewports alongside recent import history.
- **Linked entry points (all RBAC/capability-gated):**
  - **Sources** (`/repositories`): prominent Import card/button.
  - **Stories** (`/modules/product`): "Import stories" button (so `product.use` authors without `workspace.setup` can reach Story import directly).
  - **Workspace overview**: lightweight, dismissible "Import existing code or stories" callout when a workspace is newly provisioned (seed-only managed app repo and/or 0 published stories).
  - **`⌘K` command palette**: `Import code` (`repositories.manage`) and `Import stories` (`product.use`).

### 2. Async Job Model, Concurrency & Progress Visibility

- **Shared `workspace_imports` table:** Tracks both Code and Story runs (`id`, `workspaceId`, `kind: "code" | "stories"`, `provider: "git" | "jira" | "github" | "gitlab"`, `status: "queued" | "running" | "succeeded" | "failed" | "cancelled"`, `stage`, progress counters, `summary`, `warnings`, `errorCode`, `errorMessage`, `createdByUserId`, `startedAt`, `finishedAt`, `cancelRequestedAt`), executed by `pg-boss` in `apps/worker`.
- **Concurrency:** At most **one active (`queued` / `running`) import per `(workspaceId, kind)`** at a time. Code and Story imports can run concurrently; duplicate concurrent runs of the same kind fail fail-closed with `409 import_already_running`.
- **Progress & results UI:** Poll active runs (~2s via Orval/React Query `refetchInterval`) displaying:
  - Milestone stages (`validating` → `fetching` → `pushing` → `updating_repository` for Code; `validating` → `fetching_issues` with `fetchedCount` → `mapping` → `publishing` with `importedCount` / `skippedExistingCount` / `warningCount` for Stories).
  - Expandable structured warnings list (skipped issues, truncated bodies, unlinked stories).
  - Direct link to the created Forgejo Pull Request (for Story imports in `forgejo_review` mode) or commit SHA/link (in `direct` mode).
  - Separate status indicator for the follow-up `application-reindex` job on Code imports so `snapshot_too_large` indexing errors are visibly distinguished from Git import success.

### 3. Cancellation, Retry & Reverse States

- **Cooperative cancellation:** `POST /api/workspaces/:workspaceId/imports/:importId/cancel` cancels queued `pg-boss` jobs immediately or sets `cancelRequestedAt` checked between issue-fetch pages and before push/publish. Once the final atomic push or commit/PR write starts, cancellation is best-effort and never leaves half-committed state.
- **Pre-filled retry:** Clicking **Retry** on a failed or cancelled run pre-fills all non-secret fields (provider, base URL, source URL / project key) and prompts only for the one-time token/PAT, launching a fresh import run.
- **Reverse states (undo & recovery):**
  - **Stories (`forgejo_review`):** Direct link to the open Forgejo PR; closing/rejecting the PR cleanly abandons the entire batch with zero impact on the **Authoritative revision**.
  - **Stories (`direct`):** Display the single atomic commit SHA (and Forgejo commit link when managed) for clean Git revert, alongside normal archive/delete for individual artifacts.
  - **Code:** Clearly distinguish pre-push failures (managed repo untouched) from mid-push failures (managed repo may contain partial refs; retry requires explicit `replaceExisting: true` confirmation), and allow re-importing with `replaceExisting: true` anytime.
