# 03: Harden session resilience, model-aware compaction, and prompt-cache hygiene

**What to build:** Make interactive Workbench thread sessions self-healing on storage failure, observable when extensions or storage report faults, appropriately compacted across both small and large model context windows, and cache-friendly by keeping workspace system context deterministic across turns.

**Blocked by:** 01: Upgrade `@earendil-works/pi-durable` to 1.8.0 and switch to `createNodePiImages`

**Status:** completed

- [x] Interactive session handles listen to `harness.closed`; when a `Harness` closes with `kind: "failed"`, its entry is immediately evicted from `activeHandles` even if zero SSE subscribers are attached, so the next user action reopens cleanly.
- [x] `Harness.open` wires `onReport` to Concord's structured logger so extension errors, storage failures, and task faults are logged with thread context rather than dropped silently.
- [x] Automatic compaction thresholds (`reserveTokens`, `keepRecentTokens`, `backgroundTokens`) scale safely to the active model's resolved `contextWindow` on both session open and model switch (rather than fixed `16k / 20k / 32k` constants that break smaller models).
- [x] `loadSystemContext` and the `concord-workspace-context` section are audited and verified to produce deterministic output across turns when canonical context has not changed, preventing avoidable prompt-cache invalidation.
- [x] Tests cover failed-harness eviction with zero subscribers, `onReport` forwarding, small- vs. large-context compaction settings, and deterministic system-context rendering across turns.
