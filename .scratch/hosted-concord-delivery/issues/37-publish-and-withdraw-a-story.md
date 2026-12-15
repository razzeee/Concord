# 37: Publish and withdraw a Story

**What to build:** Serve stable, no-script public pages and public revision history. Revoke direct, cached and attachment access at withdrawal and require explicit republication.

**Blocked by:** 36: Preview anonymous publication

**Status:** ready-for-agent

Public collaboration | [Local acceptance](../spec.md#testing-decisions)

- [x] Explicitly publish a reviewed revision. Load it without JavaScript, cookies or authentication. Show comparisons only between Public revisions.
- [ ] Withdraw it while a cached page and attachment link exist. Verify denial through direct requests, cache and pending notifications.
- [x] Keep the public URL stable without disclosing withdrawn metadata. Require confirmation to publish again and preserve private edits.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local checks on 2026-12-14

The first publication request returned 404. Subsequent regressions caught two simultaneous confirmations succeeding, a comparison that showed only the latest revision, a deleted contributor's name and public links that reopened after workspace restoration or recovery. The browser first lacked the **Make story public** action.

With disposable PostgreSQL 17 Alpine and local provider fixtures, the API checks covered administrator access, denied requests, stale reviews, private edits, public history, direct attachments and conditional requests. Republication kept the Story URL and left earlier revisions unavailable. Desktop light and narrow dark Playwright runs used local responses for preview, confirmation, publication, reload and withdrawal. In a separate check, Chromium opened the Fastify page and compared revisions without JavaScript, a session or cookies. Reloading after Withdrawal returned 404 in both windows.

```sh
pnpm exec vitest run --no-file-parallelism apps/api/src/{app,openapi}.test.ts -t 'anonymous publication|private source reads|legacy access stays|account deletion|valid public OpenAPI|archive/restore'
pnpm test:e2e publication-preview --retries=0
pnpm lint:ui
```

Withdrawal removed a pending `public-story-notification` fixture from the job outbox in the same transaction. Concord has no public Story notification sender yet. Keep this check open until a delivery test proves that a notification already handed to a worker cannot expose a withdrawn revision.

## Upgrade and recovery

Run `pnpm db:migrate` before deploying the API and web app. Migration `0065_public_stories` adds an empty table. Applying migrations twice after `0064_diff_review_preferences` preserved the workspace, private source, owner and viewer. No Story became public.

Before reverting the app, withdraw public Stories and keep the table. Older versions do not track Withdrawal. After a restore, block public routes until you reconcile withdrawals since the backup. Stop if access or workspace data differs. Archiving, deleting or disabling Product withdraws public Stories. Review and confirm each Story again to restore public access.
