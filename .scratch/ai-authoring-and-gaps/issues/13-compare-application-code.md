# 13: Compare application code

**What to build:** Select repositories, cite pinned code and show both sides of conflicting behavior.

**Blocked by:** 09: Scope a scan; 10: Follow a background scan; 12: Identify other discrepancies

**Qualification blocked by:** 25: Check scans and recovery

**Classification:** local-acceptance

**Status:** ready-for-agent

- [ ] Default to all accessible repositories and respect a narrower selection. Cite the revision and location for undocumented user-facing behavior.
- [ ] Compare conflicting code and requirements without declaring code authoritative. Test inaccessible and unavailable repositories and ensure analysis runs no application commands.
- [ ] Cover these outcomes with local automated checks through the existing browser or public API and worker flows. Use deterministic fixtures for external services.
