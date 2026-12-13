# 23: Pair and revoke a Linux CLI Runner

**What to build:** Use short-lived browser confirmation and device credentials. Show connection state, reconnect outbound and stop new dispatch immediately on revocation.

**Blocked by:** 22: Recognize configured Instance runners

**Status:** ready-for-agent

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [ ] Pair a new Linux CLI device through short-lived browser confirmation. Reject expired, replayed and mismatched confirmations. Keep credentials device-bound.
- [ ] Simulate authenticated outbound WebSocket and HTTPS fallback, replacing stale connections on reconnect. Show current device and reachability.
- [ ] Revoke while connected and deny dispatch and future reconnects. Existing configured instances must not enter the pairing flow.
- [ ] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.
