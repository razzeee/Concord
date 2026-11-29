# 17: Validate a feature proposal

**What to build:** Let a product contributor create a feature proposal, connect its requirements and available design context, and receive a code-aware validation report that states feasibility, affected areas, gaps, risks, evidence, and uncertainty.

**Blocked by:** 16: Run Pi Durable against pinned repositories.

**Status:** ready-for-agent

- [x] A contributor can create and review a canonical feature proposal without direct application-repository access.
- [ ] The proposal can link requirements, decisions, personas, journeys, and available design artifacts through typed relationships.
- [ ] Validation pins all available source revisions and reports unavailable optional capabilities before execution.
- [ ] The resulting report covers feasibility, affected code and symbols, requirement or design gaps, risks, evidence coverage, and uncertainty.
- [ ] A reviewer can distinguish human-confirmed links from agent-discovered links and promote accepted findings through the normal draft review path.
- [ ] End-to-end tests cover code-only, product-enabled, and design-enabled workspaces, stale proposals, unavailable sources, and unsupported claims.

## Acceptance evidence

2026-11-29: A Product contributor created `context/product/features/partial-refunds.md`
through **New context draft**, linked `implements: requirement-refund`, and
requested **Review with AI**. Two disposable deployments exercised direct
publication, first with Product alone and then with Design enabled. Both ran
the API, web app, worker, runner and local `gemma-4-e4b-it` via Pi Durable 1.6.1.
Repository indexes were seeded; the Design run used retained Penpot object
metadata rather than a live Penpot service.

Design-enabled session `a62eb68b-7810-48b0-ab2b-98653ccc0a00` reviewed draft
SHA-256 `d1ead6968d6579ce5c192dee1108eae96f5c193b5e224163d3dd4fe424eaf5bc`,
context `e86a341914f08724efc81730496a1317f5c4bfa3`, application
`4a779883fc9e13fbbc3e63546aae688964e0e71f`, and Penpot snapshot
`2bdf2f72-0d74-4b72-8d9d-20990669551f`. Desktop/light and narrow/dark reloads
retained the report. The reviewer inspected the payment-limit requirement
and the `refund` function excerpt, applied a recommendation, undid it, then
applied it again. **Save and preview** reported zero errors and marked the old
review stale. **Publish validated draft** returned 202. The context `main`
branch at `a95a92703a1a9cd3cb87a067bb98732736b6a628` contained the accepted
recommendation and matched the preview byte-for-byte.

The API regression covers denied Product access and excludes design-only
requirements when the selected profile cannot read Design. The worker test
checks source advancement and reindexing for directly published features.
This does not qualify proposal-specific Forgejo review, promotion of individual
suggested design links, or the full optional-source acceptance matrix.
