# 31: Limit Runner capacity

**What to build:** Apply CPU, memory, disk, concurrency and availability limits. Pause new work, show active work and recent failures, then resume.

**Blocked by:** 23: Pair and revoke a Linux CLI Runner

**Status:** completed

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Set CPU, memory, disk, concurrency and availability limits. Reject invalid settings and explain why an otherwise eligible job must wait.
- [x] Pause while a job runs. Let that job finish, deny new work and verify the next eligible job can start after resumption.
- [x] Show limits and recent failures to authorized users without host diagnostics. Preserve existing settings across reconnects.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Comments

On 2026-12-14, the Linux CLI, Fastify and disposable PostgreSQL 19 ran locally without hosted credentials. The unpublished capacity migration ran on a fresh database and on a `0061` database before its renumbering. Both existing runner rows retained all previous values. The new columns start with default limits and no active jobs or failures.

On 2026-12-15, `0063_runner_capacity` followed `0062_story_dates`. Fresh installs and repeated upgrades matched all 64 migration hashes and timestamps. An upgrade from a populated `0062_story_dates` database preserved both Story dates, the Personal and Organization runner records and both grants.

The limits endpoint initially returned 404. Pausing did not block a checkout and active model turns were missing. Nine focused API tests now cover invalid and stale settings, competing claims, parallel work, UTC hours, each resource budget and access after an organization role change. Personal and Organization runners both finished an active turn after pausing and reconnecting, refused a new message until resumption and then accepted the next turn. Failure summaries contained only the operation and time. The parked Personal runner question resumed once.

The CLI initially sent no checkout result. Eight CLI tests passed, including a failed checkout whose first report could not reach Concord. Reconnecting sent the signed outcome again without repeating the checkout. Four desktop and narrow Chromium cases passed after adding the missing pause control. They exercised editing, a memory limit, pause and resume, a failed checkout, successful copies and revocation.

[Upgrade the CLI before setting limits](../../../docs/runner-devices.md#limit-new-work). Reconnect the original device to send saved outcomes. Never infer completion from a timeout. The resource limits govern admission and the CLI checks local headroom. These checks did not measure physical resource exhaustion or enforce operating system quotas.
