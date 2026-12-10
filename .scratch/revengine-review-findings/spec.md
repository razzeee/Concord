# Manage Concord review findings

Status: ready-for-agent

## Implementation status

- [PR #94](https://github.com/razzeee/Concord/pull/94) shipped reviews of pinned application and context changes, independent verifier passes, checked diff anchors, reviewer-initiated rechecks, and AgentsView records. Its verification used real GitLab merge requests and disposable Forgejo pull requests with deterministic model responses.
- [PR #155](https://github.com/razzeee/Concord/pull/155) shipped review history scoped to the pull request and repository version. Earlier open findings stay visible when a later review reports none, and saved history remains available for pinned requests during forge outages.
- [Issue #01](issues/01-link-finding-requests-and-record-decision-notes.md) tracks the remaining Workbench handoff and decision notes. The end-to-end acceptance flow below stays open until those steps can be verified.

## Problem Statement

A reviewer needs to know what a proposed change gets wrong, which revision contains the problem and whether the next change fixes it. Concord can display findings and prepare a Workbench request, but the reviewer cannot reliably follow a finding through the sent message, updated diff and final decision. A later review can mark an earlier finding fixed simply because it did not report it again.

This affects changes to product knowledge as well as application code. A reviewer should be able to question a removed acceptance criterion in a GitLab merge request without copying the passage into a conversation or leaving Concord to track the answer.

## Solution

Run Concord's Pi Durable reviewer against pinned commits in the workspace's application or context repository. Show its comments beside the reviewed lines in Concord. Let a reviewer send one finding to a Workbench thread, inspect the resulting change, request a recheck and record a decision. Show the reviewer's automated assessment and the person's decision separately. GitLab merge requests are a release requirement. Preserve the same workflow for Forgejo pull requests.

## User Stories

1. As a reviewer, I want to review the connected repository's merge request so that I can inspect the actual proposed change in Concord.
2. As a product contributor, I want to see a comment beside the changed passage in the context repository so that I know which acceptance criterion or requirement is in question.
3. As an engineer, I want comments anchored to the reviewed commit so that I can still read the original code after a line moves or disappears.
4. As a reviewer, I want the review to use pinned product context and workspace review instructions so that it can identify code that passes its tests but violates a published requirement.
5. As a reviewer, I want to know which required input is unavailable so that I can retry the same review without silently reviewing different evidence.
6. As a reviewer, I want to inspect a finding's explanation, verifier votes and suggested replacement when available so that I can judge what to ask the engineer to change.
7. As a reviewer, I want to edit or cancel a fix request before sending it so that I can ask a question without committing anyone to a proposed remedy.
8. As an engineer, I want a fix request in the appropriate Workbench thread so that I can inspect the cited revision and respond in the conversation where I do the work.
9. As a teammate, I want to open the existing request from the finding so that I can see who asked for what without duplicating their work.
10. As a reviewer, I want to inspect the updated diff and check results so that I can distinguish a proposed fix from a verified change.
11. As a reviewer, I want to choose when to recheck a pushed commit so that I can wait until the engineer has pushed the relevant code and tests.
12. As a reviewer, I want the recheck's reason alongside its verdict so that I can see which part of the original concern remains.
13. As a reviewer, I want to keep, dismiss, fix or reopen a finding independently of the engine's verdict so that the team can record its judgment and inspect any disagreement.
14. As a teammate, I want earlier open findings to remain visible after a newer review so that silence in the latest report does not erase outstanding work.
15. As a workspace member, I want the same decision in Delivery and Workbench after a reload or reconnect so that I can trust what another reviewer has already done.
16. As a story owner, I want finding decisions kept separate from publication so that closing a comment cannot change the authoritative revision.
17. As a workspace operator, I want to find each Concord-triggered review and recheck in AgentsView, even when nobody opens Workbench, so that I can inspect the reviewer's work, failures and model usage.

## Implementation Decisions

- [Keep the Concord reviewer on Pi Durable](../../docs/adr/0002-keep-code-review-on-pi-durable.md). Preserve human and agent review modes. Treat the first pass's findings as candidates. A separate verifier pass evaluates candidates against the pinned evidence and can reject a candidate or report insufficient evidence. Count only observed verifier responses; the finding author's claimed vote count is not verification. Existing story draft AI review stays unchanged.
- Make the review run itself visible in the workspace's configured AgentsView. Record its identity before starting the first pass. Link it to the Concord review, repository and inspected revisions. Expose sanitized conversations by pass, the models used, available usage and the terminal outcome. Keep a later Workbench fix conversation separate. Preserve failed or interrupted runs with the evidence captured so far; label missing transcript or usage data. Make synchronization retryable without duplicating runs.
- Resolve each review by workspace, repository connection and provider request identity. Capture the request URL, base and head commits, engine revision, mode and model configuration. Equal merge request numbers in two repositories must never share findings, decisions or threads.
- Concord prepares a read-only checkout of the selected revisions. Do not execute code from the proposed change. Keep Git provider credentials outside the reviewer process. Use only a model profile authorized for the user and workspace.
- Record the revisions or versions of applicable authoritative product context, design briefs and review instructions. Use the authoritative base when reviewing a context proposal. Pass prior decisions only for this request. Distinguish absent optional evidence from required inputs that cannot be read. Fail the latter run visibly and retry against its original inputs.
- Check cited paths and line ranges against the reviewed revision before placing inline comments. Show a finding without an inline anchor if its location cannot be verified. Persist location, severity, kind, title, explanation, actual verifier votes and optional replacement with its line range. Missing optional data stays unknown. Preserve historical reviews without attributing independent verifier votes to them.
- Retain the original finding and revision even when the branch advances. Offer the reviewed passage or code if an inline anchor no longer applies. Show new findings separately from earlier open findings. Link repeats only when the review explicitly identifies the earlier finding.
- Extend the existing editable “Ask agent” request. Workbench uses the current applicable thread. Delivery uses a matching thread, offers a choice among eligible matches, or lets the reviewer start one when none matches. Editing text cannot remove the underlying finding reference. Opening or cancelling the composer leaves the finding unchanged.
- On send, revalidate workspace access, thread permissions, request identity, head commit and current finding decision. Show a conflict if another person resolved the finding or the head moved. Link the attributed message back to the finding. Retrying an interrupted send must return the same message. A failed check, agent failure or empty change leaves the finding open.
- After a push, offer a reviewer-initiated recheck of the original finding against the new commit. Show the target commit before starting. Store the reason and verdict (fixed, partly fixed or still open) against the inspected commit, even if a newer commit arrives during the run. Explain ineligibility or failure and offer a full review. Neither a recheck nor absence from a later review closes a new finding.
- Enforce decisions on the server. A person with decision permission, including the engineer who wrote the fix, can mark fixed, dismiss with a reason or reopen. Require a short note to close against a recheck verdict. Preserve who decided, when, the inspected revision and the decision history. Detect concurrent changes and update both views. A finding decision grants neither merge approval nor publication.

## Testing Decisions

- Use the reviewer's workflow as the primary acceptance test. Start in Concord with a real GitLab merge request, run the Concord reviewer, inspect an anchored finding, send an edited request, push a fix, request a recheck and record a human decision. Verify persisted evidence and revision identity rather than exact model wording. Provider authentication and repository listing alone do not qualify.
- Run that test for both application code and a proposed context change. Use the same merge request number in different repositories to catch cross-repository matches. Verify that closing the context finding leaves the authoritative revision unchanged. Exercise the same workflow on the disposable Forgejo acceptance stack.
- Use two authenticated browser sessions, one in Delivery and one in Workbench. Verify live decisions, reopen, reload, stale submissions, reconnect without duplicate messages, and navigation to a finding on its original revision. Build on the existing integrated findings browser scenarios; mocked browser responses alone cannot prove persistence or reviewer execution.
- Before sending any Workbench message, open the real review in AgentsView and inspect a review pass and its verifier for a run that used both. Verify that a recheck and an interrupted run are independently discoverable, that a sync retry does not duplicate them, and that credentials and other workspaces' data never appear. A Workbench transcript containing only a summary of the external run does not pass.
- Use deterministic review outputs at the engine boundary for cases that a live model cannot reliably produce on demand: partial fixes, absent optional fields, explicit repeats, disagreement with a human, and a newer full review that omits an open finding. Exercise the normal server entry points against persisted data for permission failures, concurrent decisions, missing inputs, unsupported profiles, retry and historical reviews.

## Out of Scope

- Importing human-authored GitLab discussions, mirroring Concord comments to GitLab or synchronizing thread resolution across products.
- Automatic fixes, bulk requests, automatic rechecks on every push, and automatic merge or publication.
- Adding a RevEngine runtime or third-party review extension, replacing Workbench's agent runtime or redesigning story draft AI review.

## Further Notes

The context repository has two distinct roles: it supplies authoritative evidence for reviews, and its own proposed changes are review targets. Supporting the first role alone does not satisfy this spec.
