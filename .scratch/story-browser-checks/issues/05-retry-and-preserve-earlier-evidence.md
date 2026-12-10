# 05: Retry without losing earlier evidence

**What to build:** A contributor can retry a browser check while a reviewer can still inspect the original attempt, including after the criterion changes or the story is archived.

**Blocked by:** 02: Confirm a criterion and record a blocked attempt.

**Status:** completed

- [x] Require execution permission and confirmation for a retry. Create a distinct attempt; preserve the prior actor, expectation, revisions, observation, outcome, and any screenshot with its original attempt.
- [x] Show each attempt with its original criterion wording. Label an older Passed or Failed result **Tested an earlier story revision**. For Pending or Blocked attempts, use **Confirmed against an earlier story revision**. Editing, reordering, or removing criteria must not move an earlier result to another criterion.
- [x] Keep attempt history and its evidence accessible to authorized reviewers after archival. Shared links continue to check current access; history does not require joining the originating Workbench thread.
- [x] Demonstrate the retry, revision change, and archival journey with two blocked attempts, without waiting for a qualified preview. Verify through the HTTP API that a reviewer can inspect permitted history but cannot retry without execution permission.

## Recorded evidence

[PR #117](https://github.com/razzeee/Concord/pull/117) records the desktop and narrow browser journey and the database-backed permission checks. The [story test](../../../tests/e2e/story-browser-checks.spec.ts#L316) exercises retry after reordering and [checks the original wording, revision labels and screenshot after archival](../../../tests/e2e/story-browser-checks.spec.ts#L441). The HTTP test [rejects confirmation by the read-only reviewer](../../../apps/api/src/story-browser-checks.test.ts#L215), then [replaces the criterion, archives the story, verifies the original pins and confirms that revoking access invalidates copied links](../../../apps/api/src/story-browser-checks.test.ts#L607).

[PR #135](https://github.com/razzeee/Concord/pull/135) distinguishes a deliberate new attempt from a replay of an existing confirmation. [PR #144](https://github.com/razzeee/Concord/pull/144) covers history when the application repository connection is replaced.
