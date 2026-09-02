# 06: Resolve stale drafts and conflicts

**What to build:** Prevent a draft from silently overwriting newer context. When its base revision becomes stale, let the contributor rebase, resolve conflicts explicitly, or abandon the draft.

**Blocked by:** 05: Create and publish context drafts.

**Status:** ready-for-agent

- [ ] Publication compares the draft's base revision with the current permitted target revision and blocks mismatches.
- [ ] The UI explains which source changed and preserves the contributor's draft content.
- [ ] A conflict-free rebase updates the base revision and diff without publishing automatically.
- [ ] Conflicting Markdown and front matter are presented for explicit resolution, followed by full artifact validation.
- [ ] Abandoning a draft records the decision without modifying Git.
- [ ] Concurrent-edit tests cover clean rebases, content conflicts, relationship conflicts, deleted artifacts, and repeated publication attempts.
