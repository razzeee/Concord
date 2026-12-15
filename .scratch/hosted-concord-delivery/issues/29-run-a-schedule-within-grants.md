# 29: Run a Schedule within grants

**What to build:** Enforce unattended execution policy, show missed Runs and prevent duplicate or unauthorized replay after interruption.

**Blocked by:** 27: Execute approved commands remotely

**Status:** completed

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Run an authorized Schedule on an eligible Runner. Deny a Run if approval, access or capacity no longer permits it.
- [x] Show missed Runs and unavailable dependencies. On restart or reconnect, distinguish missed work from an uncertain launch and prevent automatic duplicate execution.
- [x] Pause and resume without replaying missed Runs. Verify the original bundled scheduling path still works.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Comments

On 2026-12-14 the [local Runner test](../../../apps/api/src/acp-bridge-integration.test.ts) used Linux, Node 24, disposable PostgreSQL 17, a local Git repository and a loopback model. The API initially rejected `runnerId`. With an explicit selection the CLI completed a read-only Run. Repeating the dispatch returned the same thread and left one model request. Pausing the Runner or replacing the original grant after queueing left a failed Run with a reason and no thread. Restoring capacity did not replay the failed Run.

The [worker tests](../../../apps/worker/src/schedules.test.ts) previously found no history after recurring downtime. The worker now records the first missed time and advances to the next future tick. The [Schedule API tests](../../../apps/api/src/schedules.test.ts) caught a queued Run that survived pause and resume. It now stays missed. The bundled tests also exercised signed webhook approval changes, role loss and concurrent dispatch after an API restart.

Previously a retry submitted a linked prompt again. An interrupted submission now keeps the thread and reports an unconfirmed launch. Check the original Workbench journal and Runner records before continuing. Do not dispatch a replacement. No database migration is needed. The Schedule stores the selected grant with its existing authorities. Schedules without a Runner selection keep the bundled path.

All 18 Schedule API tests, the CLI Run test and nine worker tests passed. The 12 [Schedule browser tests](../../../tests/e2e/schedules.spec.ts) passed on desktop and narrow Chromium against the built app with fixture responses.

These checks used no hosted credentials. [Issue #33](33-qualify-remote-execution.md) and [Issue #34](34-qualify-bundled-execution.md) cover live qualification before activation.

The CLI regression test delayed a duplicate dispatch until the original Run reached the model, then paused the Runner. Before the fix, the duplicate changed the linked Run to failed. After the fix, the duplicate reported the pause, the Run stayed running on the same thread and its monitor recorded completion after one model request. The CLI test and all 18 Schedule API tests passed on disposable PostgreSQL 17.
