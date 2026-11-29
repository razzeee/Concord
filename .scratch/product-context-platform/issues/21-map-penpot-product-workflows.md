# 21: Map Penpot designs into product workflows

**What to build:** Let product and design users map Penpot design objects to canonical context artifacts, compare revisions, and include pinned design evidence in validation and impact reports.

**Blocked by:** 17: Validate a feature proposal; 19: Review requirement and design impact; 20: Connect and synchronize Penpot.

**Status:** ready-for-agent

- [ ] A permitted user can map a Penpot file, board, flow, screen, or component to a canonical artifact with a `represented-by` relationship.
- [ ] Mappings retain both canonical artifact revision and Penpot snapshot revision and identify whether a human or agent proposed them.
- [x] Users can inspect current and prior design snapshots and see when a mapping has become stale or unavailable.
- [ ] Feature validation and impact review include only the pinned mapped snapshot and report design evidence coverage.
- [ ] Accepted agent-discovered mappings follow the normal human review and context-draft publication path.
- [ ] End-to-end tests cover mapping, remapping, deleted design objects, changed snapshots, unavailable Penpot, stale relationships, and code-only behavior.

## Acceptance

2026-11-29: A designer used the artifact detail page, backed by PostgreSQL and seeded design snapshots, to map a requirement, inspect two named revisions, confirm the new snapshot, reload on desktop/light and narrow/dark layouts, see a deleted board marked unavailable, and unlink it. The API regression rejects a changed artifact revision, an unexpected snapshot and a code-only workspace. Confirmations retain the canonical revision, pinned snapshot, confirming user and audit event. Old mappings with no retained artifact revision show that the revision is unknown.

This verifies human mappings. Agent-proposed mappings still need a draft publication flow, and the validation and impact workflows have not passed end-to-end acceptance.
