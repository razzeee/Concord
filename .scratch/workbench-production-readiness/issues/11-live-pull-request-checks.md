# 11: Qualify live pull request checks

**What to build:** A reviewer can trust that reviews, checks and log excerpts refer to the selected repository and pull request head on Forgejo and GitLab.

**Blocked by:** None (can start immediately)

**Status:** completed

**External prerequisites:** Confirm access to disposable Forgejo and GitLab repositories with working CI jobs and readable logs.

- [x] Use disposable repositories with overlapping pull request numbers on both providers. Verify review decisions, comments and job links against the remote records.
- [x] Push a new head during a wait. Verify that earlier checks and logs cannot be reported as current.
- [x] For a failed job, verify a bounded, redacted excerpt and a link. If logs are unavailable, show the reason and a usable fallback link.
- [x] Record host versions, repository identities, revisions and outcomes. Mark unavailable live environments as blockers rather than counting simulated results.

## Live qualification

On 2026-12-12, Workbench at `70486852` read two private repositories on Forgejo 17.0.2. The wait previously returned a relative Actions path. It now returns the absolute job link on the configured host.

| Repository and request                                                         | Head                                       | Remote records matched by Workbench                                                                                                        |
| ------------------------------------------------------------------------------ | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `qualadmin/t11-a` (2), [PR #1](http://127.0.0.1:18431/qualadmin/t11-a/pulls/1) | `3429e8ad447ed613182012dcd00fe8dd837936ed` | Review 1, approval 3, comment 2, [failed job 2](http://127.0.0.1:18431/qualadmin/t11-a/actions/runs/1/jobs/0/attempt/1)                    |
| `qualadmin/t11-b` (3), [PR #1](http://127.0.0.1:18431/qualadmin/t11-b/pulls/1) | `f690b3fd3225f250d7be31cfe6e3c4524a278998` | Review 2, changes requested in review 4, comment 5, [failed job 3](http://127.0.0.1:18431/qualadmin/t11-b/actions/runs/1/jobs/0/attempt/1) |

After the status response arrived and before the wait rechecked the head, a push advanced `t11-a` to `0f0ac21fd6c6a17c545ae4a488dfeb532dd93650`. The wait returned `Head changed`. Workbench marked job 2 stale against the new head and returned no excerpt. A fresh read showed both earlier reviews as stale and linked [job 4](http://127.0.0.1:18431/qualadmin/t11-a/actions/runs/2/jobs/0/attempt/1).

All three excerpts retained the repository-specific failure marker, replaced the synthetic password with `[REDACTED]` and measured 9,272 bytes each as JSON. For missing job 999999, Workbench explained that the host returned no job link or commit and linked the selected repository's Actions page.

### GitLab

On 2026-12-12, GitLab CE 19.6.3 returned `target_url: null` for both private projects. Workbench at `9410045f` linked the merge request instead of the failed job. At `5fb82caf`, the wait matched each job ID and commit before it used the job URL.

| Project and request                                                             | Head                                       | Remote records matched by Workbench                                                           |
| ------------------------------------------------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `root/t11-a` (2), [MR !1](http://127.0.0.1:18432/root/t11-a/-/merge_requests/1) | `c20cf4fd1e12ae8839f7bd434f2b86d4b6165697` | Approval by `root`, notes 1 and 2, [failed job 4](http://127.0.0.1:18432/root/t11-a/-/jobs/4) |
| `root/t11-b` (5), [MR !1](http://127.0.0.1:18432/root/t11-b/-/merge_requests/1) | `b9c7dfd36a8ebca188d34cc9f1cdff35caff6298` | No approvals, notes 4 and 5, [failed job 6](http://127.0.0.1:18432/root/t11-b/-/jobs/6)       |

After GitLab returned the statuses and before Workbench rechecked the head, a push advanced `t11-a` to `cde3e7fe553eb2be9bd7df56d072947299695813`. The wait returned `Head changed`. Workbench marked job 4 stale and withheld its excerpt. A fresh wait linked [job 9](http://127.0.0.1:18432/root/t11-a/-/jobs/9). GitLab retained the merge request approval without identifying the approved commit.

Each of the three excerpts measured 9,304 bytes as JSON, kept the project-specific failure marker and replaced the synthetic password with `[REDACTED]`. For missing job 999999, Workbench explained that GitLab returned no job link or commit and linked the selected project's pipelines page.
