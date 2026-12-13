# 16: Milestone feed

**What to build:** Let a scoped external subscriber resume read-only updates for authorized Workbench threads and Runs.

**Blocked by:** 13: Shared tasks

**Status:** completed

- [x] Return only event ID, resource identity, state and time. Exclude prompts, answers, tool payloads and private links. Keep subscription access separate from webhook delivery.
- [x] Recheck access on connection and each delivery. Test cross-workspace denial and mid-stream revocation through the public HTTP boundary.
- [x] Exercise reconnect, cursor replay and duplicate suppression. Explain how to resynchronize after cursor expiry.

## Comments

At `1cfcab51`, 8 database-backed API and OpenAPI tests and 4 desktop and narrow browser tests passed. Local HTTP tests denied cross-workspace access. Revocation closed the stream before the next update and blocked reconnect. Run replay skipped duplicate states. An expired cursor returned HTTP 410. Reconnect without `Last-Event-ID` and replace local state with the first event. Staging recovery remains open in [Issue #23](23-event-recovery.md).
