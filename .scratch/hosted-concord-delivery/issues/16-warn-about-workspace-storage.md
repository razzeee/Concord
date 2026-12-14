# 16: Warn about workspace storage

**What to build:** Show artifact use excluding Git. Warn around 1 GB without cutting off writes. Expose sanitized application health and usage signals to operator tools.

**Blocked by:** 04: Preserve personal ownership

**Status:** completed

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Measure retained artifact usage per workspace without counting Git content. Show a warning as use approaches and exceeds 1 GB without rejecting uploads.
- [x] Check reconciliation after retries and cleanup. Expose useful health, queue and usage signals without prompts, paths, credentials or other tenants' details.
- [x] Keep hosted warning policy independent of self-hosted defaults. No external telemetry is enabled on upgrade.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local evidence

With `TEST_DATABASE_URL` set to disposable PostgreSQL and no hosted credentials, run:

```sh
pnpm --filter @concord/api exec vitest run src/workspace-storage.test.ts src/platform-extensions.test.ts --no-file-parallelism -t 'second member can read the recovered mockup|workspace storage reflects'
pnpm test:e2e remote-catalog.spec.ts
```

The API returned 404 before the storage route existed. The workspace administrator now sees retained bytes. An unrelated account received 404 and the administrator received 403 after losing access to settings. The count excluded temporary files, symlinks, Git and another workspace. Cleanup reduced it to the remaining file size. A local Penpot snapshot write succeeded above 1 GB and retrying it left the total unchanged.

The browser fixture previously lacked the usage label. Desktop and narrow screens showed warnings at 950 MB and 1.1 GB. Local log records with `signal` set to `workspace_storage` reported bytes on each authorized read. The `readiness` signal reported status, duration and the number of due jobs awaiting dispatch. Neither signal included workspace IDs, paths, credentials or job content. The public readiness response omitted the queue count.

## Upgrade and recovery

The API reads the existing artifact volume on demand. No migration, backfill, hosted account or external telemetry is required. Self-hosted settings show usage without warnings by default. Set `CONCORD_STORAGE_WARNINGS=true` on the pilot API to warn at 900 MB and again at 1 GB. Neither warning changes write access. If measurement fails, check the API's artifact mount and read permissions, then reopen settings. Restore the previous API and web release together to roll back.
