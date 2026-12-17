# AI-assisted authoring and gap detection

Status: ready-for-agent

## Problem statement

Authors often start with rough notes. They have to decide which documents to write, find related work and translate the notes into observable outcomes and acceptance criteria. On the Stories page, importing an existing backlog competes for attention with everyday writing.

Teams also inherit applications whose code, designs and product documents disagree. Reviewing one story helps when the story exists. It cannot tell a team which stories nobody wrote. Without shared findings, two people can investigate the same discrepancy, propose duplicate drafts or lose the reason someone dismissed it.

## Solution

Keep **New story** and **New document** as the primary actions. Open the existing editor directly. Authors can write by hand or ask Concord to draft from their notes. Show the sources, open questions and related work alongside the result. Authors decide which changes to keep, save and submit for review.

Offer **Find gaps** as a quieter action scoped to the current view. Compare product knowledge with accessible evidence. Collect findings in **Gaps**, where the team can inspect the evidence, discuss what should change and follow the work through publication. A discrepancy calls for a decision about intended behavior. Code alone cannot settle it.

## User stories

### Write and refine

1. As an author, I want New story and New document to open their editors directly, so that I can start writing without choosing an AI mode.
2. As a newcomer, I want the empty list to emphasize creation and offer relevant secondary actions, so that I can start with a blank workspace or existing work.
3. As an importer, I want Import stories in the overflow menu and command palette, so that I can still import an existing backlog.
4. As an author, I want to paste notes into the editor and select Draft with AI, so that I can use the same text for manual or assisted writing.
5. As a story author, I want a proposed title, description and observable acceptance criteria, so that I can assess the user outcome.
6. As a document author, I want assistance tailored to every document type I can create, so that a decision, a screen and a delivery plan each retain their own structure.
7. As a researcher, I want Concord to organize supplied evidence and flag missing information, so that readers can distinguish observations from assumptions.
8. As an author, I want Concord to find relevant sources automatically and let me add others, so that I can guide the result without gathering every reference myself.
9. As an author, I want a useful first pass with unanswered questions beside it, so that I can supply missing rules without completing an interview first.
10. As an author, I want to refine the result in place and regenerate affected sections, so that I can preserve text I already like.
11. As an author, I want to undo generation and recover my notes, so that experimenting costs me no writing.
12. As an editor, I want to request changes to a selection or an entire document and accept individual edits, so that I control what changes.
13. As a collaborator, I want late suggestions to identify overlapping edits, so that nobody loses work while generation runs.
14. As an author, I want to see similar published documents, drafts and pending reviews, so that I can extend existing work or deliberately create something separate.
15. As an author, I want to keep my chosen document type or accept a proposed breakdown, so that a broad idea can become a feature with related stories and requirements.
16. As an author, I want to edit relationships and preview selected documents before creating drafts, so that I can exclude unwanted work.
17. As a reviewer, I want draft history to identify the requester, AI assistance and sources, so that I can trace proposals without attribution text in the document.
18. As an author, I want to continue writing and saving when AI is unavailable, so that a provider failure does not block publication.
19. As an author, I want related gaps based on unsaved notes to stay in the editor until I share them, so that exploratory work stays private.

### Discover gaps

20. As a workspace member, I want to scan the workspace, a filtered list or one document, so that I can choose how much to investigate.
21. As an author, I want to narrow the scan in plain language, so that I can check one outcome across several documents.
22. As a maintainer, I want to choose sources and individual repositories, so that I can compare frontend, backend and mobile behavior together or separately.
23. As a scan initiator, I want source counts and a cost estimate when reliable pricing exists, so that I can adjust the scope before starting.
24. As a scan initiator, I want progress, cancellation and completion notifications, so that I can leave the page while the scan runs.
25. As a returning user, I want a scan of changes since the last compatible scan and an explicit full scan, so that I can avoid repeating work.
26. As a reviewer, I want to know which sources failed or were unavailable, so that I can judge the limits of partial results.
27. As a maintainer, I want undocumented user behavior in application code surfaced with exact references, so that I can check whether it belongs in product knowledge.
28. As a designer, I want Concord to identify a missing link to an existing screen, so that I can connect it without creating a duplicate.
29. As a story owner, I want incomplete acceptance criteria identified with supporting evidence, so that I can clarify the outcome.
30. As a product owner, I want both sides of a conflict and a choice of corrective actions, so that I can change a requirement or request an implementation change.
31. As a reviewer, I want each gap to explain what Concord checked and cite the relevant revisions, so that I can verify the finding later.
32. As a collaborator, I want a gap to point to a draft or review already addressing it, so that I can join that work.
33. As an author, I want to opt into product ideas separately and turn selected ideas into drafts, so that speculative work stays out of the gap list.

### Address findings together

34. As a member, I want an open count and one view of unresolved gaps across scans, so that I can find outstanding work without rerunning a scan.
35. As a reviewer, I want grouping by feature, filters and separate scan history, so that I can compare findings across areas and runs.
36. As a reviewer, I want to inspect a finding and return to my position in the list, so that I can work through it on desktop or mobile.
37. As a member, I want to report a gap manually with evidence, so that I can record a discrepancy without running AI.
38. As a coordinator, I want to assign a gap and discuss it with colleagues, so that responsibility is clear without changing the story owner.
39. As a reviewer, I want an explained, editable impact assessment separate from evidence confidence, so that I can prioritize consequences.
40. As an editor, I want to draft, suggest changes or propose a link from a finding, so that I can address it without copying evidence by hand.
41. As a coordinator, I want to preview drafts for multiple gaps and dismiss or resolve a selection, so that I can process related findings together.
42. As a reviewer, I want to distinguish work in progress from verified resolution, so that an unpublished draft cannot hide a gap.
43. As a reviewer, I want to dismiss a finding with an optional reason and reopen it later, so that the team can revisit a decision without losing its history.
44. As a teammate, I want updates and attributed activity across sessions, so that I can see who acted and avoid overwriting their decisions.
45. As a restricted member, I want results limited to evidence I may read, so that shared scans respect access boundaries.
46. As a Workbench participant, I want to ask an agent to find gaps and prepare proposals under my permissions, so that I retain control over saved changes.

## Implementation decisions

### Authoring

- Keep all creation entry points consistent, including the workspace overview, list toolbar, empty state and command palette. Preserve setup guidance, document type selection and manual editing. Use a filled creation button, a quiet Find gaps button and an overflow menu for imports. Keep import available as a secondary action on an empty Stories list.
- Use the existing story and document editors, unsaved edit recovery, context drafts, conflict checks, publication policy and review process. Keep AI story review and story validation available for their existing purposes. Routine drafting opens no Workbench thread.
- Draft with AI takes a snapshot of the current content, selected type and optional references. Return editable fields, source references, unanswered questions, similar work and optional related proposals. Keep the compact follow-up input in the editor. Do not invent decision rationale, research results, acceptance evidence or business rules.
- Apply a new document suggestion to unchanged editor content with Undo. For existing content, Suggest changes shows independently reviewable edits against the captured text. Check the selection and surrounding revision before applying. Preserve intervening edits and show conflicts for review. Cancellation, failure and retry preserve the author's text.
- Offer a change of type or a breakdown without forcing either. Validate selected relationships before saving. A story may have one parent feature or none. Excluding a proposed parent must not create it implicitly or leave a broken link. Show the remaining choices before creation.
- Save draft and Create selected drafts require explicit action. Recheck permissions, versions and relevant existing work at save time. Report what was created or blocked and avoid duplicates on retry. Record assistance, actor and consulted revisions in draft history. Preserve the distinction between artifact status, a saved proposal and the authoritative revision.
- Keep suggestions derived from unsaved input local to the authoring experience. Add to gaps requires an explicit action and shareable evidence. Never publish private notes through a shared summary.

### Evidence and scans

- Find gaps opens a scan setup page. Default to the current location and filters, all accessible connected repositories and available sources. Let the user narrow by natural language, repository and source category. Show counts for documents, repositories and designs, plus cost when supported. Product ideas default to off.
- Compare the authoritative revision with permitted drafts, pending reviews, application revisions, Penpot snapshots and delivery history. Distinguish an accepted design link from a suggested match. A finding records the scope checked, kind, supporting references, uncertainty, impact rationale and possible actions. A claim of absence needs positive evidence for the expected behavior and a description of where Concord looked.
- Classify gaps as missing, incomplete, inconsistent or unlinked. For example, when a requirement says 30 days and code says 60, cite both and offer a requirement edit or a corrective story. Never infer which is right. Keep ideas in the requesting scan's results, outside gap counts and lifecycle.
- Run scans as cancellable background jobs. Persist the initiating member, scope, source revisions, progress, source failures and outcome. Let people leave, return, retry failed work and receive a completion notification. Scans only read source material. They may record results but cannot create drafts, change links, modify code or publish.
- Default to incremental analysis only with a compatible completed baseline for the same scope, access and source coverage. Recheck affected relationships and findings when relevant evidence changes. Fall back to a full scan when comparison is unreliable. Preserve uncovered findings on partial, cancelled or failed scans. Missing access never proves absence or resolution.
- Consolidate repeated findings by affected subject and discrepancy across scans. Preserve evidence history, manual decisions, assignment and comments. A new line number or wording change alone does not reopen a dismissal. Reconsider material changes to relevant evidence and show what changed.

### Shared work

- Add Gaps to workspace navigation with the visible Open count. Show unresolved findings by default, grouped by feature where possible, including unlinked work. Filter by kind, impact, document type, assignee, status and evidence source. Keep scan history separate. Open details in a desktop side panel or mobile page and restore list position and filters on return.
- Show evidence, actions, linked work, comments and attributed activity. Manual reports need evidence and follow the same rules. Assignment is optional and independent of story ownership. Suggest High, Medium or Low impact with reasons and allow overrides. Confidence describes evidence strength separately.
- Start Open. Link work already underway or an explicitly saved draft to mark In progress. If the last linked proposal is discarded without addressing the gap, return it to Open. After publication, verify the specific discrepancy against the authoritative revision. Resolve only on confirmation. Keep inconclusive results visible. Allow manual resolution and reopening.
- Dismissed records a shared decision with an optional explanation. Preserve it across compatible scans. Support bulk dismissal, resolution and draft preparation with a preview before saving. Check each selected item for stale state or lost access and explain any skipped action.
- Enforce workspace membership, role, capabilities, archive restrictions and source permissions on the server for every operation. Apply current access to retrieval, generated summaries, history, counts, notifications and agent responses. Withhold findings that would disclose inaccessible evidence. Attribute changes to the acting user, update shared views and reject stale writes.

### Ownership and integration

- Concord owns scope, evidence selection, reviewable proposals, gap identity, decisions and access checks. Reuse existing analysis sessions, pinned sources, agent profiles, usage accounting, job processing and notifications where applicable. Add durable workspace records for cross-scan findings and their history. PostgreSQL owns shared state and jobs. Git owns published context and code. Use existing artifact storage for snapshots and large outputs.
- Extend the existing typed API and generated client for authoring requests, scan lifecycle, findings, decisions and draft actions. Keep provider-specific behavior in adapters. Operators configure access, credentials, enabled profiles and services. Providers supply accessible revisions, snapshots, model responses and available pricing. Concord reports unavailable capabilities and validates returned proposals.
- Expose the same operations through scoped Workbench tools. Respect participant, token and workspace permissions, explicit changes and existing execution boundaries. Preserve the scoped Workbench API bridge and Pi Durable code review decisions. No scan needs to run application commands.

## Testing decisions

Test what an author or another workspace member can observe. Assert outcomes, access and persisted state rather than prompts, model wording, component internals or job ordering.

- Use the existing Playwright product owner story, draft recovery, review and integrated findings flows as browser precedents. Exercise the overview, toolbar, empty state, command palette, import menu and keyboard access. Cover desktop and narrow layouts, light and dark themes, focus, reduced motion and return navigation. Verify undo, rejection, cancellation, reopening and restored state.
- Drive the public API and worker together against disposable PostgreSQL with deterministic provider responses and versioned fixtures. Follow existing story review, analysis session and Workbench action tests. Verify new and existing content, selection edits, mixed proposals, unsupported claims, duplicate prevention, permission changes and concurrent saves. Confirm unsaved work produces no shared draft, gap or routine thread.
- Use two members and a restricted third account to exercise shared updates, stale actions, bulk retries, redacted results and access loss. Test manual findings, unrelated versus material changes, draft discard, publication verification, partial scans, cancellation, restart, incremental equivalence to a full scan and a forced full scan. Check that scans leave source revisions unchanged.
- Exercise the same outcomes through Workbench tools, including refusal of unauthorized actions. Use focused contract and policy tests only for cases the higher-level flows cannot distinguish. Test representative documents from each capability and validate all allowed types against their existing authoring rules.
- Local fixtures prove behavior for known evidence. They cannot establish live provider access, retrieval quality, Penpot fidelity, pricing accuracy or notification delivery in a deployed workspace.

## Qualification and approval

Record the candidate revision, environment, source revisions, account roles and redacted evidence for each check. Missing access, fixtures or services blocks the affected qualification. A simulation cannot replace it.

- **Authoring and Workbench.** Use a disposable deployed workspace with a configured model provider, an enabled author profile, a Workbench participant and a restricted member. Verify provider readiness and a permitted request first. Draft and refine a known example, compare cited sources, inspect usage and draft history, then repeat through Workbench. Capture the proposed changes, explicit save, denied action and absence of an extra thread for editor requests.
- **Scan and recovery.** Use a disposable workspace with running API, worker, database, notifications and readable Git repositories containing a known discrepancy, pending review and unrelated change. Verify repository access and revision reads with the intended accounts. Run a full scan, change one source, repeat incrementally and test cancellation and loss of access. Collect revision links, progress, notifications, visible counts, partial results and the decision history before and after publication.
- **Design evidence.** Use the disposable Penpot 2.19.5 environment with an accessible project and accepted snapshot. Verify that the candidate can read the expected document and object before scanning. Capture the exact object reference, proposed link, user confirmation and behavior when the source becomes unavailable.
- **Product decisions.** The authorized author reviews evidence, open questions and proposed edits before saving or linking. The workspace's designated reviewers use the normal publication policy to decide what becomes authoritative. A successful scan, generated draft or provider check grants no approval.

## Out of scope

- Scheduled discovery, continuous monitoring and automatic pull request scans. Targeted verification after publication is the exception.
- Automatic publication, silent source edits, invented evidence and treating implementation behavior as approved intent.
- A separate AI configuration system, mandatory chat, a persistent ideas backlog, deadlines or sprint management.

## Further notes

Deliver five independently useful increments:

1. Prioritize creation, move imports and add inline drafting for stories and documents.
2. Add reviewable edits, selection support, refinement and linked document proposals.
3. Add evidence-backed scans and the shared Gaps view.
4. Add the full lifecycle, collaboration, bulk actions and incremental scans.
5. Surface related gaps during authoring and expose the same capabilities in Workbench.

Apply access checks, attribution, conflict handling and explicit save boundaries as each capability ships.
