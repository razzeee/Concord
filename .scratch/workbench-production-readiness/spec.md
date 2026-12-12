# Finish and qualify Workbench tools for production

Status: ready-for-agent

## Problem Statement

I can ask a Workbench agent to follow a pull request, delegate work and prepare changes. I still have to leave the thread to supply a private value or explore a preview. A scripted screenshot tied to a Story cannot replace an exploratory session. After a restart or a lost Forgejo response, I need to see which actions succeeded before I retry.

## Solution

Give participants a private way to answer an eligible command request and a disposable browser for exploring a pinned worktree capture. Keep both separate from chat and from acceptance decisions. Show what each agent did, which revision it used and how to cancel, retry or undo the action. Require evidence from a staging workspace, a disposable Forgejo repository and a configured command runner before release.

## User Stories

1. As an engineer, I want to see the command, purpose, permitted use, expiry and eligible responders before supplying a secret, so that I can decide whether to proceed.
2. As a responder, I want a private input outside the composer, so that the value never enters a message, model input or execution journal.
3. As a second responder, I want to see that another participant already answered, so that I cannot grant the same command twice.
4. As a participant, I want to decline a request or cancel the pending command, so that the agent can explain what stopped the work without asking for the value in chat.
5. As an administrator, I want an expired or revoked grant to fail before execution, so that an old approval cannot authorize a different command.
6. As an auditor, I want to see who requested, answered and consumed a grant without seeing its value, so that I can investigate a disputed action.
7. As an engineer, I want to open a disposable preview of my uncommitted changes, so that I can investigate a problem before choosing a Story criterion.
8. As a designer, I want to change viewport dimensions and color scheme in one session, so that I can compare the same interaction on narrow and desktop screens.
9. As a tester, I want to inspect an accessibility snapshot and click, type, select and wait for controls, so that I can follow a path that depends on what the page shows.
10. As a tester, I want screenshots and short recordings linked to their capture, so that I can share a reproducible before and after comparison.
11. As a Story owner, I want exploratory evidence clearly distinguished from a confirmed Browser check, so that exploration cannot count as acceptance.
12. As an engineer, I want the browser to close on cancellation, expiry or revision change, so that stale sessions cannot keep using my workspace.
13. As a participant, I want to see a wait's owner, reason, deadline, status and final link, so that I can follow work started by someone else.
14. As a participant, I want to cancel a wait without stopping its child thread, so that the child can finish independently.
15. As a delegating engineer, I want separate results for children that finish out of order or need a Structured question answered, so that I know which one needs attention.
16. As a returning participant, I want one outcome after a restart or missed event, so that a retry cannot add a second message or resume a cancelled wait.
17. As an operator, I want a missing execution journal to produce a recovery error, so that I can restore the right thread rather than silently start a new one.
18. As a reviewer, I want checks and logs tied to the repository and head commit, so that a new push invalidates earlier results.
19. As a reviewer, I want a failed job link and a redacted excerpt or a reason logs are unavailable, so that I can investigate without mistaking missing data for success.
20. As an engineer, I want Forgejo writes reconciled after a lost response, so that a retry cannot create a duplicate issue, comment, pull request or CI Run.
21. As an issue owner, I want linked issues to update in the Story and Workbench thread when a teammate changes them, so that I can follow the same work in either view.
22. As a Schedule owner, I want the preview and actual Run to agree across clock changes, so that a recurring task runs once at the intended local time.
23. As an engineer, I want a handoff to stop when either worktree changes during review, so that I never import an unreviewed patch or overwrite a teammate's edits.
24. As an engineer, I want to undo an import without changing unrelated files, so that I can recover from a mistaken selection.
25. As a product owner, I want each proposed Context draft to link back to its analysis findings and evidence, so that I can distinguish a suggestion from an authoritative revision.
26. As a reviewer, I want stale findings and concurrent draft edits identified before saving, so that I can resolve conflicts rather than overwrite newer work.
27. As a report author, I want to preview, share, revoke and restore a report link, so that I control access after a restart.
28. As an ACP user, I want to read the complete text of a report in pages, so that I can inspect the same evidence without an HTML renderer.
29. As a workspace member, I want access changes to take effect on the next read, write or delivery, so that private profiles, attachments and results remain private.
30. As an operator, I want to rehearse upgrades, recovery and rollback using representative data, so that I can restore an interrupted deployment without repeating external actions.

## Implementation Decisions

- Keep authorization in Concord. Check workspace membership, role, capability, profile ownership, token scope, archived state and repository generation at the point of use. Preserve the scoped ACP bridge and Pi Durable reviewer. Keep private input and thread-local tools out of external MCP.
- Treat the current configured-secret action as a separate capability. Add a private response path bound to one pending command digest, workspace, approved destination or use, responder policy and expiry. Keep the existing prohibition on secret grants for Workbench captures. Reject ineligible commands before displaying an input.
- Accept only the first authorized response. Deliver bytes through the runner's sealed one-use file. Keep the value out of URLs, caches, transcripts, model inputs, journals, logs, receipts, audit metadata and artifacts. Withhold secret-bearing output. Expiration, cancellation and decline must prevent later consumption.
- Run each exploratory session in a fresh QEMU/KVM guest on the dedicated non-root runner. Require a pinned guest image and preallocated disks with hard size limits. Pin each session to its worktree capture. Use isolated synthetic accounts, restrict navigation to the preview and bound duration, steps and recording size. Clean up after errors and disconnects. Retain the existing human confirmation flow for Browser checks.
- Keep Pi Durable signals and conversation history in the execution journal. Keep subscription identities, deadlines and retry state in PostgreSQL. Reconcile missed events through pg-boss. Recheck permissions and head revisions before delivery. Acknowledged cancellation wins over a late result.
- Use the existing event stream to refresh shared views, including Story issue links. Check access before returning a target link. Record actor and outcome for each mutation. Keep the tool dispatcher focused on authorization and routing. Move operation-specific decisions into the owning adapters.
- Validate Forgejo support for conditional writes, logs, reviews and reruns. If safe editing is unsupported, explain why and link to Forgejo. Reconcile uncertain writes by stable identity before retrying. Keep merge decisions in Delivery.
- Bind handoff previews to both threads, their repository generation, base revision, selected files and content. Recheck the reviewed state at application time. Preserve source files, indexes and unrelated target edits. Report any recovery action needed if the patch and audit record disagree.
- Link findings to the proposed Context draft and its source revision. Keep drafts, reports and analysis separate from publication and acceptance. Require an author-owned preview before sharing a report. Retain isolated rendering and paged text.
- Rehearse the database upgrade with pre-existing threads, parked calls and Schedules. Restore PostgreSQL, execution journals, Git revisions and artifact storage together. Document how to pause workers, reconcile outstanding writes and resume or roll back safely.

## Testing Decisions

- Use the shared Workbench flow as the primary test boundary. Drive two authenticated participants through the existing browser and API suites. Assert visible outcomes, authorization, persisted effects and recovery after reopening. Avoid assertions about helper calls, query order or component structure.
- Extend the existing Workbench command approval and runner acceptance scenarios. Race two responses, revoke access, retry after expiry and interrupt delivery. Use a unique synthetic value. Verify one consumption and zero occurrences in every retained output. Exercise denial when the runner is unavailable.
- Extend Story Browser check and Workbench navigation scenarios on desktop and narrow screens in both themes. Reproduce a defect, capture it, change the revision, verify the old session closes and capture the fix. Confirm exploration creates no Browser check. Confirm a separate approved attempt retains its evidence.
- Extend Pi Durable recovery and worker integration scenarios. Deliver an event before parking, twice, during restart and after cancellation. Lose the journal deliberately on a disposable copy. Verify a clear recovery error, then restore and verify a single result.
- Use two disposable Forgejo repositories with the same pull request number. Exercise create, edit, comment, close, reopen, push and rerun. Drop responses after successful writes, change the head mid-wait and test a host without strong revision tags. Verify actual remote counts and revisions.
- Extend Schedule and Git handoff tests with concurrent requests, daylight saving transitions, source and target edits, ignored files, credentials, audit failure and undo. Verify the resulting files and Run history.
- Recheck report isolation, private attachment forwarding, revoked access, draft conflicts and stale findings through the web and scoped ACP surfaces. Confirm an external MCP caller cannot discover or invoke restricted tools.
- Run the repository checks, database integration, affected browser flows, runner isolation and signed-command acceptance on the release revision. Record the environment, revision, results and any skipped checks. Require an independent security review and a successful staging restore before production approval.

## Out of Scope

- Automatic merges, publication of Context drafts or acceptance of Stories by an agent.
- A general-purpose secret store, unrestricted browsing, production accounts in previews or a fallback runner without isolation.
- New forge providers, a replacement agent runtime or direct ACP access to execution journals.

## Further Notes

The current implementation supports configured secrets for eligible analysis commands and confirmed screenshot steps for Story criteria. Neither proves the private response path or interactive exploration. Treat both as unfinished. A passing local suite is evidence for the tested revision only. Record unavailable infrastructure as a release blocker.
