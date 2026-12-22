# 04: Verify identity interoperability

**What to build:** Verify that upgraded identities still work across installations and that local Handles do not enable federation. Follow the [universal handles spec](../../universal-handles/spec.md).

**Blocked by:** 02: Upgrade existing accounts

**Classification:** live-qualification

**Status:** ready-for-agent

**External prerequisites:** The operator verifies a disposable HTTPS installation, its configured origin and trusted proxy, an existing actor lookup, connectivity to a controlled peer and permission to enable federation for test accounts.

- [ ] Record the candidate revision and compare redacted actor lookups before and after the upgrade. Existing actor addresses remain stable.
- [ ] Check peer observations and outbound activity for a migrated account with federation disabled. No unsolicited publication occurs.
- [ ] Exercise an explicitly approved reply and withdrawal. Record what the peer receives and what the local installation displays.
- [ ] Record missing access or failed observations as blockers. Keep qualification open until the live evidence is available.
