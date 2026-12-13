# 28: Account for inference once

**What to build:** Track provider attempts and cumulative revisions. Preserve missing usage and rebuild AgentsView from sanitized events with distinct review and Recheck histories.

**Blocked by:** 26: Synchronize history across disconnects

**Status:** ready-for-agent

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Track an attempt before dispatch. Replay older and duplicate cumulative reports without inflating input, output, cache usage or cost. Keep unknown values distinct from zero.
- [ ] Preserve provider, model, timing, actor, workspace and Runner attribution. Reject reports bound to another workspace.
- [ ] Rebuild the optional AgentsView index with separate review and Recheck histories. Compare totals after rebuild and confirm Concord still works with indexing disabled.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
