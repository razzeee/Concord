# 21: Map Penpot designs into product workflows

**What to build:** Let product and design users map Penpot design objects to canonical context artifacts, compare revisions, and include pinned design evidence in validation and impact reports.

**Blocked by:** 17: Validate a feature proposal; 19: Review requirement and design impact; 20: Connect and synchronize Penpot.

**Status:** completed

- [x] A permitted user can map a Penpot file, board, flow, screen, or component to a canonical artifact with a `represented-by` relationship.
- [x] Mappings retain both canonical artifact revision and Penpot snapshot revision and identify whether a human or agent proposed them.
- [x] Users can inspect current and prior design snapshots and see when a mapping has become stale or unavailable.
- [x] Feature validation and impact review include only the pinned mapped snapshot and report design evidence coverage.
- [x] Accepted agent-discovered mappings follow the normal human review and context-draft publication path.
- [x] End-to-end tests cover mapping, remapping, deleted design objects, changed snapshots, unavailable Penpot, stale relationships, and code-only behavior.

## Acceptance

2026-11-29: A designer used the artifact detail page, backed by PostgreSQL and seeded design snapshots, to map a requirement, inspect two named revisions, confirm the new snapshot, reload on desktop/light and narrow/dark layouts, see a deleted board marked unavailable, and unlink it. The API regression rejects a changed artifact revision, an unexpected snapshot and a code-only workspace. Confirmations retain the canonical revision, pinned snapshot, confirming user and audit event. Old mappings with no retained artifact revision show that the revision is unknown.

This verifies human mappings. Agent-proposed mappings still need a draft publication flow, and the validation and impact workflows have not passed end-to-end acceptance.

Subsequent Forgejo acceptance: `tests/e2e/penpot-review.spec.ts` promoted a
suggestion for board `64bac365-c3a3-4870-83a5-434b26369bc0` in retained
snapshot `a67a777e-2624-4763-8baa-82e7713676b3`, Penpot revision `1`.
The worker used a scripted provider with seeded snapshot metadata. A Product
contributor added the object to a feature draft. Substituting an unreviewed
object failed preview; restoring the suggestion produced a valid preview.
The PR head `a925dade` matched that preview byte for byte. Protected `main`
remained at `72196088`, with no published mapping, both before and after a
separate account approved; an unapproved merge returned 405. After merge at
`82a9b874`, the indexed `represented-by` target contained the retained review,
snapshot and board IDs. The artifact page displayed the agent provenance and
merged artifact revision. Pinned-only validation and impact review remain open.

Subsequent pinned-evidence regression: after publishing the reviewed board
mapping, the Playwright fixture advanced its Penpot source from snapshot
`b16aa102-2f82-4116-a1ff-c4eab66b479c` to `bd51e6ff-8b87-4dbb-b603-10256bdb42e1`
with different board content. A Product contributor edited the canonical
feature and ran both **Feature validation** and **Change impact**. Both
preflights and both persisted reports identified only the accepted snapshot,
reported metadata-only coverage and disclosed the newer revision. Neither
retained model instruction contained the new snapshot ID or the new board
name. The impact instruction also included the previous canonical feature.
The disposable test used the real proposal worker and a scripted provider.

Mapping matrix: on a published feature, the contributor attached a file,
flow and component alongside its reviewed board (Penpot represents screens
as frames, indexed as boards). **Re-pin latest** updated the component's
existing mapping after a rename; its mapping ID, count and artifact revision
were unchanged. While the source was unavailable, the accepted revision was
still inspectable. A subsequent snapshot omitted both the component and the
reviewed board. Both displayed **Design unavailable**; opening their histories
showed their respective pinned names and **Current · Object absent**.

With only Core enabled, the same authenticated contributor could no longer
read either the mappings or the retained Penpot history (403), or retrieve
the indexed Product feature and its neighborhood using their known IDs (404).
`tests/e2e/penpot-review.spec.ts` exercises these transitions using seeded
Penpot snapshots, real PostgreSQL and Forgejo, and the application UI and API.
