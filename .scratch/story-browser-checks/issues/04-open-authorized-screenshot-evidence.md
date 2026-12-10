# 04: Open screenshot evidence with current access

**What to build:** A reviewer opens the screenshot belonging to a particular browser check from the story. If capture is unavailable, the result tells the reviewer whether the check still reached a conclusion.

**Status:** completed

- [x] Store the captured screenshot as private evidence owned by the attempt. Show it alongside that attempt's observation and viewport without requiring Workbench thread membership.
- [x] Recheck story and evidence permissions when serving both the result and the image bytes. Test a copied screenshot link as an authorized reviewer, a reader from another workspace, and a reader whose access was revoked.
- [x] If capture fails after a conclusive nonvisual observation, retain the result with **Screenshot unavailable**. If the required visual evidence could not be captured, report **Blocked** and explain why.
- [x] Verify PNG capture on the disposable preview, authorized viewing from the story, and both missing-image outcomes at the result ingestion boundary. Capturing a screenshot does not publish an artifact.

## Recorded evidence

[PR #117](https://github.com/razzeee/Concord/pull/117) records PNG capture in local Bubblewrap and ingestion of a fixture PNG through the API. The [HTTP test](../../../apps/api/src/story-browser-checks.test.ts#L575) covers cross-workspace denial, an authorized read after archival, and denial after access is revoked. The [story test](../../../tests/e2e/story-browser-checks.spec.ts#L434) opens the attempt's screenshot as a read-only reviewer. The [receipt tests](../../../packages/commands/src/browser-check.test.ts#L35) distinguish an optional missing screenshot from a required one.

Capture and viewing on the designated runner, including both capture failure cases, still need the successful run tracked in [Issue #01](01-qualify-a-disposable-preview.md).
