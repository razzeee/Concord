# 19: Review requirement and design impact

**What to build:** Let a user compare a changed requirement or design revision with its prior version and receive an evidence-backed impact report across available context, code, symbols, and tests.

**Blocked by:** 17: Validate a feature proposal.

**Status:** completed

- [x] A user can select recorded before and after revisions for a requirement or linked design source.
- [x] The review identifies changed meaning and traces affected features, decisions, plans, code, symbols, tests, and acceptance evidence.
- [x] Every impact claim links to evidence from pinned revisions and states uncertainty and evidence coverage.
- [x] Unavailable product, design, code, or test sources are visible and never represented as unchanged.
- [x] The report remains reviewable draft context until a human publishes it.
- [x] End-to-end tests cover relationship cycles, deleted artifacts, stale indexes, code-only workspaces, unavailable sources, and unsupported claims.

## Acceptance evidence

The desktop and narrow Playwright cases in `tests/e2e/requirement-impact.spec.ts`
selected two recorded Git revisions of the same requirement. The limit changed
from “$50 per refund” (`0884b18f`) to “$50 across all refunds on one payment”
(`375fb497`). At the after revision, the report followed the published
feature's `implements` relationship. Its explicit application links resolved
to `src/refund.ts:2` (`remainingBalance`) and `tests/refund.test.ts:1`, both
from application commit `8d8720ee`. The browser opened both excerpts. An
invented symbol in the same indexed file was reported as unresolved.

The fixture used local Git repositories, the normal runner snapshot readers
and worker indexers, PostgreSQL, and a non-administrator Product contributor.
This verifies a read-only direct trace for requirement revisions. Design
revision selection, broader graph tracing and retained draft publication
remain open.

Subsequent design acceptance: `tests/e2e/penpot-review.spec.ts` selected
two recorded snapshots of the board mapped to `partial-refunds`. The report
identified the board's change from “Review full refund” to “Partial refund
confirmation” by object ID, cited both Penpot revisions and full snapshot IDs,
and identified the published feature by path and mapped Git revision. An
unrelated board in the same snapshot did not appear in the report. Selecting
the same snapshot twice cleared the comparison and disabled the action.
The canonical mapping was unchanged after inspection. The comparison covers
indexed object metadata, not visual differences or implementation changes.

The requirement-impact browser fixture also includes a decision, rollout
plan and acceptance record. The decision and plan refer back to one another,
as do the plan and acceptance record. On desktop and narrow screens the
report cited each of the four connected artifacts once at context revision
`3515518c`, preserving the direction of the recorded relationship while
walking the graph in either direction. Code and test excerpts remained
pinned to the separate application revision `8bdb565d`. This exercises the
cycle case; retained report publication and the rest of the matrix remain open.

Requirement report publication: the desktop and narrow cases in
`tests/e2e/requirement-impact.spec.ts` saved the displayed comparison to a
Delivery impact-review draft, reloaded it and checked the full citations
and uncertainty note. Reading protected Forgejo `main` showed that neither
save nor preview wrote the report. An unapproved merge failed (405), and
approval by the second account alone left the file absent (404). After
merge, the canonical file matched the checked preview byte for byte,
including the requirement pins (`26f4713b`, `121860cc`) and the separate
application pin (`fb2d8867`). This covers requirement report publication;
linked design report publication was verified separately below.

Design report publication: `tests/e2e/penpot-review.spec.ts` confirmed a
Product contributor could inspect the comparison but had no Delivery save
action. A workspace owner saved and reloaded the comparison. Protected
`main` remained unchanged after save, while the proposed head was awaiting
approval, and after a separate reviewer approved it. An unapproved merge
returned 405. The eventual merge (`c343e4ed` in the disposable repository)
contained the exact preview bytes, citing both snapshots (`435766a9` and
`bb67f0e5`), the mapped board and feature revision `41597a77`, and the
metadata-only coverage note.

Deletion and stale index: the Playwright fixture linked `manual-refunds`
to `refund-limit` at `cfc84b16`, deleted it at `9da01ea7`, and restored it
with a new title at `59a16984`. Only the first two Git commits were indexed.
Desktop and narrow reports cited the `implements` edge and the commits
where the feature was present and absent. Both identified the context index
as stale, named the indexed commit and source head, and excluded the restored
title. The unindexed commit was not a selectable comparison revision.

Unavailable application index and code-only access: the desktop and narrow
cases in `tests/e2e/requirement-impact.spec.ts` compared `ae1771b1` to
`a370aa1c` with the application index unavailable. The report still cited
the Product feature, returned a null application revision and no application
references, and explicitly marked code and test coverage unknown. After the
same workspace became Core-only, the still-signed-in contributor could no
longer see the comparison or retrieve the known revisions or report (403
from both routes, with neither commit disclosed). This verifies application
coverage and Product access denial; it does not establish coverage reporting
for every unavailable source.

Unavailable design source: the Playwright case in `tests/e2e/penpot-review.spec.ts`
marked the linked Penpot source unavailable without deleting its retained
snapshots. The comparison still cited the board in snapshots `d6de941b`
and `28b2abe2`, including the source revisions, source ID and object ID.
Both the report and the saved, reloaded Delivery draft stated “Current
design impact is unknown: the Penpot source is unavailable.” The retained
rename was evidence about those snapshots only.

Changed meaning: the desktop and narrow Playwright cases compared “The
limit is $50 per refund.” (`37b7dce6`) with “The limit is $50 across all
refunds on one payment.” (`428f5e61`). The report explained that the limit
now applies to the cumulative total on one payment rather than separately
to each refund. Each quote appeared next to the full selected commit and
requirement path; reloading the saved Delivery draft preserved those same
pairings and explanation. The deterministic interpretation covers simple
limit statements; ambiguous replacements retain literal passages for
human interpretation.

Following evidence: on desktop and narrow screens the requirement-impact
regression opened every citation in the report after the source advanced.
The ten distinct destinations included the before/after wording, the
feature, decision, plan and acceptance record, both sides of the deletion,
and the implementation and test lines. The relationship links opened the
artifact that actually declared each edge. The recorded application source
showed the original lines rather than their replacements. The after revision
showed the deleted path absent even though the source head had restored it.
The design publication case followed both retained snapshot/object links and
the mapped feature's Git revision after a subsequent snapshot removed the
board. Both publication paths retained the links in the reviewed Markdown.

When the Product source itself was unavailable, the report still showed the
two recorded revisions and explicitly marked current Product impact unknown.
The same browser case verified that switching to Core-only also denied the
historical Product evidence endpoint (403).
