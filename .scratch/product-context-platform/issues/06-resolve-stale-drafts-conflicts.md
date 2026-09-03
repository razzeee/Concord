# 06: Resolve stale drafts and conflicts

**What to build:** Prevent a draft from silently overwriting newer context. When its base revision becomes stale, let the contributor rebase, resolve conflicts explicitly, or abandon the draft.

**Blocked by:** 05: Create and publish context drafts.

**Status:** ready-for-agent

- [x] Publication compares the draft's base revision with the current permitted target revision and blocks mismatches.
- [x] The UI explains which source changed and preserves the contributor's draft content.
- [x] A conflict-free rebase updates the base revision and diff without publishing automatically.
- [x] Conflicting Markdown and front matter are presented for explicit resolution, followed by full artifact validation.
- [x] Abandoning a draft records the decision without modifying Git.
- [x] Concurrent-edit tests cover clean rebases, content conflicts, relationship conflicts, deleted artifacts, and repeated publication attempts.

## Comments

Implemented generation-pinned stale detection, semantic three-way rebasing, persisted field conflicts, explicit validated resolution, and audited abandonment without Git writes. Verified with `pnpm check`, focused context, API, and worker tests, `pnpm test`, `pnpm build`, and the fresh-volume `pnpm test:acceptance` gate on 2026-09-03. The required two-axis code review found no remaining standards or ticket-06 spec issues after fixes.
