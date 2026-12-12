# 12: Reconcile uncertain forge writes

**What to build:** An engineer can recover after a lost Forgejo or GitLab response without duplicating an external action or overwriting another contributor's edits.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**External prerequisites:** Verify write and CI retry access on disposable Forgejo and GitLab repositories and confirm that the test environment can drop responses.

- [ ] Drop responses after successful issue creation, comments, pull request creation and CI retries. Retry with the original identity and verify remote counts on both providers.
- [ ] Verify that comments reconcile against the intended issue or pull request even when their numbers match. Keep writes scoped to the original actor and repository.
- [x] Exercise edits, close and reopen where conditional writes are supported. Reject stale revisions and offer a direct link when safe editing is unavailable.
- [x] Report a newer CI attempt separately from proof that the caller requested it. Leave uncertain results unconfirmed without submitting another retry.

## Live qualification

On 2026-12-12, a fetch wrapper discarded successful responses from Forgejo 17.0.2 on two private repositories. Workbench used disposable PostgreSQL 17 to retain each request. Retrying with the original identity left one issue, one pull request and one marked comment on each target per repository. Changing the actor or repository failed before another write.

| Repository           | Head                                       | Recovered records                                                                                                                                                                   | CI retry                                                                                      |
| -------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `qualadmin/t12-east` | `1ba6d16d6273be739f868eac45b9d5873b1c34c2` | [Issue #1](http://127.0.0.1:18431/qualadmin/t12-east/issues/1#issuecomment-12), comment 12. [PR #2](http://127.0.0.1:18431/qualadmin/t12-east/pulls/2#issuecomment-13), comment 13. | [Job 5, attempt 2](http://127.0.0.1:18431/qualadmin/t12-east/actions/runs/1/jobs/0/attempt/2) |
| `qualadmin/t12-west` | `facba01387fb8ad4213de7a4a250065d6cf8446e` | [Issue #1](http://127.0.0.1:18431/qualadmin/t12-west/issues/1#issuecomment-18), comment 18. [PR #2](http://127.0.0.1:18431/qualadmin/t12-west/pulls/2#issuecomment-19), comment 19. | [Job 6, attempt 2](http://127.0.0.1:18431/qualadmin/t12-west/actions/runs/1/jobs/0/attempt/2) |

Each rerun returned HTTP 204 once. Forgejo reused the job IDs and reported the new attempt only on the jobs. Workbench at `17cb3532` read attempt 2 on both repositories without another POST. The database test confirmed that an advance leaves the caller's request unconfirmed.

Forgejo returned no ETags. Direct API requests with a stale `If-Match` still closed and reopened each issue and edited each pull request title. Workbench rejected stale revisions and returned direct links for current revisions. The API test also recovered a lost pull request response without pushing later edits.

GitLab remains blocked. The disposable host credential was unavailable. The same-number issue and merge request tests passed with simulated responses. Live counts, retry behavior and edit support still need verification.
