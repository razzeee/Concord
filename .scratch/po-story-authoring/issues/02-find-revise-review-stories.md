# 02: Find, revise, and review stories

**What to build:** A product owner can find stories by their product fields and parent feature, navigate linked context, revise an existing story, and handle stale drafts and review outcomes without losing content or confusing proposed changes with authoritative context.

**Blocked by:** [01: Create and publish a Product story](01-create-publish-product-story.md).

**Status:** completed

## Acceptance criteria

- [x] Product supports text search and artifact status, owner, and linked-feature filters, including unlinked stories. Filters persist across reload/back navigation and operate against one pinned index revision. Draft lifecycle is shown separately from artifact status.
- [x] A story links to its resolved parent feature, and feature detail exposes incoming `part-of` stories through existing traceability. Invalid/unavailable targets remain visible as errors rather than fabricated links. Filtering and navigation enforce the same permissions as artifact detail.
- [x] Opening an existing story starts a draft from its recorded revision and loads the Product form. Saving, previewing, publishing, reloading, and reopening preserve stable ID/location and all unowned source content. Updating or clearing the parent retains other relationships.
- [x] Imported stories with extra sections, comments, references, multiple owners, or ambiguous owned headings can be inspected and repaired explicitly without silent loss. Existing generic Markdown editing remains available for content the form cannot interpret.
- [x] A moved source preserves the draft and explains staleness. Conflict-free rebase refreshes the base and preview without publishing. Concurrent Markdown changes conflict at the existing `markdown` field boundary, and parent changes at `relationships`; explicit resolution revalidates against the current snapshot.
- [x] Rebase and resolution preserve upstream unknown YAML metadata. A deleted artifact, changed feature target, or duplicate story ID cannot be silently restored or overwritten. Every rebase/resolution invalidates the previous preview hash.
- [x] Story review UI exposes open, approved, merged, closed, stale, and unavailable outcomes with existing PR/revision provenance. Merge/reindex updates the canonical Product result. Closed and stale reviews retain history and offer a new draft from current context; normal editable stale drafts use rebase.
- [x] Existing API/index integration tests prove filtering, relationship navigation, imported-content preservation, conflict semantics, policy denial, and review/index transitions. Browser tests prove find → revise → preview → publish → reload, plus a stale-draft resolution and an actual review/merge journey using the established infrastructure.

## Implementation decisions

Follow the [spec](../spec.md). Extend revision-scoped artifact filtering for parent-feature membership rather than filtering an incomplete client-side result set. Reuse the existing three-way merge and Forgejo review state machine; section-level automatic merging is outside this ticket.

Completed parent [06: conflicts](../../product-context-platform/issues/06-resolve-stale-drafts-conflicts.md), [08: review](../../product-context-platform/issues/08-publish-forgejo-context-review.md), and [11: traceability](../../product-context-platform/issues/11-search-navigate-traceability.md) are existing foundations, not pending blockers.

## Verification

See [ticket 02 acceptance evidence](../02-acceptance.md) for the implemented interfaces, all seven independent-review fixes, targeted test results, retained browser journeys, and exact Git revisions. Independent standards and spec rechecks closed all reported findings. Typechecking, targeted tests/builds and whitespace checks passed, and the retained demo is healthy. Full-suite verification follows in ticket 03; no ticket 04 completion is claimed.
