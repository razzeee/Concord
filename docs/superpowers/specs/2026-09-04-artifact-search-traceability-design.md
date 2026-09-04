# Artifact search and traceability design

## Scope

Ticket 11 adds revision-safe search, backlinks, and bounded relationship navigation for canonical context artifacts. Git remains authoritative. PostgreSQL holds a derived index for query speed and keeps the last successful index available when a newer synchronization or indexing attempt fails.

The first UI is an accessible relationship list, not a node-link canvas. It must work at narrow widths and with keyboard or assistive technology.

## Ownership

A new `packages/index` package owns deterministic index derivation and bounded graph traversal. It accepts parsed `ContextArtifact` values and returns rows without reading Git, PostgreSQL, or workspace policy.

The worker owns durable indexing. It reads one recorded repository revision through the existing snapshot reader, parses the complete snapshot with `packages/context`, derives index rows, and persists them in one transaction.

The API authenticates workspace access and queries one completed index. The web application owns route filters and presentation. Neither layer parses repository files.

## Data model

An index run records the workspace, repository connection, exact revision, status, attempt information, and timestamps. A workspace has at most one current completed index. Failed runs remain visible for diagnosis while the previous completed index remains queryable.

Each indexed artifact belongs to one index run and stores its path, stable ID, type, title, status, owners, capabilities, properties, Markdown, authoritative flag, validation errors, and a normalized search document. A PostgreSQL GIN expression index over `to_tsvector('simple', search_document)` supports full-text queries without introducing a second search service.

Each indexed link stores its source artifact, link kind, label, original target, resolved target artifact when present, and source offsets. This table supplies backlinks for Markdown links, wikilinks, and embeds. Broken targets remain as rows with no resolved target.

Each typed relationship edge stores the source artifact, relationship type, original target, and resolved target artifact when present. The edge inherits the index revision through its parent run. A relationship cycle is valid data and must not cause repeated or unbounded results.

Rows use the index-run identifier as part of every uniqueness boundary. Queries cannot join artifacts or edges from different runs.

## Indexing flow

When context synchronization records a new revision, the same transaction places a reference-only `context-index` operation in the existing outbox. Its stable identity is the repository connection and revision.

The handler follows these steps:

1. Load the workspace, context connection, enabled capabilities, and recorded revision.
2. Read the repository snapshot at that exact revision.
3. Parse and derive all artifact, link, backlink, relationship, property, and search rows in memory.
4. In one transaction, replace any incomplete attempt for that workspace and revision, insert the complete derived rows, mark the run completed, and switch the workspace's current index to it.
5. Record an audit event and a persisted session event with the indexed revision and artifact count.

A retry derives the same rows and converges on the same completed run. No partially written run becomes current. A successful later revision removes deleted artifacts by switching the current run, not by mutating the previous revision's rows.

If snapshot reading, parsing, or persistence fails, the run records a sanitized error and retry time. The API continues serving the previous completed run with `indexStatus: stale` or `failed`, the requested revision, and the indexed revision. If no completed run exists, search and graph endpoints return a structured `409 context_not_indexed` response.

## Query contracts

`GET /api/workspaces/:workspaceId/artifacts` keeps its existing response and accepts optional typed parameters:

- `q` for PostgreSQL full-text search over ID, title, path, owners, scalar properties, and Markdown
- `type` and `status` as repeatable enum filters
- `owner` as a repeatable exact owner filter
- `capability` as a repeatable enabled-capability filter

The response includes the indexed revision, current source revision, source status, index status, and active filters. Results use path order when no text query is present. Text results sort by rank, then path. Repeating the same request against the same index returns the same order.

`GET /api/workspaces/:workspaceId/artifact?path=...` returns the indexed artifact, incoming Markdown backlinks, incoming typed relationships, outgoing typed relationships, source status, index status, and the single indexed revision shared by every item.

`GET /api/workspaces/:workspaceId/artifacts/:artifactId/neighborhood?depth=1` returns typed relationship nodes and edges from the current index. Depth is an integer from 1 through 3. The query accepts repeatable relationship-type filters. Traversal follows both incoming and outgoing edges, tracks visited artifacts, emits each node and edge once, and returns deterministic path and edge ordering. Unresolved edges appear at the boundary but cannot be traversed.

All endpoints require `workspace.view`. Capability filters outside the workspace's enabled capabilities return `400 capability_disabled`. Unknown artifacts return `404 artifact_not_found`. The API never falls back to a different revision without returning both revision fields and a non-current index status.

## Web behavior

The artifact collection route owns `q`, `type`, `status`, `owner`, and `capability` search parameters. Controls use semantic labels, preserve filters in the URL, and submit without requiring a pointer device. The result header states the result count, indexed revision, and stale or failed status.

Artifact detail groups traceability into incoming and outgoing sections. Every row shows relationship or link type and links to a resolved artifact when possible. Broken targets remain visible as unresolved. A "Related context" section requests a depth-one neighborhood by default and allows depths up to three. It renders a nested-free list grouped by distance so cycles do not create recursive UI.

Source and index warnings use the existing status notice style. The revision remains visible on collection, detail, and neighborhood views.

## Testing

Pure package tests cover deterministic derivation, searchable properties, all five relationship types, backlinks, broken targets, deleted artifacts, cycles, and bounded traversal.

Worker PostgreSQL tests cover outbox dispatch, failure before persistence, retry convergence, duplicate delivery, atomic current-index switching, and retaining a stale completed index after a later failure.

API tests cover each filter alone and in combination, stable ranking, invalid filters, workspace permissions, stale and unavailable sources, missing indexes, backlinks, unresolved edges, cycles, and depth limits. Assertions verify that every returned item belongs to the declared revision.

Playwright covers desktop and narrow search, URL-backed filters, stale-source messaging, incoming and outgoing navigation, broken-target presentation, and a cyclic depth-two neighborhood.

## Operational limits

The existing snapshot limits remain in force: at most 500 files and 512 KiB per Markdown file. Search query text is capped at 200 characters. Filter lists are capped at 20 values. Neighborhood depth cannot exceed three, and a response returns at most 500 nodes and 1,000 edges. Exceeding a response limit returns a structured error instead of truncating provenance silently.
