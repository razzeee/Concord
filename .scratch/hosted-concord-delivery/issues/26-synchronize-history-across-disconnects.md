# 26: Synchronize history across disconnects

**What to build:** Deliver sanitized events with durable acknowledgements. Recover pending questions from journals, keep history readable and reject duplicate or stale delivery.

**Blocked by:** 25: Run a Workbench turn on the Runner

**Status:** ready-for-agent

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Disconnect before acknowledgement and deliver reordered or repeated events. Preserve one sanitized copy per event and keep acknowledged history readable.
- [ ] Resume a Structured question once from its matching journal. If the journal is missing, show history and explain why the thread cannot resume.
- [x] Revoke access while disconnected. Refuse stale results after reconnect and identify unsynchronized work without exposing local paths or secrets.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Comments

Local checks on 2026-12-14 used Linux, Node 24, disposable PostgreSQL 19 and loopback model fixtures. Before the fix, restarting the CLI lost the reply. The API dropped a result after reconnect and returned 409 instead of history for a missing journal. Restoring a journal from before an answer allowed a second response.

The CLI now records the operation before inference. It resends the sanitized reply after restart and clears the text only after Concord acknowledges the same ID. Both model fixtures received one request each. The scoped Workbench checks covered an expired lease, duplicate and reordered results, a conflicting reply and removal of the grant before delivery. The retained history showed each accepted reply once and flagged the outstanding turn.

The configured executor resumed a Structured question once. A missing journal or another thread's journal left the synchronized history readable and blocked the answer. Restoring an older copy after the answer also blocked replay. The API saves the visible history when it serves a parked question through the thread detail or live stream. The Personal runner still accepts text only. Its SQLite journal covers inference, while the API owns Pi Durable. A Structured question on a device-owned Pi Durable journal remains unverified.

Migration `0059_runner_events` adds two tables without changing existing thread assignments. A fresh PostgreSQL 19 database and an upgrade from `0058_github_sign_in` both recorded 60 migrations through timestamp `1797047175451`. Both contained `runner_events` and `workbench_question_history`.

Upgrade the API, contracts and CLI together. Preserve the device state directory and restore the original Workbench journal with PostgreSQL. Reconnect the original device with the matching model. If the outcome is uncertain, check the device before starting a new thread. The transcript cannot resume execution.

All 7 CLI tests, 21 API tests, 59 interactive agent tests and 7 architecture tests passed. API and web type checks, UI lint and focused lint passed. Both Workbench paging browser tests passed. Desktop and narrow browser fixtures showed the read-only transcript and recovery instructions without a composer.
