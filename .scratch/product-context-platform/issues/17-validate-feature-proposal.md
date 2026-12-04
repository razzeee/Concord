# 17: Validate a feature proposal

**What to build:** Let a product contributor create a feature proposal, connect its requirements and available design context, and receive a code-aware validation report that states feasibility, affected areas, gaps, risks, evidence, and uncertainty.

**Blocked by:** 16: Run Pi Durable against pinned repositories.

**Status:** completed

- [x] A contributor can create and review a canonical feature proposal without direct application-repository access.
- [x] The proposal can link requirements, decisions, personas, journeys, and available design artifacts through typed relationships.
- [x] Validation pins all available source revisions and reports unavailable optional capabilities before execution.
- [x] The resulting report covers feasibility, affected code and symbols, requirement or design gaps, risks, evidence coverage, and uncertainty.
- [x] A reviewer can distinguish human-confirmed links from agent-discovered links and promote accepted findings through the normal draft review path.
- [x] End-to-end tests cover code-only, product-enabled, and design-enabled workspaces, stale proposals, unavailable sources, and unsupported claims.

## Acceptance evidence

The three desktop Playwright cases in `tests/e2e/feature-review.spec.ts`
passed together in 2.1 minutes on disposable API, web, worker, runner and
PostgreSQL services. A code-only contributor saw **Draft access unavailable**;
preflight and dispatch both returned 403, and the workspace had zero sessions.
The Design-enabled case completed a local Gemma review against both repository
pins and retained Penpot metadata. In the Product-only workspace, the
contributor saw missing code and disabled Design before dispatch. Review
completed using only the pinned Product evidence.

The Product-only case used a scripted model endpoint to vary one citation
while keeping the rest of the findings fixed. Saving an edit disabled applying
the old recommendation; posting the previous preflight digest returned 409
without another provider call. A fresh review with the unsupported citation
failed with `ai_review_invalid_findings`. The original report remained intact
and was still marked stale after reload.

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

Subsequent Forgejo acceptance (2026-11-29): Pi Durable session
`f66b75ff-6b2d-4c08-b5f2-8c09716cfc69` suggested that the partial-refunds
feature was represented by `context/design/screens/refund.md`, a canonical
screen in the pinned context index. A Product contributor used **Add design
link to draft**, checked that a second click did not duplicate the relationship,
removed it, restored it, and used **Save and preview** and **Send for Forgejo
review**. The reviewed proposal preserved its existing requirement relationship.

In disposable Forgejo 11.0.8, protected `main` remained at `1e2f12a2`
while the PR head `936fceb3` contained the exact preview. A merge attempt
without approval returned HTTP 405 (`Does not have enough approvals`). A
separate reviewer account approved that head. Concord displayed **Approved,
waiting for merge**, and `main` remained unchanged. After explicit merge,
Concord displayed **Changes published**. The canonical index then contained:

```text
6304fefa4185154cf56f027c0ee0013d226b5098 | context/product/features/partial-refunds.md | represented-by | context/design/screens/refund.md
```

The accounts and reviewer actions were automated for acceptance. The target
was a canonical design artifact, not a direct mapping to a Penpot object.
Optional-source preflight and the remaining relationship types are still open.

Feature preflight acceptance (2026-11-29): the saved proposal page showed
context `657252934c635e54a868a970f396dd0ce6df89e2` and application
`c14b4cc5cfeaa701f54e9f54661f5ee25a8cf4e1`, one excerpt each, before
creating a session. In the Design-enabled desktop view it also showed
Penpot revision 1, snapshot `0a8a9ae1-04c2-4f18-bd73-6cb7004e7782`, and
the metadata-only limitation. In the Product-enabled narrow/dark view it
reported that Design was disabled. In the code-only configuration the same
Product contributor was denied access, and no preflight evidence was shown.

With Design re-enabled, removing the displayed snapshot before the click
returned 409 with zero sessions queued. The refreshed preflight reported the
missing Penpot snapshot. A second, explicit click ran local `gemma-4-e4b-it`
through the normal worker: session `8d0fbd54-dca5-4eb3-934e-a94d44a6dc80`
completed against the displayed repository revisions without design
evidence. The browser run used disposable services and seeded indexes.

Relationship acceptance (2026-11-29): a non-administrator Product contributor
created a feature draft in a disposable Product-only workspace against a Git
repository containing a decision, a persona, and a journey. After reload,
**Save and preview** returned zero validation errors and **Publish validated
draft** returned 202. The configured context branch at
`98a8674f0e1e629f52de4471d7ffef04c497d923` matched the preview byte-for-byte.
The worker indexed that commit. Using the contributor's session, the
neighborhood API returned three resolved edges from `partial-refunds.md`:

| Relationship | Target ID                 | Canonical Product path        |
| ------------ | ------------------------- | ----------------------------- |
| `depends-on` | `decision-refund-policy`  | `decisions/refund-policy.md`  |
| `depends-on` | `persona-shopper`         | `personas/shopper.md`         |
| `implements` | `journey-return-purchase` | `journeys/return-purchase.md` |

Each target's detail response was authoritative at that same revision and
included the incoming relationship from the published feature.

The Playwright feature-review test submitted a saved proposal as a Product
contributor to a local `gemma-4-e4b-it` profile. Session
`ec8fb877-2805-4047-8ebe-4b5c24653ca3` reported `needs_clarification`,
identified `refund` at `src/refund.ts:1` in application revision `3baa5b2a`,
and retained the refund-limit requirement from context revision `c8c89f63`.
After reload, the report showed the cited gaps, risks, uncertainty, and
evidence coverage. The run used seeded indexes and a metadata-only Penpot
snapshot. An earlier model response cited an abbreviated snapshot reference;
the worker rejected it. The test requires a disposable configured workspace.
