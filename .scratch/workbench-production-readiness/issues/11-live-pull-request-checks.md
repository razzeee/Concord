# 11: Qualify live pull request checks

**What to build:** A reviewer can trust that reviews, checks and log excerpts refer to the selected repository and pull request head on Forgejo and GitLab.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**External prerequisites:** Confirm access to disposable Forgejo and GitLab repositories with working CI jobs and readable logs.

- [ ] Use disposable repositories with overlapping pull request numbers on both providers. Verify review decisions, comments and job links against the remote records.
- [ ] Push a new head during a wait. Verify that earlier checks and logs cannot be reported as current.
- [ ] For a failed job, verify a bounded, redacted excerpt and a link. If logs are unavailable, show the reason and a usable fallback link.
- [ ] Record host versions, repository identities, revisions and outcomes. Mark unavailable live environments as blockers rather than counting simulated results.

## Live qualification

On 2026-12-12, Workbench at `70486852` read two private repositories on Forgejo 17.0.2. The wait previously returned a relative Actions path. It now returns the absolute job link on the configured host.

| Repository and request                                                         | Head                                       | Remote records matched by Workbench                                                                                                        |
| ------------------------------------------------------------------------------ | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `qualadmin/t11-a` (2), [PR #1](http://127.0.0.1:18431/qualadmin/t11-a/pulls/1) | `3429e8ad447ed613182012dcd00fe8dd837936ed` | Review 1, approval 3, comment 2, [failed job 2](http://127.0.0.1:18431/qualadmin/t11-a/actions/runs/1/jobs/0/attempt/1)                    |
| `qualadmin/t11-b` (3), [PR #1](http://127.0.0.1:18431/qualadmin/t11-b/pulls/1) | `f690b3fd3225f250d7be31cfe6e3c4524a278998` | Review 2, changes requested in review 4, comment 5, [failed job 3](http://127.0.0.1:18431/qualadmin/t11-b/actions/runs/1/jobs/0/attempt/1) |

After the status response arrived and before the wait rechecked the head, a push advanced `t11-a` to `0f0ac21fd6c6a17c545ae4a488dfeb532dd93650`. The wait returned `Head changed`. Workbench marked job 2 stale against the new head and returned no excerpt. A fresh read showed both earlier reviews as stale and linked [job 4](http://127.0.0.1:18431/qualadmin/t11-a/actions/runs/2/jobs/0/attempt/1).

All three excerpts retained the repository-specific failure marker, replaced the synthetic password with `[REDACTED]` and measured 9,272 bytes each as JSON. For missing job 999999, Workbench explained that the host returned no job link or commit and linked the selected repository's Actions page.

GitLab remains blocked. The disposable host credential was unavailable, so the two-project review, push and log checks still need a live run.
