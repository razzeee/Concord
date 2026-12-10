# 03: Run a confirmed check and show what happened

**What shipped:** Run a confirmed browser check against the pinned disposable preview. A reviewer can open the result on the story and compare the actual observation with the expectation the contributor confirmed.

**Status:** completed

- [x] Execute the confirmed action at the chosen viewport on the pinned application revision using disposable fixtures. Show the observation, confirmed expectation, viewport, and both revisions on the correct attempt.
- [x] Report **Passed** for an observed expected outcome, **Failed** for an observed contradiction, and **Blocked** when a required observation cannot be made. Give a concrete reason for a missing contributor fixture, unavailable runner, or unavailable preview.
- [x] Cover selection, confirmation and result review in the story UI. Exercise persistence, disappearance, and the missing contributor fixture with pinned Chromium in a disposable preview.
- [x] A result can be read under story and evidence permissions regardless of thread membership. Even a pass leaves acceptance, story status, and publication unchanged.

## Recorded evidence

[PR #117](https://github.com/razzeee/Concord/pull/117) records all three Chromium outcomes at 390 × 844 in local Bubblewrap. The [story test](../../../tests/e2e/story-browser-checks.spec.ts#L349) renders the outcomes using fixture responses. The [database-backed HTTP test](../../../apps/api/src/story-browser-checks.test.ts#L343) covers the unavailable runner and ingests a fixture receipt for the pinned command. [PR #144](https://github.com/razzeee/Concord/pull/144) verifies that the application repository and connection generation remain attached to each attempt.

Execution on the designated runner still needs the successful run tracked in [Issue #01](01-qualify-a-disposable-preview.md).
