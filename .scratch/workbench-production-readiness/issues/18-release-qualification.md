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

### Live CI and recovery on `8d9e0566ab886524dc8b5fda671db4ea7b21bf4e`

Only this ticket changed since `7662037a`. On 2026-12-13, disposable Forgejo 17.0.2 and GitLab CE 19.6.3 hosts ran deliberately failing jobs with Forgejo Runner 12.13.3 and GitLab Runner 19.6.0. Both providers used request number 1 in two private repositories.

| Repository        | Head before push                           | Head after push                            | Failed job IDs |
| ----------------- | ------------------------------------------ | ------------------------------------------ | -------------- |
| `qualadmin/t11-a` | `ac71c1c9dffb1a5a2c0300a8599de374f602f7c6` | `d89afbc1f592525b10e4596c8561e5020d78764b` | 1, 3           |
| `qualadmin/t11-b` | `9b3c866a34a003f3f334958eb2c9d31871625a21` | No push                                    | 2              |
| `root/t11-a`      | `156a43cd9999ae4ad304fce20f46bff5f74c02ab` | `4abfeee9b41a9107598cf7bcb017134000364652` | 7, 8           |
| `root/t11-b`      | `c4109aee9e4ea4f531bbd1cd2045e091cf478776` | `e5ffca5ccdaf0205ed6f1001d00574400d2f6850` | 2, 9           |

Workbench matched comments, reviews and job links to each repository. Forgejo returned approval 3 and change request 4. GitLab returned both approvals without a commit ID. The excerpts retained the failure marker and redacted the synthetic password. They measured 9,272 bytes on Forgejo and 9,304 on GitLab as JSON. Missing jobs linked to the repository's CI page.

When the provider exposed the new head before Workbench rechecked it, the wait returned `Head changed` and withheld the old log. On an earlier push to `root/t11-a`, GitLab accepted the push but still reported `7a6f006a50bb2b29c0df473f548679a472b52786` on the immediate merge request read. The wait returned job 1. A fresh read showed `156a43cd` and job 7. The two GitLab pushes in the table allowed the merge request API to catch up before the recheck.

The [write recovery scenarios](12-uncertain-forge-writes.md) dropped successful responses for issue creation, pull request creation, two comments and one CI retry per repository. The test read back one issue, one pull request and one marked comment on each. Reusing an identity with a different actor or connection failed. Workbench refused unsafe edits. Direct edits closed and reopened the issue and changed the request title.

| Repository           | Head                                       | Run | Jobs after recovery |
| -------------------- | ------------------------------------------ | --- | ------------------- |
| `qualadmin/t12-east` | `466161adcf32434c22e16521c63ef2b720eefd4e` | 4   | Job 4, attempt 2    |
| `qualadmin/t12-west` | `1f64a612d1f5529b23ff62f83df71dd33980a497` | 5   | Job 5, attempt 2    |
| `root/t12-east`      | `faf08ad33136fc015c88b63891956ed037698046` | 3   | Jobs 3 and 5        |
| `root/t12-west`      | `60ab342c591643acb9e024b2a506359cce968b34` | 4   | Jobs 4 and 6        |

PostgreSQL held 20 requests and 16 receipts. All four retries remained unconfirmed. Reconciliation sent no duplicate POST. The disposable hosts have been removed.

### Local KVM rehearsal

The non-root runner used Linux `7.3.8-300.fc45.x86_64`, the browser fixture from `tests/guest/build.sh` and disposable PostgreSQL 17.11. The local image digest identified the files under test. It did not establish their provenance.

`pnpm test:isolation` passed. The runner preallocated the guest disks, rejected writes to the base and exhausted the writable disk after 1,003,487,232 bytes. CPU, memory, process, cancellation and guest loss checks passed.

`pnpm test:acceptance` passed the editing guest test, runner preview test, nine signed-command tests and three Story Browser check tests. These included interrupted private delivery and replay of a timeout receipt. The final Workbench API suite failed on the temporary filesystem. Separate runs on native storage passed the isolated preview and shared edit scenarios. The reviewed capture still failed during guest disk allocation, including with separate runner and worktree storage.

### Candidate `cb2254185620cddda1478db0a3ae4a5ac4cb8bc8`

On 2026-12-13, a simulated GitLab response reproduced the old job result while the merge request still showed the previous commit. Workbench now reads the source project's branch for open merge requests. The regression tests returned `Head changed` when a fork advanced before or during the status read. An inaccessible branch blocked delivery.

On Linux x86-64 with Node 24.22.0 and pnpm 10.33.2, `pnpm verify:local` passed formatting, lint, UI lint, build, type checks, tests and database migrations. `pnpm test` passed 721 Vitest tests and 8 Node tests. Vitest skipped 512 tests. Against disposable PostgreSQL 17.11, `pnpm test:integration` passed 363 API tests and 233 worker tests. Three guest tests skipped.

`pnpm test:e2e workbench- schedules story-browser-checks integrated-findings delivery-revisions` passed all 80 desktop and narrow tests with the light Playwright default and all 80 with the dark default. The tests used the built web app and simulated API responses. Some tests set their own theme, including the Story Browser check.

`pnpm test:isolation` and `pnpm test:acceptance` stopped before launching a guest. Neither the pinned image directory nor the trusted digest was configured.

### Release blockers

Repeat isolation and the full acceptance suite on the dedicated runner with adequate native storage, a trusted guest image and an independently supplied digest.

Repeat live forge qualification on this candidate. On GitLab, push during a wait and verify that Workbench withholds the old job while the merge request API still reports the previous commit.

Staging access and the independent assessment were unavailable. The release owner still needs the security review and a successful staging restore with the candidate images.

### Release decision

Pending release owner review. Production approval remains open.
