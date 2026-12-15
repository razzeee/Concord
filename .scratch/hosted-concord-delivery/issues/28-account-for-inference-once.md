# 28: Account for inference once

**What to build:** Track provider attempts and cumulative revisions. Preserve missing usage and rebuild AgentsView from sanitized events with distinct review and Recheck histories.

**Blocked by:** 26: Synchronize history across disconnects

**Status:** completed

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Track an attempt before dispatch. Replay older and duplicate cumulative reports without inflating input, output, cache usage or cost. Keep unknown values distinct from zero.
- [x] Preserve provider, model, timing, actor, workspace and Runner attribution. Reject reports bound to another workspace.
- [x] Rebuild the optional AgentsView index with separate review and Recheck histories. Compare totals after rebuild and confirm Concord still works with indexing disabled.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Comments

On 2026-12-14, the Linux CLI, Fastify and disposable PostgreSQL 19 ran with loopback models and no hosted credentials. The first provider request previously left no record until a response arrived. Another workspace could overwrite the call, and a delayed checkpoint replaced a newer count. Runner turns contributed no usage.

With indexing disabled, both Personal and Organization runners recorded two attempts before the second reply arrived. Replaying revisions 1, 3 and 1 left 11 input tokens, including two cache reads, four output tokens and $0.25. Cache writes stayed unknown. The API rejected a foreign workspace and a newer report after grant removal. The CLI resent the same signed result after restart without repeating inference.

The Runner archive rebuilt byte for byte without the device path. Two offline AgentsView indexes each contained a separate review and Recheck. Each run had 22 uncached input tokens, two cache reads, one cache write, six output tokens and $0.25 before and after the rebuild. The local image was v0.49.1 at `sha256:43960ee6b477dcc006e60a6cc38e4342d8820926c4ab86601743abdfd6fc0113`. The Compose v0.51.0 image was unavailable locally.

Drizzle applied only `0069_inference_revisions` after `0068_gap_selection`. A fresh install and the upgraded database matched all 70 migration hashes and timestamps. The public revision kept its ID and document. The existing call retained its ID, 12 input tokens, zero output tokens and unknown cost. Its revision started at zero and both cache counts stayed unknown.

Run `pnpm db:migrate` before upgrading the API and worker. Upgrade the CLI with its contracts and preserve the device SQLite outbox. Reconnect the original device to deliver pending results. Restore PostgreSQL and the private review transcripts before rebuilding AgentsView. Do not retry inference to fill missing counts.

The 35 focused provider, archive, Runner, Workbench and worker tests passed, as did the scoped usage test and eight CLI tests. After renumbering, four authorization, usage and recovery cases passed on both fresh and upgraded databases. API, worker and web type checks, UI lint, focused lint and formatting passed. The desktop and narrow Usage tests timed out on the development server and passed against the built app.
