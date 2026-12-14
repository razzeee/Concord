# 23: Pair and revoke a Linux CLI Runner

**What to build:** Use short-lived browser confirmation and device credentials. Show connection state, reconnect outbound and stop new dispatch immediately on revocation.

**Blocked by:** 22: Recognize configured Instance runners

**Status:** completed

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Pair a new Linux CLI device through short-lived browser confirmation. Reject expired, replayed and mismatched confirmations. Keep credentials device-bound.
- [x] Simulate authenticated outbound WebSocket and HTTPS fallback, replacing stale connections on reconnect. Show current device and reachability.
- [x] Revoke while connected and deny dispatch and future reconnects. Existing configured instances must not enter the pairing flow.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Comments

Local checks on 2026-12-14 used Linux, Node 24 and disposable PostgreSQL 19 without hosted credentials. Migration `0052_personal_runners` adds device records. It ran on a fresh database and one already at `0051`. Configured Instance runners keep their endpoint, credentials and journals. Five selected command tests covered existing journal and receipt behavior.

`personal-runners.test.ts` exercises Fastify, PostgreSQL and loopback WebSockets. The initial pairing request returned 404. A signed message from a pending device could later open a connection, and a stopped API left its socket listed as connected. The regression tests now reject replay, expire idle connections and show the device offline after shutdown. They also cover concurrent confirmation, mismatched and expired codes, wrong keys, another account, reconnect, dispatch eligibility and revocation across restart. OpenAPI validation and the Runner app tests passed.

`pnpm test:e2e personal-runner` initially found no Personal runners section. Desktop and narrow Chromium now pair the Linux CLI, show the connected device, cancel revocation and then revoke it. A local proxy refused WebSocket upgrades. The CLI used the HTTPS fallback protocol over loopback HTTP, reconnected from a mode `0600` file and stopped after revocation. These checks did not exercise a live TLS deployment or a desktop keyring.

For recovery, [reconnect with the original device ID](../../../docs/runner-host.md#pair-a-personal-runner-on-linux). Revoke a lost device before pairing a replacement. Pairing grants no workspace or command access.
