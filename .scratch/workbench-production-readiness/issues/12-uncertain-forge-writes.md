# 12: Reconcile uncertain forge writes

**What to build:** An engineer can recover after a lost Forgejo or GitLab response without duplicating an external action or overwriting another contributor's edits.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**External prerequisites:** Verify write and CI retry access on disposable Forgejo and GitLab repositories and confirm that the test environment can drop responses.

- [ ] Drop responses after successful issue creation, comments, pull request creation and CI retries. Retry with the original identity and verify remote counts on both providers.
- [ ] Verify that comments reconcile against the intended issue or pull request even when their numbers match. Keep writes scoped to the original actor and repository.
- [ ] Exercise edits, close and reopen where conditional writes are supported. Reject stale revisions and offer a direct link when safe editing is unavailable.
- [ ] Report a newer CI attempt separately from proof that the caller requested it. Leave uncertain results unconfirmed without submitting another retry.
