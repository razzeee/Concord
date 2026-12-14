# 14: Suspend an abusive account

**What to build:** Invalidate sessions and prevent further activity. Restore access subject to current grants. Preserve the usual display name and audit the reason.

**Blocked by:** 06: Enforce inherited and direct access

**Status:** completed

Private pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Suspend a test account while it has active sessions and queued work. Block sign-in, requests and subsequent delivery while other users continue.
- [x] Restore the account and require fresh authentication. Honor changes to grants during suspension. Keep existing attribution under the usual name.
- [x] Require administrator authority and a reason. Record actor, target, time and result for both actions without exposing private content.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local evidence

Revision `36d69ed9` passed 12 API and worker tests on Linux with Node 24.22.0 and disposable PostgreSQL 17 Alpine under rootless Podman. The tests used local accounts without hosted credentials. The browser test used API fixtures on desktop and narrow screens. Both layouts passed in light and dark mode.

```sh
pnpm exec vitest run --no-file-parallelism apps/api/src/{app,schedules,workbench-command-grants,workspace-access-tokens}.test.ts apps/worker/src/service.test.ts -t 'suspension|suspended initiator|organization role changes|organization departure|pending notification loses|revoked watch|restoring a role|revocation stops in-flight|bearer auth fails closed|administrators manage'
pnpm test:e2e admin-settings.spec.ts -g 'suspend and restore' --retries=0
```

Two sessions lost access. Neither worked after restoration. Fresh sign-in showed the same name and retained Direct assignment without the revoked Organization role. Before the fix, the old token could still read Workbench threads after restoration. It now fails. Queued analysis and a queued Run stayed cancelled. The worker withheld later output while another user's analysis finished.

The administrator had to give a reason for each action. The audit recorded the actor, target, time, outcome and reason. Ordinary reactivation could not lift a suspension. The last active Owner could not be suspended.

## Upgrade and recovery

Drain older API and worker processes and run `pnpm db:migrate`. Migration `0051_account_suspension` marks no existing account as suspended and preserves prior deactivations. Compare access before resuming writes. Stop on an unexpected change and follow [the installation checks](01-protect-current-installs.md).

To restore an account, choose Restore in Users and record the reason. Ask the user to sign in again and reconnect personal Git accounts. Review current permissions before issuing replacement tokens, granting command access or resuming paused Schedules. Check the execution journal before replacing interrupted work.
