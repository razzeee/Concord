# 38: Expose public project progress

**What to build:** Show Features, Requirements, roadmap, decisions and project activity under source visibility rules. Never expose private repository details through delivery status.

**Blocked by:** 37: Publish and withdraw a Story

**Status:** completed

Public collaboration | [Local acceptance](../spec.md#testing-decisions)

- [x] Show authorized public product artifacts, progress and activity. Apply public-context exclusions and require explicit selection for private context.
- [x] Publish a delivery status without repository details. Hide private code, paths, activity, permissions and audit events even in counts.
- [x] Change source visibility and verify removal across the project view without automatic restoration.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local checks on 2026-12-14

The first project preview returned 400. A later test caught a public page returning 200 after its context became private. Delivery without any selected documents initially produced no review fingerprint. The browser first lacked the **Preview project progress** action.

All 26 API and OpenAPI checks passed on fresh PostgreSQL 17 Alpine with local provider fixtures. Five project and authorization checks also passed on an upgraded database. They cover viewer denial, explicit private selection, public exclusions, stale approvals, delivery alone and Withdrawal. The public page shows the publication date and only the reviewed text, selected relationships and optional delivery status. Initiatives form the roadmap. The page uses no repository activity, counts or audit records.

Desktop light and narrow dark Playwright runs used local responses to publish, reload and withdraw a Story and project progress. Chromium also rendered a Fastify project response with JavaScript disabled at both sizes. API and web type checks, UI lint, focused lint and formatting passed.

```sh
pnpm exec vitest run --no-file-parallelism apps/api/src/{app,openapi}.test.ts -t 'public project progress|anonymous publication|private source reads|legacy access stays|account deletion|valid public OpenAPI|archive/restore'
pnpm test:e2e publication-preview --retries=0
pnpm lint:ui
```

## Upgrade and recovery

Run `pnpm db:migrate` before deploying the API and web app. Applying `0071_public_projects` twice after `0070_gap_assessment` preserved the workspace, capabilities, admin, viewer and existing public Story. The new table contained no projects. These checks used no hosted credentials.

Concord checks context visibility on project reads and previews. When it detects a visibility change, reopening the source does not restore the page. A failed source check on a public read also withdraws the page. Resolve the source problem and confirm a new review to publish again at the same URL.

Withdraw projects before reverting the app and retain the table. After restoring a backup, keep public routes blocked until you reconcile withdrawals since the backup. Stop if workspace data or access differs.
