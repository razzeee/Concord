# 26: Synchronize history across disconnects

**What to build:** Deliver sanitized events with durable acknowledgements. Recover pending questions from journals, keep history readable and reject duplicate or stale delivery.

**Blocked by:** 25: Run a Workbench turn on the Runner

**Status:** completed

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Disconnect before acknowledgement and deliver reordered or repeated events. Preserve one sanitized copy per event and keep acknowledged history readable.
- [x] Resume a Structured question once from its matching journal. If the journal is missing, show history and explain why the thread cannot resume.
- [x] Revoke access while disconnected. Refuse stale results after reconnect and identify unsynchronized work without exposing local paths or secrets.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Comments

Local checks on 2026-12-14 used Linux, Node 24, disposable PostgreSQL 19 and loopback model fixtures. Before the fix, restarting the CLI lost the reply. The API dropped a result after reconnect and returned 409 instead of history for a missing journal. Restoring a journal from before an answer allowed a second response.

The CLI now records the operation before inference. It resends the sanitized reply after restart and clears the text only after Concord acknowledges the same ID. Both model fixtures received one request each. The scoped Workbench checks covered an expired lease, duplicate and reordered results, a conflicting reply and removal of the grant before delivery. The retained history showed each accepted reply once and flagged the outstanding turn.

The configured executor resumed a Structured question once. A missing journal or another thread's journal left the synchronized history readable and blocked the answer. Restoring an older copy after the answer also blocked replay. The API saves the visible history when it serves a parked question through the thread detail or live stream.

Migration `0059_runner_events` adds two tables without changing existing thread assignments. A fresh PostgreSQL 19 database and an upgrade from `0058_github_sign_in` both recorded 60 migrations through timestamp `1797047175451`. Both contained `runner_events` and `workbench_question_history`.

Upgrade the API, contracts and CLI together. Preserve the device state directory and restore the original Workbench journal with PostgreSQL. Reconnect the original device with the matching model. If the outcome is uncertain, check the device before starting a new thread. The transcript cannot resume execution.

All 7 CLI tests, 21 API tests, 59 interactive agent tests and 7 architecture tests passed. API and web type checks, UI lint and focused lint passed. Both Workbench paging browser tests passed. Desktop and narrow browser fixtures showed the read-only transcript and recovery instructions without a composer.

### Personal runner recovery

The CLI used to discard the model's question. A second regression exposed a race. Swapping the journal after a heartbeat let the API accept an answer. The API now waits for a new signed heartbeat and checks the original grant before accepting the answer. The CLI verifies the journal again before it signals the parked task. A resume request carries the answer and journal digest with an empty message list.

The local Fastify test stopped the CLI, read the pending question from the device's Pi Durable journal and closed the API session. After restart, a missing journal and a copy of the API journal both left sanitized history readable and blocked the answer. A replacement grant failed. With the original grant and journal, the model received one initial request and one continuation. The device had no pending question afterward. Restoring the earlier journal did not permit a second answer.

Migration `0061_runner_questions` adds nullable fields for the parked question and the device's journal digests. Existing executor assignments need no changes. Deploy the agent package with the CLI. Keep the device's SQLite outbox and Pi Durable journals together. Restore them at the same recovery point as PostgreSQL and the API's Workbench journals.

On disposable PostgreSQL 19 at `d55fe327`, Drizzle skipped the earlier question migration because it had already recorded `0062_organization_runners` at `1797047175453`. The renamed `0060_organization_runners` keeps the same SQL and timestamp. With the question migration at `1797047175454`, `pnpm db:migrate` upgraded that database in place and preserved the Organization runner's ID and owner. Both the upgrade and a fresh install recorded 62 migrations with matching hashes for the last two. Both contained nullable JSONB columns `runner_events.parked` and `personal_runners.journals`.

All 17 ACP and Workbench tests passed. The six Runner tests passed separately after both suites tried to create the same schema on the fresh database. The seven CLI tests, 39 interactive environment tests, seven architecture tests, API and web type checks, focused lint and formatting passed.
