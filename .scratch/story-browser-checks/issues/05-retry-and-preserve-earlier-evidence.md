# 05: Retry without losing earlier evidence

**What to build:** A contributor can retry a browser check while a reviewer can still inspect the original attempt, including after the criterion changes or the story is archived.

**Blocked by:** 02: Confirm a criterion and record a blocked attempt.

**Status:** ready-for-agent

- [ ] Require execution permission and confirmation for a retry. Create a distinct attempt; preserve the prior actor, expectation, revisions, observation, outcome, and any screenshot with its original attempt.
- [ ] Show each attempt with its original criterion wording. Label an older Passed or Failed result **Tested an earlier story revision**. For Pending or Blocked attempts, use **Confirmed against an earlier story revision**. Editing, reordering, or removing criteria must not move an earlier result to another criterion.
- [ ] Keep attempt history and its evidence accessible to authorized reviewers after archival. Shared links continue to check current access; history does not require joining the originating Workbench thread.
- [ ] Demonstrate the retry, revision change, and archival journey with two blocked attempts, without waiting for a qualified preview. Verify through the HTTP API that a reviewer can inspect permitted history but cannot retry without execution permission.
