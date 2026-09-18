# 03: Verify the retained product-owner workflow

**What to build:** Deliver a reproducible, retained Product editor demonstration that a product owner can continue using after acceptance, with real saved drafts, published stories, revision evidence, and concise usage documentation.

**Blocked by:** [02: Find, revise, and review stories](02-find-revise-review-stories.md).

**Status:** completed

**Progress:** Human-workflow acceptance, independent review and final software verification completed. Real AI remains separately blocked in ticket 04.

## Acceptance criteria

- [x] Run an actual browser journey on the retained demo through Product → New Story → enter all fields → save → reload → preview → publish → reload → find → revise. Include an unlinked story and a story linked to a feature.
- [x] Verify final form values, generated identity, optional parent, acceptance criteria, saved draft discovery, canonical listing, and exact Git read-back at the recorded revision. Verify preserved non-form content during revision, using supported repository or application authoring paths.
- [x] Verify the configured demo publication mode end to end. Run the other policy mode against the established acceptance infrastructure, including real Forgejo review/merge if applicable, and identify which environment each result came from.
- [x] Check desktop and narrow layouts, keyboard operation, field labels, visible errors, dirty-preview invalidation, and permission-denied access. Fix workflow gaps within this scope and add regression coverage at the highest useful existing seam.
- [x] Retain the intended demonstration workspace, stories, saved draft, publication/review receipts, and usable URLs. Document the demo account role without publishing credentials. Use normal application flows for demo content; do not modify bootstrap data, reset the running demo, or destroy retained records during cleanup.
- [x] Document how a product owner creates, resumes, finds, revises, previews, publishes, and resolves stale work. Explain feature/story/requirement distinctions, artifact versus draft/review status, and what makes a revision authoritative.
- [x] Record exact commands, test results, environment, timestamps, artifact/draft IDs, URLs, and Git revisions. Mark skipped or blocked checks explicitly. Screenshots support evidence but do not replace persisted state and Git assertions.
- [x] Documentation states whether real AI validation is available and links ticket 04. This authoring acceptance neither needs a command/AI runtime nor claims that deterministic analysis proves AI functionality. Keep the overall effort open while ticket 04 is incomplete.

## Implementation decisions

Follow the [spec](../spec.md). Reuse the walking-skeleton acceptance infrastructure and normal API/UI authoring paths. This slice closes actual end-to-end usability and retention gaps; it must not pass by merely adding test descriptions or demo instructions. No parent runtime provisioning is a blocker for this ticket.

## Comments

2026-09-17 UTC: All authoring acceptance checks verified. See
[commands, retained records, and results](../03-acceptance.md) and the
[product owner guide](../../../docs/product-owner-guide.md). The other policy
mode reuses ticket 02's actual Forgejo merge, with a fresh retained receipt and
exact Git-byte check. A delayed-parent-webhook rollback found during the direct
journey was fixed test-first in the worker. Parent review, commit, and the
consolidated fresh-database test run are still pending. Ticket 04 remains open.

2026-09-17 UTC, prior parent verification: `pnpm check`, `pnpm build`,
root Node/Rust tests including qualification guest tests, and one serial workspace
suite passed against fresh owned test databases. See the [final count breakdown,
optional skips, warnings, cleanup, and demo health](../03-acceptance.md#final-parent-verification-2026-09-17-utc).
The completion claim from this verification is superseded by the subsequent spec
review. Commit-time ordering permits a delayed parent push to roll back a direct
publication under clock skew. In-flight synchronization has the same stale-read
problem. Ticket 03 also needs its own fresh review/merge journey. Ticket 04 and
the overall AI effort stay open.

2026-09-18 UTC, source reconciliation follow-up: Replaced push commit-time ordering
with selected live-head resolution and transactional observation checks. Added
direct-publication, synchronization, deletion, retry-exhaustion, selected-ref, and
merge-read-back regressions. The final targeted coverage contains 47 distinct
passing worker tests. Worker typecheck and rebuild passed. Fresh browser-created
review story and revision merged as real Forgejo PRs #8 and #9; a new linked
direct story and its revision also published and matched exact Git bytes. Normal
owner synchronization retained the final direct source/index revision. All seven
services are healthy. See [chronology, receipt IDs, revisions, and commands](../03-acceptance.md#source-reconciliation-follow-up-2026-09-18-utc).
Parent review remains pending. No follow-up commit or full-suite run was made.

2026-09-18 UTC, merge authority re-review: Both P1 findings reproduced. Historical
merge proof no longer permits finalization from the original target revision.
Preparation and retry/error handling require the current reconciled merge head,
and merge receipts no longer write repository source state. Tests preserve stale
through all three attempts and allow later eligible completion. All 141 worker
service-file tests passed; typecheck and worker-only rebuild passed. A fresh owned
review revision opened and merged as PR #10 on this code. See the
[re-review evidence](../03-acceptance.md#merge-authority-re-review-2026-09-18-utc).
Parent review and final broad verification remain pending; changes remain uncommitted.

2026-09-18 UTC, final integration: Independent review closed the source-rollback and merge-authority findings. Documentation now explicitly distinguishes pending-delivery redispatch from recovery after exhaustion, which requires a new Forgejo PR delivery or a new draft. `pnpm check`, `pnpm build`, the root suites and the final serialized workspace suite passed: 921 distinct software tests, zero final failures, nine optional integration skips. A setup-test fixture initially exposed a partial owner-file write; its publication now uses the same atomic rename boundary as production, and its targeted test and the complete root suite passed afterward. The workspace suite passed all 627 tests, including all 141 worker service tests. Real browser and Git evidence above includes both publication policies and a fresh PR #10 after the final worker rebuild. All seven retained demo services remain healthy; demo data was never a reset-capable test target. No AI or isolated-execution completion is claimed.
