# 01: Create and publish a Product story

**What to build:** A product contributor can open Product, create a distinct story with ordinary product fields, save it, inspect the exact Markdown/diff, publish through existing workspace policy, and reopen the saved or published result after reload.

**Blocked by:** None. Can start immediately.

**Status:** completed

## Acceptance criteria

- [x] Product has a story list, a New Story action, and discoverable saved story drafts. Empty, loading, failed, and stale-source states are explicit. Product remains the active navigation context.
- [x] The form supplies title, Markdown description, Markdown acceptance criteria, owner, existing artifact status, and optional feature. Identity and canonical location are generated once and survive saves, errors, and title edits without user entry. Default status is proposed and the owner defaults to the contributor.
- [x] Shared contracts, parser/path validation, serializer, API responses, index, and UI recognize `story` under Product's canonical stories directory. Existing feature and requirement artifacts retain their meaning and validity.
- [x] Description and acceptance criteria use the spec's two owned Markdown sections. No-op and targeted edits retain non-form Markdown, unknown YAML metadata/comments, extra owners, capabilities, and unrelated relationships. Ambiguous section layouts preserve source and offer explicit repair instead of destructive normalization.
- [x] Optional feature uses zero or one typed `part-of` relationship to a feature in the pinned snapshot. Wrong-type, duplicate, unresolved, and self targets receive actionable validation errors. Clearing this field leaves other relationships intact.
- [x] Save persists incomplete work within the existing draft contracts. Reload restores the saved values and draft identity. Failed requests retain unsaved input. New-story creation never overwrites an existing artifact, and duplicate IDs fail full-snapshot publication validation.
- [x] Preview reports complete-snapshot errors, exact Markdown, Git diff, and content hash. Publication requires nonblank title, owner, description, and acceptance criteria plus existing canonical validation. Any local edit invalidates an old preview.
- [x] Existing direct publication and Forgejo-review modes work for stories, using existing retries, policy checks, and receipts. The view distinguishes a saved draft, pending review, published Git result, and current indexed artifact; it never labels an open PR authoritative.
- [x] Saved draft discovery uses workspace-scoped authorized persistence reads. Story create/read/update/preview/publish and collection access enforce existing membership, Product capability/action, origin, and worker policy checks, including revoked and cross-workspace access.
- [x] Contract/Markdown round-trip and real API/persistence/publication tests cover the new representation and permissions. A real browser smoke flow proves Product → New Story → save → preview → publish → reload, including Git read-back and one narrow viewport. Existing publication integrations cover both policy modes.

## Implementation decisions

Follow the [spec](../spec.md). Start with the common artifact type/path/relationship contracts and a source-preserving story-form projection over the existing Markdown body. Reuse the draft lifecycle rather than create story-specific publication jobs or storage. A narrow story-draft collection read is permitted because the current public API has individual draft loading but no Product resume list. Rich search and revision UX belong to ticket 02.

## Existing foundations

Completed parent [05: drafts](../../product-context-platform/issues/05-create-publish-context-drafts.md), [08: Forgejo review](../../product-context-platform/issues/08-publish-forgejo-context-review.md), and [11: traceability](../../product-context-platform/issues/11-search-navigate-traceability.md) supply the machinery. There is no pending parent or AI runtime dependency.

## Verification

Implemented and verified on 2026-09-15. See [ticket 01 acceptance evidence](../01-acceptance.md) and [review-fix evidence](../01-review-fixes.md) for interfaces, test commands, browser results, retained URLs, and exact Git revisions. Independent standards/spec reviews closed all reported correctness findings after targeted regressions and live browser checks. Typechecking, targeted tests/builds and whitespace checks passed; all seven demo services remain healthy. The full repository suite is reserved for the end-of-effort gate after tickets 02 and 03.

Independent review identified eight follow-up defects. All eight were reproduced and fixed; see [review-fix verification](../01-review-fixes.md). The fixed services are deployed and all seven retained services are healthy. Parent review and commit remain outstanding.

The second spec rereview's provider/repository lock-order and cross-draft denial-state findings are also fixed. Concurrent PostgreSQL and same-document browser navigation regressions passed; evidence is appended to the review-fix verification document.
