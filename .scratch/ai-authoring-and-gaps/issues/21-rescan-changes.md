# 21: Rescan changes

**What to build:** Compare compatible baselines, preserve dismissals, reconsider material changes and offer full rescans.

**Blocked by:** 10: Follow a background scan; 18: Triage gaps together

**Qualification blocked by:** 25: Check scans and recovery

**Classification:** local-acceptance

**Status:** ready-for-agent

- [ ] Default to changes since a compatible completed baseline. Offer a full scan and fall back when scope, access or coverage no longer matches.
- [ ] Compare incremental results with a full scan of the same fixtures. Recheck affected relationships and explain material evidence changes. Preserve dismissals across line shifts.
- [ ] Partial, cancelled and failed scans never erase coverage or silently resolve a gap.
- [ ] Cover these outcomes with local automated checks through the existing browser or public API and worker flows. Use deterministic fixtures for external services.
