# 16: Run Pi Durable against pinned repositories

**What to build:** Let a user run real Pi Durable against isolated context and application worktrees, review its conversation and changes, and open a human-reviewed Forgejo pull request with reproducible evidence.

**Blocked by:** 08: Publish context changes for Forgejo review; 15: Control session network and secret access.

**Status:** ready-for-agent

**Remaining work:** Verify one real-provider session from pinned inputs through an isolated edit, a frozen command request, reviewer approval, execution receipt and human-reviewed Forgejo PR. The missing command tool described under Verification was specific to that run: [Workbench session setup](../../../apps/api/src/platform-extensions.ts) now supplies it when command artifact storage and a base revision are available. [Workbench](../../../apps/web/src/interactive-workbench-view.tsx) also has push, review and merge controls. Neither establishes that the complete flow works in the remote sandbox.

- [x] The Pi Durable adapter receives an explicit snapshot of pinned context, code, connector evidence, capabilities, policy, and the originating task.
- [ ] The UI streams conversation, commands, approvals, changed files, diffs, tests, findings, evidence, and uncertainty from durable events.
- [ ] Pi Durable edits only its isolated branch and worktree and cannot merge or deploy changes.
- [ ] A completed session records model and provider, input revisions, timestamps, outputs, tests, commits, and audit events.
- [ ] A user can open one Forgejo pull request from the session, and a human must approve it before merge.
- [ ] Tests run the deterministic adapter first, then the installed executable, including stale inputs, interruption, restart, retry, and failed tests.

## Verification

Real-provider continuation: session `ef2d1ac5-1c08-4ce1-bb0b-77d759ad5314`
completed with `local/gemma-4-e4b-it`. From the session page, **Continue in
worktree** returned 201. Thread `71db8d84-486e-438e-9685-2095efec3414`
added `review-note.txt` with the requested unique marker on its own Git
branch. Forgejo still advertised only `main`, at the original application
pin `f75ad31f1165b6c1c9b276528eca155aa1342a07`. The repository owner
attempted a direct push of the edit from a separate clone. Forgejo's
pre-receive hook refused it; `main` required one approval and did not move.

The model stopped after the edit: the Workbench session did not offer
`request_command`. The database contained zero command requests in the
workspace. The current continuation opens a `NodeExecutionEnv` in a Git
worktree, not the reference guest. There is no frozen-command receipt,
approved run, pull request or merge from this case.

Desktop Playwright started task analysis from Analysis sessions with the
configured `local/gemma-4-e4b-it` profile. The completed Pi Durable
checkpoint bound the original instruction, Core/Product/Design scope,
deny-all tool policy, refund requirement, implementation symbol and
Penpot file/snapshot/revision/board evidence. Delivery artifacts and their
resolved relationship targets were excluded. The test recomputed the
input hash and reloaded the completed session. Session
`9822e021-3f27-4109-8820-64f99c11e26a` retained one finding, context
`33db9d0c61e88b535f9733d50dd490de2f24f41e` and application
`2f0e9e92e67fa11a508b20601bf0f13ea4de4a5c`. The browser case passed in
38.4 seconds. This read-only run used indexed evidence and a real model;
it did not execute a command, edit a worktree or publish a pull request.
