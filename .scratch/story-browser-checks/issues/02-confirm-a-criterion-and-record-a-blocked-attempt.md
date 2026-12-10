# 02: Confirm a criterion and record a blocked attempt

**What to build:** A person selects one story acceptance criterion and confirms an editable browser check. If the application has no configured preview, a reviewer can see why the attempt was blocked directly from the story.

**Blocked by:** None (can start immediately).

**Status:** completed

- [x] Let the person edit the proposed action, viewport, and expected outcome before confirming. Dismissing an unconfirmed proposal starts no browser action.
- [x] Enforce workspace permission for sandboxed execution on the server before starting an attempt. Capture the confirming actor, confirmed proposal, tested application revision, story identity and context revision, and exact selected passage.
- [x] With no configured preview, record **Blocked: no preview configured** and display the result on the story. Do not execute against any substitute target.
- [x] An authorized reviewer without execution permission can read the attempt without joining its originating Workbench thread. Deny unauthorized and cross-workspace reads.
- [x] Exercise the story flow in the browser and the permission boundaries through the HTTP API. Verify that recording the attempt neither edits the criterion nor publishes evidence or changes story status.

## Recorded evidence

[PR #117](https://github.com/razzeee/Concord/pull/117) records desktop and narrow browser tests and database-backed HTTP coverage. The [story test](../../../tests/e2e/story-browser-checks.spec.ts#L248) edits or cancels the proposal and displays the blocked result. The [HTTP test](../../../apps/api/src/story-browser-checks.test.ts#L215) checks both pins, the selected passage, the actor, reviewer access, and zero commands without a preview. It also checks [workspace isolation and the unchanged indexed story](../../../apps/api/src/story-browser-checks.test.ts#L575).

[PR #135](https://github.com/razzeee/Concord/pull/135) covers confirmation replay after a lost response. [PR #140](https://github.com/razzeee/Concord/pull/140) verifies that choosing an unsupported criterion does not prefill a runnable action.
