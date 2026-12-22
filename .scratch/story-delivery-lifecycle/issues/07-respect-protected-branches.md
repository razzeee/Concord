# 07: Respect protected branches

**What to build:** Route delivery changes through the existing context review process whenever policy or the forge requires review. Follow the [Story delivery spec](../spec.md).

**Blocked by:** 06: Track work outside Workbench

**Qualification blocked by:** 21: Verify publication policy

**Classification:** local-acceptance

**Status:** ready-for-agent

- [ ] Permit direct delivery-only writes only with explicit workspace permission and a writable branch. Use ordinary specification review for mixed changes. Apply the same checks to automated updates.
- [ ] Show the pending proposal and authoritative values separately. Keep the published status and Assignees until acceptance. Surface rejection, closure and conflicts with a recovery path.
- [ ] Reconcile acceptance exactly once. Preserve independent edits and avoid duplicate requests after a timeout.
- [ ] Simulate protected and writable branches, unavailable credentials and competing edits. Verify policy enforcement through the API and visible pending, rejected and accepted states in two sessions.
