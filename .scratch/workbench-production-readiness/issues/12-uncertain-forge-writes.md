# 12: Reconcile uncertain forge writes

**What to build:** An engineer can recover after a lost Forgejo or GitLab response without duplicating an external action or overwriting another contributor's edits.

**Blocked by:** None (can start immediately)

**Status:** completed

**External prerequisites:** Verify write and CI retry access on disposable Forgejo and GitLab repositories and confirm that the test environment can drop responses.

- [x] Drop responses after successful issue creation, comments, pull request creation and CI retries. Retry with the original identity and verify remote counts on both providers.
- [x] Verify that comments reconcile against the intended issue or pull request even when their numbers match. Keep writes scoped to the original actor and repository.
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

On 2026-12-12, the wrapper discarded five successful POST responses per private GitLab CE 19.6.3 project. Workbench at `9410045f` recovered each issue, merge request and comment with the original identity. Changing the actor or repository blocked recovery. GitLab listed one issue and one merge request per project, each with one user comment. The recovered note IDs matched their targets even though both targets had number 1.

| Project         | Head                                       | Recovered notes                                                                                                                                                      | CI retry                                                                       |
| --------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `root/t12-east` | `9baaf93d98ee67115a3a01fbb6cff20e5d0f1565` | [Issue #1](http://127.0.0.1:18432/root/t12-east/-/work_items/1#note_8), note 8. [MR !1](http://127.0.0.1:18432/root/t12-east/-/merge_requests/1#note_9), note 9.     | [Pipeline 2](http://127.0.0.1:18432/root/t12-east/-/pipelines/2), jobs 3 and 7 |
| `root/t12-west` | `3a9288924e95d51448e08928d1030c555c4a6a3d` | [Issue #1](http://127.0.0.1:18432/root/t12-west/-/work_items/1#note_11), note 11. [MR !1](http://127.0.0.1:18432/root/t12-west/-/merge_requests/1#note_12), note 12. | [Pipeline 4](http://127.0.0.1:18432/root/t12-west/-/pipelines/4), jobs 5 and 8 |

GitLab listed the original failed job and one new failed job per pipeline with `include_retried=true`. Workbench left both retry requests unconfirmed in PostgreSQL 17 and sent no second retry.

GitLab returned weak ETags. It accepted a stale `If-Match` when closing and reopening each issue and changing each merge request title. Workbench rejected stale revisions and returned direct links for current revisions.
