# 44: Recover a deleted workspace

**What to build:** Stop work, revoke access, show the 30-day deadline and allow owner recovery. Prevent reappearance after permanent deletion and restoration.

**Blocked by:** 04: Preserve personal ownership

**Status:** completed

Public collaboration | [Local acceptance](../spec.md#testing-decisions)

- [x] On explicit deletion stop execution, revoke ordinary access and show the 30-day deadline. Deny restoration by unrelated users.
- [x] Use a controlled clock to verify owner recovery before expiry and permanent deletion after it. Inactivity alone must never trigger deletion.
- [x] Apply deletion records before reopening a restored fixture. Do not expose expired workspace data from an older backup.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local evidence

Revision `3ad4eb68` and the merge with `66468cce` passed these checks with disposable PostgreSQL 17 Alpine and local accounts. Set `TEST_DATABASE_URL` to a disposable database for the first two commands.

```sh
pnpm --filter @concord/api exec vitest run src/app.test.ts -t 'expiry removes|workspace deletion stops|only the owner can delete|legacy ownership|organization workspaces give'
pnpm --filter @concord/worker exec vitest run src/service.test.ts -t 'deleted workspace jobs'
pnpm test:e2e workspace-deletion
pnpm lint:ui
```

The owner initially received 404 on deletion. After the first fix, queued analysis still resumed and the worker dispatched provisioning. The regression checks now show that deletion cancels queued analysis and blocks dispatch while allowing command cancellation. The member's token stays revoked after recovery. An organization Admin could not delete the workspace. An unrelated account could not recover it.

The owner recovered one millisecond before expiry. At the deadline the API denied recovery and the purge freed the slug. Replaying a deletion against an older workspace ID removed that workspace again. The desktop and narrow browser tests used fixture responses to check the deadline and recovery after reload. API, worker and web type checks passed. These checks did not exercise a live Runner.

## Upgrade and recovery

Stop writers and back up before migration 0054. Running the migration twice on a populated 0052 database and sweeping expired records preserved a workspace created in 2016 with its ID and slug intact. A fresh install also passed the API checks. Deploy the API and worker together before accepting deletions.

Follow the [deletion record restore procedure](../../../docs/reference-recovery.md#workspace-deletion-records). Replay stopped when the backup still marked a recovered workspace as deleted. After reconciliation, two purge passes removed only the expired workspace. The recovered workspace kept its archive state and its neighbor stayed active. Keep the installation closed if records are stale, permissions differ or work remains uncertain. Reissue tokens and review paused Schedules before resuming them.
