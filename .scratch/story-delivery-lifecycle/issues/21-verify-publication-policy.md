# 21: Verify publication policy

**What to build:** Demonstrate that real context publication respects workspace policy and branch protection on each supported forge. Follow the [Story delivery spec](../spec.md).

**Blocked by:** 07: Respect protected branches

**Classification:** live-qualification

**Status:** ready-for-agent

**External prerequisites:** The operator verifies disposable context repositories on each supported forge, repository identity, credential scopes, separate editor and reviewer access, a writable branch and an enforced protected branch. The reviewer must be able to accept a test change.

- [ ] Record the candidate revision, forge versions and starting Git revisions. Verify that an allowed direct delivery edit reaches Git with attribution.
- [ ] Verify refusal of a direct write on the protected branch. Submit through review and check that clients distinguish the pending request from authoritative values.
- [ ] Have the reviewer accept the proposal. Compare the resulting Git revision, actor, history and both clients. Verify rejection leaves the prior state intact.
- [ ] Collect redacted evidence per provider. Keep missing access, protection or reviewer coverage open as blockers. Never relax production protection for this check.
