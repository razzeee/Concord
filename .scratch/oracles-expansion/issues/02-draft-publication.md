# 02: Queue only the Context draft an editor previewed

**What to build:** Extend coverage of shared draft edits through direct publication queueing. Editors must be able to recover from a stale preview or a lost response without submitting unreviewed content or creating a duplicate publication operation.

**Blocked by:** None

**Classification:** local-acceptance

**Status:** ready-for-agent

**External prerequisites:** The implementer verifies that TEST_DATABASE_URL points to a disposable PostgreSQL database, confirms connectivity and applies the project migrations before running the API tests.

- [ ] Reuse the two-editor API fixture with one valid draft in direct publication mode. Track each editor's preview independently from the latest saved version. Compare API responses and persisted publication operations with those expectations.
- [ ] Keep a fixed history where Alice previews, Bob saves a change and Alice submits her stale preview. Verify a conflict and no queued publication. Alice reloads, previews again and submits successfully.
- [ ] Withhold the successful response from Alice after the request finishes. Retry the submission and verify that both attempts identify the same operation and only one publication is queued.
- [ ] Generate sequential histories of previews, edits, reloads, submissions, lost responses and retries. Verify that queueing alone leaves the authoritative revision unchanged. Stop before worker execution or Git writes.
- [ ] Check existing race coverage. For any uncovered race, pause one request at the relevant boundary, let the other reach the competing step and release the pause. Verify that stale content cannot enter the queue.
- [ ] Follow the spec's evidence requirements. Temporarily weaken a relevant guard, replay the shortest failure, restore the guard and report the seed, transitions and before-and-after suite timings. Verify the database integration job runs the oracle. Report real bugs separately.
