# 02: Destructive Code replacement, cancellation, and retry recovery

**What to build:** Complete the Code import safety and reverse-state lifecycle so users can see upfront whether a managed Forgejo repository already has non-seed commits, explicitly confirm destructive replacement when desired, cancel queued or in-flight imports cooperatively, and retry failed or cancelled runs with pre-filled non-secret fields and freshly entered credentials.

**Blocked by:** 01: End-to-end Code import into a seed-only managed Forgejo repo

**Status:** ready-for-agent

- [ ] A lightweight live pre-flight check informs the Import view upfront whether the managed Forgejo repository is `seed_only` or `has_existing_commits`, while the worker still re-verifies fail-closed under the repository advisory lock (returning `repository_not_empty` if a commit landed after submission).
- [ ] When `has_existing_commits` is detected, the UI requires explicit destructive-replace confirmation before submitting `replaceExisting: true`.
- [ ] On `replaceExisting: true`, the worker pushes all source branches and tags, updates Forgejo `default_branch` and Concord `repository_connections` (`sourceGeneration + 1`, `generation + 1`) + enqueues `application-reindex`, and then prunes all pre-existing managed branches and tags not present in the source repository.
- [ ] If a Code import fails mid-push (leaving the managed repo no longer seed-only), subsequent attempts remain fail-closed (`repository_not_empty`) and the UI clearly distinguishes pre-push failures (repo untouched) from mid-push failures (requiring explicit `replaceExisting: true` to retry).
- [ ] Users can cancel a `queued` or `running` import via `POST .../cancel`: queued jobs cancel immediately, in-flight runs stop cooperatively before the final atomic push/update, and `credentialEncrypted` is nulled on cancellation.
- [ ] Clicking **Retry** on a failed or cancelled run pre-fills all non-secret fields (source URL, username if any) and prompts for a fresh one-time token (creating a new import run), while keeping token values out of React Query cache, URLs, `localStorage`, and cleared from form state on submit/unmount.
- [ ] Covered by `apps/runner` and DB-backed integration tests for `replaceExisting: true` ref pruning, mid-push fail-closed recovery, cooperative cancellation, and credential wiping.
