# 40: Moderate a workspace or organization

**What to build:** Suspend and restore the affected scope without erasing work or affecting unrelated teams. Keep suspended attribution intact.

**Blocked by:** 39: Accept private abuse reports; 14: Suspend an abusive account

**Status:** completed

Public collaboration | [Local acceptance](../spec.md#testing-decisions)

- [x] Allow an administrator to restrict one workspace or organization with an audited reason. Stop affected writes and work without deleting content.
- [x] Verify an unrelated organization and unaffected accounts retain normal access. Preserve suspended authors' names.
- [x] Restore the affected scope under current grants without reactivating removed access or withdrawn content.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Local evidence

The tests used local accounts, Node 24.22.0 and disposable PostgreSQL 17 Alpine on Linux without hosted credentials. An Organization role alone could not open the moderation list or suspend the organization. The administrator had to give a reason. The audit retained both decisions.

The same person could read and create workspaces in another organization. A separate workspace suspension survived organization restoration. Activity still showed the original author. Removing an Organization role during workspace suspension prevented access after restoration. The original Story, attachment and project links returned 404 after restoration. A new review could still read the private source.

Before the fixes, the worker dispatched a blocked job, a Runner could claim an approved command after suspension and a Penpot callback still accepted a delivery. Running and waiting Runs also retained their active status. The regression checks cover these cases, cancellation delivery and an independent analysis that finishes while the affected workspace loses access.

Chromium used local API fixtures to exercise Reports, Manage suspensions, confirmation with a reason and restoration on desktop and narrow screens. Both layouts were inspected in light and dark mode.

A nonmember saved a draft while the workspace allowed immediate posting. Loading the draft and submitting it both returned 404 during suspension and after restoration. Impersonation still blocked both suggestion routes.

All 66 focused API and worker tests and eight browser tests passed. Four API tests and three desktop tests timed out on the first run and passed on rerun. `pnpm check`, `pnpm lint` and `pnpm lint:ui` passed.

```sh
pnpm exec vitest run --no-file-parallelism apps/api/src/{app,impersonation,penpot,personal-runners,schedules,workbench-command-grants,workspace-access-tokens}.test.ts apps/worker/src/{service,penpot}.test.ts -t 'suggestion|role rules|fails closed on expiry|suspension|suspended initiator|workspace jobs stay blocked|lost Workbench response|organization|Organization|workspace deletion|account deletion|legacy ownership|private abuse reports|revocation stops in-flight|pending notification loses|revoked watch|restoring a role|bearer auth fails closed|administrators manage|signed webhook retries|source retries|polling durably|public project progress|anonymous publication|only the invited account'
pnpm test:e2e admin-settings.spec.ts publication-preview.spec.ts -g 'restore a workspace|private abuse reports|suggestion|publishes and withdraws a Story' --retries=0
```

## Upgrade and recovery

Drain the API and worker before `pnpm db:migrate`. Migration `0078_scope_suspension` defaults both restrictions to false. A fresh database and an upgrade from `0077_story_comments` both reached `0078_scope_suspension`. Running the migration command again preserved the organization, workspace, administrator flag, suggestion policy and saved draft. No workspace was blocked.

The earlier restart test used a database populated at `c6e56cf9`. After the administrator suspended the organization and restarted the API, the member saw no workspaces. Restoration and another restart returned the original workspace list. The analysis stayed cancelled and the token stayed revoked.

Use Reports, Manage suspensions to restore each restricted scope separately. Review current grants before replacing tokens, issuing invitations or resuming Schedules. Review each Public revision before publishing again. Reconcile command journals before retrying interrupted work. Stop if records, access or visibility differ. Older binaries ignore the restrictions, so reconcile suspension decisions before reopening a restored installation.
