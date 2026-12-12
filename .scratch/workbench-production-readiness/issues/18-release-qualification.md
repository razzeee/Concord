# 18: Qualify the release revision

**What to build:** A release owner can decide whether to approve production deployment from evidence tied to the exact candidate revision.

**Blocked by:** 01: Propose a Context draft from findings; 02: Refresh linked forge issues live; 03: Review or decline a private request; 04: Deliver one private response; 05: Test interrupted private delivery; 06: Open an isolated exploratory preview; 07: Explore responsive interactions; 08: Share exploratory evidence; 09: Verify shared waits and cancellation; 10: Recover waits after interruptions; 11: Qualify live pull request checks; 12: Reconcile uncertain forge writes; 13: Verify Schedules across clock changes; 14: Verify handoff and undo under contention; 15: Verify report access after restart; 16: Verify access changes across Workbench; 17: Rehearse upgrade, restore and rollback

**Status:** ready-for-agent

**External prerequisites:** Check access to staging, both forge providers and the dedicated runner. A release owner must review the independent security assessment and restore evidence before approving production.

- [ ] Record the candidate revision, environment, commands, results and skipped checks. Run repository checks, database integration and affected browser flows on desktop and narrow screens in both themes.
- [ ] Verify live forge results, pinned KVM guest isolation, preallocated disk limits and signed-command acceptance on the release revision.
- [ ] Attach the independent security review and successful staging restore evidence. Confirm that both apply to the release candidate.
- [ ] Identify missing infrastructure, skipped required checks and unresolved findings as release blockers. Record the release decision separately from the evidence.

## Comments

### Local evidence for `2976ead00cdb62cf185db4729d2c17a7d987b8bc`

On 2026-12-12, the following checks ran on Linux x86-64 with Node 24.22.0 and pnpm 10.33.2:

- `pnpm check`, `pnpm build`, `pnpm format:check` and `pnpm lint` passed.
- `pnpm test` passed 715 tests and skipped 512.
- `pnpm test:integration` against disposable PostgreSQL 17.11 passed 360 API tests and 233 worker tests. Three API tests skipped. These suites overlap with `pnpm test`.
- `pnpm test:e2e workbench-navigation workbench-waits workbench-repositories` passed 24 desktop and narrow tests against the built web app with simulated API responses. Navigation covered light and dark modes.

### Release blockers

`pnpm test:isolation` and `pnpm test:acceptance` stopped before boot. The runner needs a trusted guest directory and an independently supplied image digest. Disk preallocation, isolation and signed commands still need verification on this revision.

The [live check results](11-live-pull-request-checks.md) and [write recovery counts](12-uncertain-forge-writes.md) predate the final retry and authorization fixes. Repeat both on the candidate. The disposable hosts have been removed. Their links identify test records and no longer open.

The release owner still needs the independent security assessment, a successful staging restore with the candidate images and the remaining browser and runner results. No production decision has been recorded.
