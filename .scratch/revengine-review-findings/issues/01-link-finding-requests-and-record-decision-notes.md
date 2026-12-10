# 01: Link a finding to its Workbench request and record decision notes

**Status:** ready-for-agent

**What to build:** A reviewer can send an editable request from a finding, reopen the exact attributed Workbench message from that finding, and record the reason for a decision. See the [review findings spec](../spec.md).

## Current behavior

[Delivery's finding action](../../../apps/web/src/platform-views.tsx#L2930) opens a prefilled Workbench composer for an active linked thread or copies the finding. It passes draft text without a finding ID. The [Delivery decision controls](../../../apps/web/src/platform-views.tsx#L3094) submit without a note, and the [API contract](../../../packages/contracts/src/index.ts#L2104) accepts an omitted note.

## Acceptance criteria

- [ ] In Workbench, use the current applicable thread. In Delivery, offer the matching thread, a choice among eligible threads, or a new thread when no match exists. Support application and context review findings. Editing the request preserves its finding reference. Opening or cancelling the composer leaves the finding unchanged.
- [ ] On send, check workspace and thread permissions, the repository and review request identity, the current head, and the finding's current decision. A moved head or concurrent resolution returns a conflict. Persist the link to the attributed message and return that same message after an interrupted send is retried.
- [ ] From the finding, open the exact sent message after reload or reconnect if the viewer still has access to the thread. From the message, open the finding at its reviewed revision. A failed send, failed agent run, or empty change leaves the finding open.
- [ ] Require a nonblank reason for dismissal and a short note when closing against a recheck verdict. Enforce both requirements on the server and prompt for them in Delivery and Workbench. Keep the note, actor, time, and inspected revision in decision history. Detect stale decisions and show the current decision in both views. Decisions do not approve a merge or publish context.
- [ ] Exercise the handoff and decisions through the normal HTTP and browser entry points. Cover a stale head, a second reviewer resolving first, a lost send response, revoked transcript access, and two repositories with the same request number. Verify that closing a context finding leaves the authoritative revision unchanged.
