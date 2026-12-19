# 32: Upgrade the CLI manually

**What to build:** Validate signed releases, compatibility and pinning. Reject tampered or incompatible updates while retaining the working version.

**Blocked by:** 23: Pair and revoke a Linux CLI Runner

**Status:** completed

Runner pilot | [Local acceptance](../spec.md#testing-decisions)

- [x] Use local signing fixtures to verify a compatible release and reject an altered or incompatible artifact before replacement.
- [x] Preserve a pinned version, device identity, outstanding journals and the working executable after a failed upgrade.
- [x] Demonstrate an operator-initiated upgrade without a hosted account, background updater or re-pairing.
- [x] Verify the affected workflow on premises without hosted credentials. Record regression coverage, upgrade impact and any migration or recovery steps. Stop on lost data, changed access or feature lockout.

## Comments

On Linux with Node 24, `pnpm test:runner-host` passed all six tests. The original CLI printed pairing help for `upgrade`. The first signature check alone allowed incompatible and pinned updates. A dangling pin link also allowed replacement. The regression tests now reject those cases, changed bytes, an unknown signer, a replay and a script that fails to start.

The local fixture used disposable Ed25519 keys, a copy of the CLI and no hosted credentials. A failed upgrade left the working file intact. After rejection and after a manual upgrade from version 1 to 2, the device file and both journal fixtures matched their original bytes. A loopback server captured a reconnect signed by the original device and returned 403 to end the test. The tests used journal markers, not live workloads or production releases.

No migration or access change is required. [Upgrade and recovery](../../../docs/runner-devices.md#upgrade-the-linux-cli) cover the independent public key, version pin and rollback. Reconnect with the existing device ID.
