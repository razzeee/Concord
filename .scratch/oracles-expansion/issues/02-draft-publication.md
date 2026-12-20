# 02: Queue only the Context draft an editor previewed

**What to build:** Extend coverage of shared draft edits through direct publication queueing. Editors must be able to recover from a stale preview or a lost response without submitting unreviewed content or creating a duplicate publication operation.

**Blocked by:** None

**Classification:** local-acceptance

**Status:** completed

**External prerequisites:** The implementer verifies that TEST_DATABASE_URL points to a disposable PostgreSQL database, confirms connectivity and applies the project migrations before running the API tests.

- [x] Reuse the two-editor API fixture with one valid draft in direct publication mode. Track each editor's preview independently from the latest saved version. Compare API responses and persisted publication operations with those expectations.
- [x] Keep a fixed history where Alice previews, Bob saves a change and Alice submits her stale preview. Verify a conflict and no queued publication. Alice reloads, previews again and submits successfully.
- [x] Withhold the successful response from Alice after the request finishes. Retry the submission and verify that both attempts identify the same operation and only one publication is queued.
- [x] Generate sequential histories of previews, edits, reloads, submissions, lost responses and retries. Verify that queueing alone leaves the authoritative revision unchanged. Stop before worker execution or Git writes.
- [x] Check existing race coverage. For any uncovered race, pause one request at the relevant boundary, let the other reach the competing step and release the pause. Verify that stale content cannot enter the queue.
- [x] Follow the spec's evidence requirements. Temporarily weaken a relevant guard, replay the shortest failure, restore the guard and report the seed, transitions and before-and-after suite timings. Verify the database integration job runs the oracle. Report real bugs separately.

## Comments

On disposable PostgreSQL, `pnpm test:workspace --project @concord/api apps/api/src/app.test.ts -t 'shared story drafts' --reporter=verbose --hideSkippedTests` took 19.38 s before the change, 11.78 s with the overlap test alone and 23.79 s with both tests. The filter excluded 159 unrelated cases each time. All 15 selected cases passed. Five histories each for seeds `42` and `1158738343` covered previews, successful and conflicting edits, reloads, stale and accepted submissions, lost responses and retries. Alice's retry recovered the original operation. One outbox row matched it and the authoritative revision stayed pinned.

Binding the preview to the draft ID alone let an edit invalidate the reviewed content without invalidating the preview. Seed `42`, path `0:1:0:1:1:1`, shrank to Alice previewing, editing and submitting. Replay queued one job instead of returning `draft_changed`. Restoring the hash made the same replay pass. Existing stale-preview tests ran sequentially. Removing the freshness check inside the transaction made the new overlapping save and publication return 202 instead of 409. Restoring it left the queue empty.

The same focused command passed 16 tests in 14.92 s after adding the duplicate submission race. It excluded 159 unrelated cases. Publication ran five histories each for seeds `42` and `853229979`. Both requests reached the draft lock before either could queue work. Removing the transaction's duplicate return made the second request return 409. After restoration, both returned 202 with the same operation ID. One outbox row matched it and the authoritative revision stayed unchanged.

Before the duplicate submission test, the local "Drafts and account settings" integration shard `6/14` ran both generated campaigns. It passed 87 cases and excluded 95.

On 2026-12-20, the [Drafts and account settings job](https://github.com/razzeee/Concord/actions/runs/50571960339/job/156045741833) ran `shared-draft-publication` at `8203b634` with seeds `42` and `706926359`. All 7 publication tests passed. Across the job, 88 tests passed and 95 skipped.
