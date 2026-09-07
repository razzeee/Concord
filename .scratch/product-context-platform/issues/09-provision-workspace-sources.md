# 09: Provision workspace sources automatically

**What to build:** Give each new workspace ready-to-use context and application sources by provisioning and connecting dedicated repositories in the bundled Forgejo through the durable workspace setup flow.

**Blocked by:** 07: Connect a Forgejo repository.

**Status:** completed

- [x] An operator can configure one platform Forgejo service account for automatic workspace provisioning without exposing its credential to workspace users, API responses, logs, or audit metadata.
- [x] Creating a workspace durably creates dedicated context and application repositories, seeds each with a valid initial commit, connects both sources, installs authenticated webhooks, and records their exact initial revisions.
- [x] Repository names and provisioning operations are deterministic and idempotent, so retries and worker restarts do not create duplicate repositories, connections, webhooks, commits, or setup effects.
- [x] Workspace setup reports provisioning progress and actionable failure states; administrators can retry failed setup after Forgejo or its credential becomes available.
- [x] Owners can later replace an automatically provisioned source through the existing source-management rules without inheriting the platform service credential. The original repository remains platform-owned with explicit retention disclosure, as approved by the user.
- [x] Existing workspaces are not provisioned by migration; automatic provisioning applies when a workspace is created after the feature is enabled.
- [x] Tests cover fresh Compose deployment, concurrent workspace creation, partial failure at each external effect, retry recovery, credential revocation, cross-workspace isolation, and secret exclusion.

## Comments

### 2026-09-05 implementation and approved policy

Implemented and verified on the current branch, without a commit. Most provisioning already existed: deterministic private repositories, initial seed commits, authenticated webhooks, exact revisions, reindex jobs, progress events, and administrator retry. This change closes the creation-time eligibility and source-replacement gaps rather than replacing that flow.

- The API inserts the existing provisioning record in the workspace-creation transaction when `PROVISIONING_FORGEJO_URL` is configured. The worker uses that record, not its current configuration, to decide eligibility. Older queued workspaces without a record remain unprovisioned. Eligible setup with missing worker configuration records a retryable failure instead of reporting ready. No schema migration or backfill was added.
- Compose passes the provisioning URL to the API but keeps the service token in the worker. README documents enablement, required Forgejo permissions, reachable webhook configuration, and the administrator retry endpoint.
- Direct source replacement never reuses the active managed credential, including for the same URL. The active source keeps its managed flag and provider provenance until synchronization succeeds. Failure discards the candidate without losing the active source; success clears managed ownership and promotes only the candidate credential. A missing candidate credential is no longer mistaken for a concurrent credential change.
- Duplicate overlapping setup deliveries cannot repeat committed source audit effects or regress ready setup to failed after another delivery completes. Provider errors are sanitized before being rethrown to the job runner, as well as in persisted activity and audit metadata.
- Approved retention policy: replacing or removing a source does not delete or transfer the original automatically provisioned repository. Its contents and platform service-account access remain with the platform. Replacement sources never inherit the platform credential. The Sources page discloses this before replacement/removal, and README records the same policy. Connecting the original private URL as a replacement requires user-supplied credentials; this does not revoke platform ownership of that original repository.

### Verification

Focused red/green tests reproduced and then verified credential isolation, preserved provenance on failed/successful synchronization, creation-time eligibility, missing worker configuration, duplicate setup effects, late-failure fencing, and sanitized job errors. Tests use the existing API routes, exported worker handlers, and Forgejo provider boundaries agreed with the user.

- `pnpm check` passed repeatedly, including after the final implementation changes.
- `pnpm test:runner-host` passed all 19 tests.
- `TEST_DATABASE_URL=postgres://concord:concord@127.0.0.1:55439/concord pnpm -r --workspace-concurrency=1 test` passed all 294 enabled tests, including 50 API and 79 worker tests against disposable PostgreSQL. The 5 live Forgejo tests skip in this command and were run separately by acceptance.
- `COMPOSE_PROJECT_NAME=concord-issue09-acceptance POSTGRES_PORT=55440 WEB_PORT=54180 API_HOST_PORT=54100 FORGEJO_PORT=53000 MINIO_API_PORT=59000 MINIO_CONSOLE_PORT=59001 pnpm test:acceptance` completed successfully on fresh volumes. Production images built, all seven services became healthy, bootstrap idempotency passed, all 50 API and 79 worker tests passed, and all 5 live Forgejo provider tests passed.
- Final browser acceptance reported 7 first-attempt passes and 1 flaky pass on retry across desktop and narrow projects. The narrow analysis test timed out after 5 seconds waiting for a replacement revision at `tests/e2e/walking-skeleton.spec.ts:291`, then passed on retry. The Sources retention-disclosure assertion passed in both viewport projects. An earlier fresh-Compose run in this session passed all 8 browser tests without retries.
- `git diff --check` passed. Builds emitted non-fatal dependency annotation and bundle-size warnings.

No unresolved architecture or retention-policy decision remains. The checked criteria reflect the automated coverage above, not an exhaustive live fault-injection campaign. Partial external failures, overlap, and retry recovery are exercised through injected provider failures and durable handler re-entry; no live worker-kill experiment was run at every repository, seed-commit, or webhook boundary. The browser timing flake remains a verification caveat. No commit was created.

### Review reopening and provider-cardinality blocker

The subsequent review supersedes the completion assessment above. Replacement safety, idempotent external effects, and retryability are reopened. Passing earlier tests did not establish safety for the following cases:

- API repository PUT and worker synchronization use different advisory lock keys. Their reads and updates can race, restoring an old active credential or discarding a newer pending candidate.
- Saving owner Forgejo credentials overwrites the managed provider connection and detaches both managed sources before a replacement repository synchronizes. The sibling source and failed-replacement fallback are not preserved.
- Overlapping provisioning calls can both observe no webhook and create separate hooks before the source-save lock. The earlier fake provider returned a constant hook ID and did not reproduce this remote race.
- Authorization denial leaves a precreated provisioning row in `provisioning` while recording a terminal operation key. Administrator retry cannot recover that state.

Investigation confirms a schema decision is needed for provider replacement. `forgejo_connection_workspace_unique` permits exactly one Forgejo connection per workspace. Both active sources reference that row, which also owns the old provider identity, API token, webhook secret, and callback ID. Existing pending-source columns can preserve active sources during synchronization, but cannot retain the managed provider alongside a new owner provider under that uniqueness constraint. Keeping only the active Git credentials would still lose the sibling's authenticated webhook connection.

Smallest proposed change, awaiting approval: allow at most one managed and one owner Forgejo connection per workspace, keep the managed row and its callbacks intact, and constrain owner-facing queries to the owner row. Replacement candidates use the owner connection and promote only after successful synchronization. This requires a cardinality migration and corresponding query/UI changes; it is not a general multiple-owner-provider feature. The user explicitly requested a blocker rather than an unapproved multi-provider architecture change.

No implementation fixes or tests were run during this blocker investigation. All four review findings remain open. No commit was created.

### Approved two-connection model and review fixes

The user approved one managed plus one owner Forgejo connection per workspace. This resolves the cardinality blocker above. All four review findings are now addressed, with the existing uncommitted changes preserved.

- Migration `0019_fat_wendell_vaughn.sql` replaces workspace-only uniqueness with uniqueness on workspace and managed status. It preserves existing provider rows, credentials, callback identities, and source references. API owner-provider reads and failure updates explicitly filter `managed = false`; provisioning explicitly selects `managed = true`.
- Saving owner credentials no longer overwrites the managed provider or detaches either managed source. If an owner provider changes while a managed source has a pending replacement, only that pending candidate is discarded. Active managed credentials, metadata, and the sibling remain intact. API tests verify the original authenticated callback still accepts a signed delivery and owner-provider failures do not change managed-provider health. Worker tests verify successful and failed owner-provider and direct replacements preserve the sibling.
- API source PUT, provider selection, manual synchronization, and worker synchronization lock the source row before reading fields used in updates. This supplies a shared row fence despite different advisory keys. Deterministic PostgreSQL tests hold a concurrent source update open, wait until the public API or worker handler reaches the locked row, then commit. They verify the API cannot restore old platform credentials and worker success/failure cannot discard a newer candidate or record its predecessor's revision against it.
- Same-workspace provisioning holds a nonblocking PostgreSQL session advisory lock across external effects, not an open transaction. Setup database work uses that same dedicated session, avoiding a second pool checkout while the lock is held. The session is unlocked and destroyed in `finally`; a competing job throws `workspace_provisioning_busy` before contacting Forgejo and uses the durable job retry path. The replacement overlap test calls the real Forgejo provider's webhook implementation with a controlled HTTP fixture that allocates distinct POST IDs, rather than returning a constant fake hook ID. It verifies only one webhook POST per source and inert duplicate re-entry after completion. Existing partial-failure retries also exercise lock release on errors.
- Authorization denial records `failed`, step `authorization_denied`, and error `workspace_setup_denied`. Its retryable activity event has a separate denial key, leaving the completion key available. Tests verify an unauthorized system retry is denied, an authorized administrator without workspace membership can complete setup, and the administrator API enqueues the original operation for authorization-denied as well as provider-failed setup.
- Sources offers owner-provider selection while a managed provider remains active. Review policy stays unavailable until context is synchronized through the owner connection. Activity offers administrator retry for retryable setup denials. README describes the two-connection and serialization behavior; the approved retained-original policy remains unchanged.

### Final verification after review fixes

- Focused API and worker tests were run red before the relevant fixes and green afterward. `pnpm check` passed regularly; a test-only Promise type error found by typecheck was corrected before final verification.
- `pnpm test:runner-host` passed 19 tests.
- `TEST_DATABASE_URL=postgres://concord:concord@127.0.0.1:55439/concord pnpm -r --workspace-concurrency=1 test` passed all 301 enabled package tests, including 53 API and 83 worker tests. The 5 live Forgejo tests skip in this command and were run by acceptance.
- `COMPOSE_PROJECT_NAME=concord-issue09-acceptance POSTGRES_PORT=55440 WEB_PORT=54180 API_HOST_PORT=54100 FORGEJO_PORT=53000 MINIO_API_PORT=59000 MINIO_CONSOLE_PORT=59001 pnpm test:acceptance` passed on fresh volumes. Production builds and all seven health checks passed. All 8 desktop/narrow browser tests passed without retries, including retention disclosure and the new check that saving owner credentials and replacing context leaves the managed application revision unchanged. All 53 API, 83 worker, and 5 live Forgejo tests passed within acceptance.
- Final `pnpm check` and `git diff --check` passed. Builds still emit non-fatal dependency annotation and bundle-size warnings.

No unresolved blocker remains for the four reviewed findings. These results do not claim live process-kill or network-partition testing at every external-effect boundary. The earlier browser timing flake remains in the history above; it did not recur in the final acceptance run. Changes remain uncommitted for parent review and commit.

### Second review: credential rotation recovery

Both additional credential-rotation findings were reproduced test-first and fixed without committing or changing the approved ownership model.

- Provisioning no longer requires a completed managed source to have `current` status before refreshing its credential. This avoids the completed-source event shortcut that previously retained a revoked token after partial setup and a failed source synchronization. After authenticated webhook setup succeeds, the worker locks and rechecks the active source's managed ownership, deletion state, source generation, URL, ref, provider connection, and repository identity. It refreshes only the unchanged active source. A source replaced during the remote request causes setup to fail rather than writing the platform credential onto the replacement.
- The refresh preserves source status, errors, the recorded revision, and the synchronization timestamp. An existing or concurrently created pending candidate keeps its own URL, ref, credential, generation, and status. Credential refresh does not verify the selected ref or resolve a new branch head. The earlier implementation cleared source health errors incorrectly; the final review correction below removes those writes.
- Owner repository selection now derives its pending credential from the locked current owner-provider row. A same-account token rotation during webhook registration can no longer persist the old token captured before that remote call.
- Worker regressions cover current, unavailable, stale, pending, pending-created-during-webhook, and active-replaced-during-webhook cases. They include partial application provisioning failure, a failed context synchronization using the revoked credential, and retry by an authorized administrator without workspace membership. The API regression rotates the token through the real owner-provider PUT route during the webhook callback, verifies provider generation stays unchanged, and verifies selection persists the rotated token.

Verification after these fixes:

- Focused API and worker regressions ran red, then green. Related source-replacement, credential-refresh, partial-failure, and synchronization-race tests also passed.
- `pnpm check` passed after both fixes; `git diff --check` passed.
- `pnpm test:runner-host` passed 19 tests.
- `TEST_DATABASE_URL=postgres://concord:concord@127.0.0.1:55439/concord pnpm -r --workspace-concurrency=1 test` passed all 307 enabled package tests, including 54 API and 88 worker tests. The 5 live Forgejo tests skip in this command and ran separately in acceptance.
- The fresh-volume acceptance command recorded above passed again: production builds, seven healthy services, 8 desktop/narrow browser tests without retries, 54 API tests, 88 worker tests, and 5 live Forgejo provider tests. Non-fatal build annotation and bundle-size warnings remain.

No blocker remains for these two findings. Rotation races are verified with deterministic provider callbacks and PostgreSQL tests; no claim is made of a separate live token-rotation fault-injection campaign. Existing changes remain preserved and uncommitted for parent review.

### Final review: preserve source health on credential refresh

Removed the two credential-refresh writes to source `status` and `errorCode`. Refresh now changes only the encrypted credential and update timestamp, retaining the existing source-health result, pinned revision, source timestamp, synchronization timestamp, and pending replacement. It does not claim that a ref was checked.

The branch-deletion regression processes a deletion through the exported webhook handler, then retries partially completed provisioning with a rotated token. It verifies that `stale` and `repository_branch_deleted` survive while the credential rotates and setup completes. Updated stale/unavailable rotation cases likewise require their existing errors to survive. A manual synchronization regression verifies that the refreshed token is used and source health changes only after the resolver succeeds.

README clarifies that setup ready means repositories and webhooks are provisioned, not that every selected ref is healthy. Operators can manually synchronize with the refreshed token. The contradictory claim above about restoring `current` and clearing errors has been replaced. No UI or broader behavior changed in this correction.

- Focused worker tests ran red on the stale, unavailable, and deleted-branch cases, then passed: 8 focused tests green.
- `pnpm check` passed.
- `pnpm test:runner-host` passed 19 tests.
- `TEST_DATABASE_URL=postgres://concord:concord@127.0.0.1:55439/concord pnpm -r --workspace-concurrency=1 test` passed all 308 enabled package tests, including 54 API and 89 worker tests. The 5 live Forgejo tests were skipped in this command.
- `git diff --check` passed. Fresh-Compose/browser acceptance was not rerun for this two-line backend correction, as requested; the earlier acceptance results above predate it.

No commit was created. Existing changes remain preserved for parent review.

### Completion review

The final standards and specification reviews both report zero outstanding actionable findings. All findings recorded above are resolved. Issue 09 is complete under the approved retention and two-connection policies. The latest full package suite passed 308 tests; the latest fresh-Compose acceptance passed before the final source-health preservation correction, as noted above.
