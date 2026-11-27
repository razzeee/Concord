# Product story authoring

**Status:** ready-for-agent

## Problem statement

A product owner needs to capture and refine deliverable user outcomes in Concord without learning repository paths, YAML, or artifact IDs. The existing generic draft editor exposes those details, and Product does not yet provide a story workflow. Features describe larger capabilities; requirements describe constraints. Neither should be repurposed to mean story.

## Solution

Make stories a distinct Product artifact. Product lists stories and offers **New Story** with title, description, acceptance criteria, owner, artifact status, and an optional feature. Concord generates identity and location, saves a context draft, previews the exact proposed Markdown and diff, and publishes through the workspace's existing policy. Users can return to saved work, find published stories, revise them, and follow review or rebase state.

Actual AI story validation is a separate final slice using the existing planned Pi Durable and proposal-validation pipeline. Basic authoring must work without an AI runtime. Completion of authoring does not imply completion of AI validation.

## User stories

1. As a product owner, I want a Product story list so that I can find the outcomes I am defining.
2. As a product contributor, I want to create a distinct story so that I do not misclassify an outcome as a feature or requirement.
3. As a product contributor, I want to supply a title and description so that readers understand the intended outcome.
4. As a product contributor, I want editable acceptance criteria so that delivery can be evaluated against observable conditions.
5. As a product contributor, I want an owner and artifact status so that responsibility and product standing are explicit.
6. As a product contributor, I want to link a story to a feature or leave it unlinked so that I can capture outcomes before a larger capability is settled.
7. As a product contributor, I want Concord to generate stable identity and location so that I need no repository-format knowledge.
8. As a product contributor, I want incomplete work saved as a draft so that publication requirements do not discard work in progress.
9. As a product contributor, I want to reopen saved work after reload so that I can continue where I stopped.
10. As a product contributor, I want validation errors attached to the relevant fields so that I can correct them before publication.
11. As a product contributor, I want the exact Markdown and Git diff preview so that I know what publication will write.
12. As a product contributor, I want a changed form to invalidate an old preview so that I cannot publish content I have not reviewed.
13. As a product contributor, I want the existing direct or Forgejo-review publication policy so that stories follow the workspace's rules.
14. As a reviewer, I want pending, merged, closed, stale, and unavailable reviews distinguished so that proposed content is not mistaken for authoritative context.
15. As a product owner, I want search and status, owner, and feature filters so that I can narrow the story list.
16. As a product owner, I want to follow a story's feature link and the feature's incoming stories so that I can navigate their context.
17. As a product contributor, I want to edit an existing story without losing extra Markdown, links, or metadata so that the form can coexist with repository authors.
18. As a product contributor, I want stale drafts and conflicts preserved for explicit resolution so that I do not overwrite newer work.
19. As a workspace administrator, I want story API and UI access to follow existing capabilities and roles so that ownership labels cannot bypass permissions.
20. As a product owner, I want a retained browser demonstration backed by real saved and published records so that I can use the workflow after acceptance ends.
21. As a product contributor, I want real AI validation with source revisions, evidence, model, provider, and uncertainty so that I can assess its claims.
22. As a reviewer, I want suggested findings promoted through normal draft review so that AI output cannot silently alter product intent.
23. As a product contributor, I want unavailable AI execution reported honestly while authoring remains usable so that a missing runtime does not block writing stories.

## Implementation decisions

### Canonical representation and compatibility

- Add `story` to the shared artifact type vocabulary and the canonical Product `stories` directory. Extend canonical draft path validation accordingly. Keep feature and requirement types and their existing content valid.
- Keep the common front matter: `id`, `type`, `title`, `status`, `owners`, `capabilities`, and `relationships`. Story capability is `product`. Use the existing artifact statuses: `proposed`, `active`, `approved`, `deprecated`, `superseded`, and `archived`, defaulting to `proposed`. These are not workflow columns or draft lifecycle states.
- Generate a lowercase `story-` ID followed by a UUID once for a new form, and derive its Markdown basename from that ID in the canonical story directory. Retain both across saves, failed requests, and title edits. The existing draft creation API receives the generated path and common artifact input; users do not type either. Existing-path creation must return a conflict rather than switch to editing. Full-snapshot duplicate-ID validation and publication freshness remain authoritative safeguards.
- Store description and acceptance criteria in the Markdown body, under exactly one top-level section headed `## Description` and exactly one headed `## Acceptance criteria`. Both form fields accept Markdown. Acceptance criteria are a Markdown text block, normally a bullet or task list, rather than a YAML array or a second structured source of truth. Require non-whitespace content in both sections for publication, without imposing Given/When/Then or checkbox syntax.
- Locate section boundaries using Markdown syntax and source offsets, ignoring heading-like text in fenced examples. Each owned section ends at the next heading of level one or two or the end of the document. Preserve the original heading and body bytes on a no-op; replace only the body of a changed owned section. Keep preambles, other sections, nested content, reference definitions, links, embeds, and trailing content outside owned ranges intact.
- Missing sections can be added explicitly when filled in. Duplicate owned headings or malformed structures must produce an actionable ambiguity error and preserve the source. Offer the existing full-Markdown editor for explicit repair, rather than guess which content to replace. Generic editing and source import must obey the same publication validation as the Product form.
- Add `part-of` as a typed story-to-feature relationship. Permit zero or one such relationship on a story and require its target to resolve to a feature in the same pinned context snapshot. Reject duplicate parents, self-links, unresolved targets, and wrong target types. Reserve this new relation for story-to-feature containment. Keep existing relationship meanings unchanged.
- The feature selector writes the feature's stable ID. Resolve imported path targets using the existing resolver. Changing or clearing the feature replaces only `part-of`, retaining every other relationship. Preserve existing owners and capabilities that the form has not changed. A singular Owner label may edit the existing owners list, with the current contributor as the new-story default, without silently dropping multiple owners on imported stories.
- Reuse the YAML-document serializer to preserve unknown metadata and comments. Do not reconstruct front matter from the form projection. Lossless editing means preserving unowned information and unchanged Markdown bytes; the existing YAML serializer may normalize formatting. Do not promise whole-file byte identity after a front-matter edit.
- Reuse the existing draft JSON, base content, rendered Markdown, conflict content, publication receipt, and indexed properties/body/relationship storage. Description and acceptance criteria need no dedicated database columns or duplicate fields in draft input. Additive type and relationship contracts must flow through indexing, search, evidence metadata, and API responses. Existing artifacts need no conversion.

### Product editor and API lifecycle

- Product becomes the entry point for a story collection and New Story. The first slice includes a usable list, saved-draft discovery, editor, save, preview, publication receipt, and reload. Later slices add richer discovery and revision workflows. Product navigation stays selected through the story workflow.
- Reuse context draft creation, loading, update, preview, publish, rebase, resolution, and review machinery. Extract only the form projection and narrow shared UI needed to serve Product; avoid duplicating publication orchestration or introducing a separate story datastore.
- Save can retain incomplete description, acceptance criteria, title, or owner within existing structural contracts. Preview displays full-snapshot errors and publication requires a valid artifact. Preserve unsaved form values after request failures. Clearly distinguish unsaved edits, saved drafts, artifact status, publication progress, and review state.
- Persisted drafts must be discoverable from Product after reload, not only through a URL retained in browser memory. Add a workspace-scoped story-draft collection read through the existing draft authorization rules if needed. Keep drafts separate from canonical story results and label their base revision and lifecycle.
- Existing artifact collection search supplies text, type, status, owner, capability, and revision provenance. Add a linked-feature filter using resolved `part-of` targets in the same index run, including an explicit unlinked choice. Preserve filter state on reload and navigation. Do not silently combine current and stale index runs.
- Apply `product.use`, workspace membership, enabled capability, origin protection, and current publication policy at the existing API and worker boundaries. Story ownership is content, not access authority. New collection reads must not expose drafts to callers who cannot load them individually.
- Save/preview returns the canonical generated Markdown, exact Git diff, validation errors, and content hash. Any unsaved edit, save, rebase, or resolution invalidates the prior publishable preview. Publication uses the existing content-bound request and retry-safe worker operation.
- Direct publication shows the existing Git read-back receipt. Refresh/index the accepted source before presenting it as a current canonical collection result, and show pending indexing honestly. Review publication shows the existing branch/PR receipt; only confirmed merge and reindex make the change current in the canonical list.
- Preserve the current three-way merge granularity: description and acceptance criteria participate together as `markdown`; the parent link participates as `relationships`. Independent common-field edits may merge cleanly. Concurrent Markdown edits may require explicit resolution even when they touch different sections. Do not introduce an implicit section merge or overwrite upstream unowned metadata.
- Closed or stale Forgejo reviews retain their history and use a new draft from current context for another attempt, as the current review flow requires. A normal stale editable draft follows existing rebase and explicit resolution behavior.

### Real AI validation

- Extend the planned feature-proposal validation workflow to accept a story origin and its optional parent feature without treating a story as a feature. Validate a saved story revision or saved draft content bound to its hash and base revision, never an unrecorded browser buffer.
- Use the existing planned Pi Durable adapter, isolated execution, scoped network/secret policy, durable sessions, and evidence/report contracts. No direct browser/API provider call or new provider credential channel.
- Reports cover acceptance-criteria gaps, feasibility, affected code, requirement/design conflicts, risks, source coverage, evidence, and uncertainty. Record model/provider, adapter, input revisions/content identity, session identity, and timestamps. Mark agent-discovered relationships distinctly from human-confirmed ones.
- Source or draft movement makes a result stale for the current proposal. Missing optional design context is explicit. Unavailable execution, denied access, cancellation, failure, retry, and reload use real persisted session states. Findings enter authoritative context only through normal draft publication/review.
- Deterministic adapter tests may verify orchestration, but completion requires an actual configured Pi Durable/provider run with inspectable evidence. A disabled button, canned answer, mock receipt, or deterministic run is not real AI acceptance.

## Testing decisions

- Prefer externally observable behavior at three agreed seams: shared contracts plus Markdown round trip; authenticated API through persistence/publication; browser through real save, publication, and reload. Add lower-level tests only when a required preservation or conflict case cannot be asserted clearly at these seams.
- Extend existing canonical parser/renderer/validator/merge tests for story recognition, absent/invalid/duplicate sections, code-fence headings, imported Markdown, CRLF, unknown YAML metadata/comments, other relationships, multi-owner preservation, and repeated no-op saves. Assert preserved content and parsed outcomes rather than helper internals.
- Extend existing authenticated draft and indexed-artifact API integration tests, with PostgreSQL and worker/Git read-back, for generated identity, draft discovery, incomplete saves, invalid publication, duplicate IDs, feature target type, preview invalidation, permissions, cross-workspace denial, and retained publication. Test linked-feature filtering against one pinned index run and rebase at existing field granularity.
- Extend the existing walking-skeleton browser acceptance pattern. Run Product list → New Story → save → preview → publish → reload → find → revise, at desktop and narrow widths. Exercise direct publication and actual Forgejo review/merge through the established test infrastructure. Assert final Git bytes and authoritative revision as well as visible form values. Keep lower-level review edge coverage in existing API/worker integration tests.
- Use real API, persistence, worker, and Git services for workflow acceptance, without mocked publication responses. Label environment-gated tests and skipped runs accurately. Record commands, results, revisions, and retained URLs; planned tests are not evidence that they passed.
- AI acceptance adds a real provider-backed session and evidence inspection after its prerequisite pipeline is available. Use deterministic adapter tests for failures and replay, with the real run recorded separately. No AI runtime is required to complete tickets 01–03.

## Out of scope

- Sprints, Kanban, estimation, scheduling, bulk operations, story deletion, and a generalized work-item system.
- Converting features or requirements into stories, migrating existing content, or changing their meaning.
- A new AI provider integration, bypass of runner policy, automatic publication of findings, or fake AI completion claims.
- Changes to the running demo, bootstrap data, or parent issues during this documentation task.

## Further notes

- The user approved the model, scope, four vertical slices, granularity, and three test seams. No further interview or design approval is needed for these tickets.
- Parent foundation [05: drafts](../product-context-platform/issues/05-create-publish-context-drafts.md), [06: conflicts](../product-context-platform/issues/06-resolve-stale-drafts-conflicts.md), [08: Forgejo review](../product-context-platform/issues/08-publish-forgejo-context-review.md), and [11: traceability](../product-context-platform/issues/11-search-navigate-traceability.md) are completed. They are reusable foundations, not pending dependencies for ticket 01.
- Parent [14: isolated commands](../product-context-platform/issues/14-approve-execute-isolated-command.md) remains `ready-for-agent` with partial implementation and outstanding runtime qualification. [15: network/secrets](../product-context-platform/issues/15-control-network-secret-access.md), [16: real Pi Durable](../product-context-platform/issues/16-run-pi-durable-pinned-repositories.md), and [17: proposal validation](../product-context-platform/issues/17-validate-feature-proposal.md) remain `ready-for-agent` with unchecked acceptance. The current chain is 14 → 15 → 16 → 17. Do not infer completion from software presence or triage status.
- Ticket 04 directly depends on story authoring and parent 17; parent 14–16 are transitive prerequisites. Research and contract refinement can proceed independently, but real AI completion must wait for the actual pipeline and qualified runtime. Runtime provisioning does not gate human story authoring.
- Implementation is next, starting with ticket 01, with per-issue commits when authorized in that implementation session. Keep the effort open until all four tickets have verified acceptance; report authoring completion separately if AI remains blocked.
