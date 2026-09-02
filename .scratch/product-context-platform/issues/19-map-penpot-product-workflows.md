# 19: Map Penpot designs into product workflows

**What to build:** Let product and design users map Penpot design objects to canonical context artifacts, compare revisions, and include pinned design evidence in validation and impact reports.

**Blocked by:** 15: Validate a feature proposal; 17: Review requirement and design impact; 18: Connect and synchronize Penpot.

**Status:** ready-for-agent

- [ ] A permitted user can map a Penpot file, board, flow, screen, or component to a canonical artifact with a `represented-by` relationship.
- [ ] Mappings retain both canonical artifact revision and Penpot snapshot revision and identify whether a human or agent proposed them.
- [ ] Users can inspect current and prior design snapshots and see when a mapping has become stale or unavailable.
- [ ] Feature validation and impact review include only the pinned mapped snapshot and report design evidence coverage.
- [ ] Accepted agent-discovered mappings follow the normal human review and context-draft publication path.
- [ ] End-to-end tests cover mapping, remapping, deleted design objects, changed snapshots, unavailable Penpot, stale relationships, and code-only behavior.
