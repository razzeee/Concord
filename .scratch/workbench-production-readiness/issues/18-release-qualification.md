# 18: Qualify the release revision

**What to build:** A release owner can decide whether to approve production deployment from evidence tied to the exact candidate revision.

**Blocked by:** 01: Propose a Context draft from findings; 02: Refresh linked forge issues live; 03: Review or decline a private request; 04: Deliver one private response; 05: Test interrupted private delivery; 06: Open an isolated exploratory preview; 07: Explore responsive interactions; 08: Share exploratory evidence; 09: Verify shared waits and cancellation; 10: Recover waits after interruptions; 11: Qualify live pull request checks; 12: Reconcile uncertain forge writes; 13: Verify Schedules across clock changes; 14: Verify handoff and undo under contention; 15: Verify report access after restart; 16: Verify access changes across Workbench; 17: Rehearse upgrade, restore and rollback

**Status:** ready-for-agent

**External prerequisites:** Check access to staging, both forge providers and the dedicated runner. A release owner must review the independent security assessment and restore evidence before approving production.

- [x] Record the candidate revision, environment, commands, results and skipped checks. Run repository checks, database integration and affected browser flows on desktop and narrow screens in both themes.
- [ ] Verify live forge results, pinned KVM guest isolation, preallocated disk limits and signed-command acceptance on the release revision.
- [ ] Attach the independent security review and successful staging restore evidence. Confirm that both apply to the release candidate.
- [ ] Identify missing infrastructure, skipped required checks and unresolved findings as release blockers. Record the release decision separately from the evidence.

## Comments

### Candidate `7662037ab5ecc76544a6f0a96759c786f0788016`

On 2026-12-13, the following checks ran on Linux x86-64 with Node 24.22.0 and pnpm 10.33.2:

- `pnpm check`, `pnpm build`, `pnpm format:check` and `pnpm lint` passed.
- `pnpm test` passed 718 Vitest tests and 8 Node tests. Vitest skipped 512 tests.
- `pnpm test:integration` against disposable PostgreSQL 17.11 passed 360 API tests and 233 worker tests. Three guest tests skipped. These suites overlap with `pnpm test`. The handoff and undo test timed out on `5922071e` during concurrent browser runs. The full integration suite passed separately on the candidate with the original timeout.
- `pnpm test:e2e workbench- schedules story-browser-checks integrated-findings delivery-revisions` passed 80 desktop and narrow tests with each of the light and dark Playwright defaults. The tests used the built web app and simulated API responses. Some tests set their own theme. The Story Browser check fixes desktop to light and narrow to dark. Both extra runs with those themes reversed passed.

### Disposable Forgejo 17.0.2

On `5922071e`, `get_pull_request` rejected Forgejo's empty SHA before any checks existed. On the candidate, the Workbench wait stayed pending. A test failure status appeared for the pinned head. A push during the next status read returned `Head changed`. The new head had no checks.

| Private repository               | Original head                              | New head                                   | Review |
| -------------------------------- | ------------------------------------------ | ------------------------------------------ | ------ |
| `concord-admin/check-east-dc0ea` | `8ccfcfd1759639d7f4616de00d8d4ca82e2b6400` | `6d787828aabe748a0bbaab5cb81d6de54eca0ea4` | 3      |
| `concord-admin/check-west-09b26` | `9a349c6aa13be5a553f5c6723d59a7688d352894` | `0b08b31c202c274282c78839caed07d2edcd1af0` | 4      |

In each repository, the adapter test dropped four successful POST responses. Recovery found one issue, one pull request and one marked comment on each, with no second POST. Both repositories used issue number 1 and pull request number 2. Review IDs and text matched. Workbench declined unsafe edits and supplied a link for unavailable logs. Direct Forgejo edits changed the title, closed the issue and reopened it. The test used commit statuses rather than CI jobs. The disposable host has been removed.

### Release blockers

`pnpm test:isolation` and `pnpm test:acceptance` stopped before boot. The runner needs a trusted guest directory and an independently supplied image digest. Disk preallocation, isolation and signed commands still need verification on this revision.

No live CI runner or disposable GitLab host was configured. Repeat the [live checks](11-live-pull-request-checks.md) and [write recovery scenarios](12-uncertain-forge-writes.md) with real jobs, log redaction and reruns on both providers. The earlier results predate the candidate.

Staging access and the independent assessment were unavailable. The release owner still needs the security review and a successful staging restore with the candidate images.

### Release decision

Pending release owner review. Production approval remains open.
