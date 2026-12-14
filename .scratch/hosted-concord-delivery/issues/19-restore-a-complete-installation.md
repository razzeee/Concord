# 19: Restore a complete installation

**What to build:** Restore independently with writers stopped. Compare identities, drafts, attachments, pending work, deletion records and receipts. Check recovery time and data loss.

**Blocked by:** 17: Qualify the private candidate

**Classification:** live-qualification

**Status:** ready-for-agent

**External prerequisites:** Backup operator: verify independent host, matching images, keys and bundle checksums. Use existing recovery tools.

Private pilot | [Live qualification](../spec.md#live-checks)

- [ ] Use independent infrastructure and the existing coordinated recovery procedure. Match image and database versions and verify checksums before restoring.
- [ ] Compare retained artifacts, deleted workspaces, credentials, drafts, one pending question and both command journals before enabling writers. Reconcile uncertain work without relaunching.
- [ ] Record recovery point and elapsed time against the 24-hour targets. Identify separately backed-up services and block admission on incomplete recovery.
- [ ] Record candidate revision, image digests, environment and redacted results. Leave missing prerequisites or unverified behavior open. Simulations do not count as live evidence.
