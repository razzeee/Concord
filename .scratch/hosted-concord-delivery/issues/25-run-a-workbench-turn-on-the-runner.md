# 25: Run a Workbench turn on the Runner

**What to build:** Use local credentials for direct model calls. Support a local model and read-only work. Keep ACP scoped through the API and retain existing threads on their original executor.

**Blocked by:** 24: Choose an authorized Personal runner

**Status:** completed

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Complete a read-only turn using a local model fixture and a provider fixture directly from the selected Runner. Never send local credentials to Concord.
- [x] Verify scoped ACP access follows the same thread rules and cannot read journals, write files or launch commands in read-only mode.
- [x] Keep existing threads assigned to their original executor during upgrade. Local inference needs no Concord-operated service.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Comments

Local checks on 2026-12-14 used Linux, Node 24, disposable PostgreSQL 19 and loopback endpoints without hosted credentials. Migration `0057_runner_turns` ran on a fresh database and one at `0056`. The existing thread kept its ID, journal and worktree paths. Its Personal runner ID stayed null.

The CLI initially made no model requests. Both inference tests now pass. The local fixture received no authorization header. The provider fixture received its key directly from the CLI. Even when the fixture echoed the key, the device response to Concord excluded it. Neither fixture received tools.

The scoped ACP prompt initially bypassed the preferred device. It now reads a repository file by mention after the thread reopens with the preference cleared. A follow-up with the same model retains the answer. The original thread still uses its configured executor. The tests cover missing write scope, grant removal, journal access, uploads, previews, pull request pushes and permission escalation. The preview request reached the launcher before the fix. The API now rejects it first.

All 21 ACP, Personal runner and OpenAPI tests and 49 selected interactive agent tests passed. API type checking, UI lint and focused formatting and lint checks passed.

For recovery, [reconnect the original device with the matching model](../../../docs/runner-devices.md#run-a-read-only-workbench-turn). The API keeps the Pi Durable journal and resolves file mentions. The device runs text inference. This check did not cover disconnected delivery, live providers or command execution.
