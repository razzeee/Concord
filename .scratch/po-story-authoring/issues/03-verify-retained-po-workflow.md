# 03: Verify the retained product-owner workflow

**What to build:** Deliver a reproducible, retained Product editor demonstration that a product owner can continue using after acceptance, with real saved drafts, published stories, revision evidence, and concise usage documentation.

**Blocked by:** [02: Find, revise, and review stories](02-find-revise-review-stories.md).

**Status:** completed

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

2026-09-17 UTC, final parent verification: Review, `pnpm check`, `pnpm build`,
root Node/Rust tests including qualification guest tests, and one serial workspace
suite passed against fresh owned test databases. See the [final count breakdown,
optional skips, warnings, cleanup, and demo health](../03-acceptance.md#final-parent-verification-2026-09-17-utc).
No source changes were needed. All seven retained demo services remain healthy.
Authoring acceptance is complete; ticket 04 and the overall AI effort stay open.
