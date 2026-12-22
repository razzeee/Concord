# Track Story delivery through Git, List and Board

Status: ready-for-agent

## Problem Statement

Teams can approve a Story, start coding and inspect linked work, but someone working outside Workbench cannot reliably tell the team that implementation has started, finished or reopened. A merge can change the artifact itself. People planning work need one shared answer across Git, Stories and Next Story without losing drafts or confusing approval with delivery.

## Solution

Give every published Story a shared Delivery status and optional Assignees. Allow product editors and engineers to coordinate work in Git, List, Board and Story details. Keep Done discoverable and surface changed or uncertain work. Record why each transition happened. Implement permanent personal Handles first.

## User Stories

1. As a product editor, I want to see Artifact status alongside Delivery status so that I can distinguish approval from implementation.
2. As an engineer, I want to start a proposed Story so that early implementation remains possible.
3. As a contributor, I want Start work without a Workbench thread so that colleagues know I am working in my IDE.
4. As an engineer, I want successful Start coding to record progress so that I need only one action.
5. As a collaborator, I want Resume thread to leave delivery unchanged so that reading prior work has no side effects.
6. As a planner, I want to assign several members before work starts so that responsibility is clear without changing Story ownership.
7. As an Assignee, I want to hear when someone assigns me so that I notice new responsibilities.
8. As a Git editor, I want to change status and Assignees in Markdown so that my team sees the accepted change in Werkli.
9. As a product editor, I want all four statuses available manually so that I can track offline work and reviews without a forge.
10. As an engineer, I want a linked external pull request to signal review readiness so that I do not have to repeat that update.
11. As a reviewer, I want draft and uncertain requests to stay out of automatic review so that I can trust the review queue.
12. As an implementer, I want an abandoned review to return to work in progress so that the Story remains visible.
13. As a team member, I want a partial merge to leave a multi-request Story open so that unfinished work stays visible.
14. As a product editor, I want to confirm manual completion despite open work so that obsolete links cannot keep a finished Story open.
15. As a maintainer, I want to reopen completed work without replaying the old merge so that I can track follow-up work.
16. As a reviewer, I want to see the actor, time and cause of changes so that I can explain a Story's disappearance from List.
17. As a draft author, I want pending edits visible on a Done Story so that the team can find my changes.
18. As a publisher, I want to distinguish a clarification from changed scope so that correcting wording does not reopen implementation.
19. As an engineer, I want a warning when the specification changes during implementation so that I can reassess my work.
20. As a workspace administrator, I want review policy and branch protection respected so that a board move cannot bypass approval.
21. As an editor, I want to retry failed writes without losing another person's edit so that Git and Werkli agree.
22. As a planner, I want one shared Priority order in Board and List so that the team knows what to pick up next.
23. As an engineer, I want Next Story to respect eligibility and assignments so that I avoid duplicating work.
24. As a team member, I want to find Done Stories by count, filter and direct link so that completion does not hide their history.
25. As a mobile or keyboard user, I want to move and reorder cards without dragging so that I can perform the same actions as a pointer user.
26. As a teammate, I want live updates, clear conflict feedback and safe Undo so that I cannot overwrite a colleague's move.
27. As a planner, I want to open a card and return to the same position and filters so that I can compare several Stories.
28. As an importer, I want external assignees distinguished from Story owners so that implementation responsibility does not imply product accountability.
29. As a maintainer, I want member removal to end active assignments while preserving attribution so that responsibility stays current.
30. As a public workspace maintainer, I want internal activity omitted from public Werkli pages by default so that publishing a Story does not expose private evidence.
31. As a Workbench user, I want agents to read delivery context so that they can suggest work without changing team decisions.
32. As a product team without Delivery enabled, I want manual tracking and the board so that we can plan without repository review integrations.

## Implementation Decisions

### Authority and publication

- Follow ADR-0007. Add optional Story frontmatter named `delivery` with `status` and `assignees`. Use `not-started`, `in-progress`, `in-review` and `done` for the four display labels. Use full personal ActivityPub Handles from the universal handles spec. Keep other artifact types unchanged.
- Git owns editable Delivery status and Assignees. PostgreSQL indexes accepted revisions and owns shared Priority, Delivery history, operational evidence and user preferences. Keep implementation evidence separate from approval, deployment and acceptance. Keep acceptance criteria and deliberately published reports in Git.
- For existing Stories without explicit delivery, initialize from verified current work, respecting outstanding requests and active implementation threads. Default to Not started without evidence. Keep uncertain results discoverable. Archived status, imported completion text and historical merge records alone cannot prove Done. Preserve existing Markdown, including old Delivery sections.
- Use the existing publication, indexing, review and conflict paths for UI and automated writes. Credit manual changes to their actor and record the event behind automatic ones. Allow direct delivery-only writes when workspace policy explicitly permits them and the branch allows them. Mixed changes follow normal specification review. Show pending changes separately until authoritative. Never circumvent a protected branch.
- Keep the last indexed state readable when Git cannot accept writes. Disable affected mutations and offer retry. Reconcile uncertain outcomes before repeating a write. Combine non-overlapping edits against the latest revision. Surface incompatible edits to the same information for resolution. A failed delivery write cannot undo a successful application merge.
- Treat direct Git edits as authoritative on acceptance. Apply changes to other workspace views through existing shared update mechanisms. Detect delivery-only edits separately from specification edits. Retain evidence across changes limited to delivery, owners, artifact status or unrelated files. Preserve stale-draft detection for actual conflicting edits.

### Transitions

- A newly published Story starts at Not started regardless of approval. Product editors and engineers can set any status. Start work and successful Start coding add the starter and begin implementation. Resume thread and failed creation have no effect. Preserve engineering checks for coding. Ignore review-only threads as implementation signals.
- Use existing Story links, revision matching and verified merge receipts. Extend provider data to distinguish draft, ready and unknown readiness. A current linked request ready for review means In review, including external requests. Draft or unknown readiness indicates In progress unless another request is ready. Allow manual review without a request. Closing the last request without merging returns work to In progress.
- A verified current merge completes work only when no other current implementation request or independent active implementation thread remains open. Exclude stale, incomplete and unverified evidence from automatic completion. Stop appending merge records to Story Markdown or changing Artifact status on merge. Keep operational receipts and explain outcomes in Delivery history.
- Manual completion with outstanding work requires confirmation in Werkli. Retain links and Assignees. Preserve manual choices across refreshes and delayed or duplicated events. Reopen returns Done to In progress. Earlier completion evidence cannot finish reopened work. A new or genuinely reopened current request starts fresh work and follows readiness rules. Keep uncertain event ordering visible for verification.
- Pending edits surface Done Stories without replacing the authoritative outcome. For published specification changes, ask Keep Done or Reopen during publication and apply the choice on acceptance. External changes to completed specifications require confirmation. Surface them in List and even in a collapsed Done column. For ongoing work, preserve status, warn about changed scope and disregard old merges. Preserve delivery and assignments through archival and restoration.

### Access, attribution and imports

- Enforce membership and permissions on the server through existing workspace policy. Product editors and engineers can manage delivery, ordering and assignments. Product workspaces support manual tracking without the Delivery capability. Keep existing engineering, forge and review gates. Agents may read permitted delivery context. Explicit writes remain human actions.
- Allow several current workspace members of any role. Assignment alone leaves status unchanged. Preserve Assignees on completion and reopening. Remove departing members from active assignments and record the change. Preserve unresolved references without granting access. Use existing notifications where available for assignment by another person. Suppress self-assignment, reorder and routine automation notifications.
- Record status and assignment history with actor or source event, time and change. Show members only evidence they may access. Keep delivery data off public Werkli pages by default. Explain that Git readers can see committed assignments and status regardless of Werkli visibility.
- Future Story imports map verified external assignees to Assignees. Preserve unmatched identities for explicit resolution. Keep stable source references in Git and external workflow status and milestones in PostgreSQL. Preserve historical imports. Review metadata on other artifact types separately.

### List, Board and Next Story

- Default to List. Remember each user's view per workspace. Preserve search and independent Artifact status, Delivery status, owner, Feature and Assignee filters, including Assigned to me and Unassigned. Preserve view, filters and scroll on return from existing Story details. Use existing New Story creation on Board. Keep unpublished Stories in List and mark draft edits on published cards.
- Show delivery badges beside Artifact status. Leave Not started implicit in List and explicit in details. Offer a status menu in List and details, Start work, separate coding actions and accessible Assignee avatars with a picker. Hide Done by default with a counted Show done control. Explicit Done filters reveal matches. Keep direct links and surface pending edits and uncertain evidence.
- Board uses four fixed columns. Collapse Done by default with a count and a usable drop target. Exclude archived, deprecated and superseded Stories from Board and Next Story. Retain them in List filters. Cards show title, Artifact status, parent Feature, Assignees and permitted linked activity. Put actions in a card menu.
- Dragging between columns uses normal transition rules. Moving unassigned work to In progress assigns the mover. Preserve existing Assignees on a coordinating move. Support keyboard moves and reordering, horizontal scrolling and a narrow-screen column selector.
- Keep one shared order per column. Insert newly published Stories at the bottom and automatic moves at the top. Preserve hidden cards' relative order when filtering. Offer Priority alongside existing List sorts. Next Story uses existing eligibility checks and prefers highest-priority Not started work assigned to the viewer or unassigned.
- Reflect accepted changes live and briefly signal completion before removing a row. Respect reduced motion. Keep an open detail page in place. Reject stale moves of the same Story with the latest position and actor. Let independent moves succeed. Offer brief Undo for manual status, assignment and ordering changes. Check for intervening edits and record reversals.

## Testing Decisions

- Extend the existing Story authoring, review, merge, Next Story, import and Personal identity browser flows. Exercise List, Board and details with two sessions on desktop and narrow screens. Verify keyboard and pointer actions, filters, navigation restoration, collapsed Done, pending edits, failure recovery, live updates and Undo through every entry point. Check visible state after reload.
- Use existing API and worker integration tests with disposable PostgreSQL and controlled Git providers. Exercise the permission matrix, public redaction, imports, publication modes, concurrent Git and UI edits, independent and conflicting moves, retries, membership changes and history. Compare the resulting authoritative files and API reads across sessions.
- Extend Story matching and context round-trip tests. Cover absent and explicit delivery fields, unresolved Handles and legacy records. Exercise event sequences with existing decision tables or state oracles: manual override then refresh, reopen then delayed merge, draft then ready, partial merge, changed specification and administrative edits. Assert user-visible outcomes after each event.
- Local fixtures prove application behavior. They cannot establish real branch enforcement, provider readiness reporting or webhook delivery.

## Qualification and approval

Use disposable context and application repositories on each supported forge. The operator verifies connectivity, repository identity, webhook delivery, test credentials, review permissions and an enforceable protected branch before running the candidate revision. Use separate editor and reviewer accounts. Verify a direct write, a blocked direct write, a pending reviewed update and its eventual acceptance. Open a linked external request, change readiness where supported, merge it and check the authoritative Story, history and both clients. Verify the fallback on providers without readiness data.

Record candidate revision, provider and version, redacted event identifiers, before and after Git revisions and evidence of pending and accepted states. Missing access, reviewer availability or provider configuration blocks that live qualification. Never weaken production protections to complete it.

## Out of Scope

Delivery status on other artifact types, custom columns, sprints, estimates, due dates, work limits, new dependency management, agent-controlled delivery mutations and automatic deployment or acceptance decisions.

## Further Notes

The universal handles spec supplies registration, migration and compatibility. Werkli-context revision `449e8a101d98bd3684c43442f84c30d36978dd2a` distinguishes implementation evidence from proof that the deployed outcome works. Keep those claims separate.
