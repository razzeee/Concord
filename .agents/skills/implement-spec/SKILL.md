---
name: implement-spec
description: "Implement the result of /to-spec and /to-tickets in code."
disable-model-invocation: true
---

You have been provided a spec. This spec should have tickets associated with it, describing how to implement the spec.

The issue tracker should have been provided to you. If not, tell the user to run `/setup-matt-pocock-skills`.

Implement the approved active tickets on one **integration branch**. The spec supplies context. Exclude deferred proposals until a maintainer promotes them.

The **frontier** contains tickets whose dependencies are complete. It can be empty while work remains open.

Delegate all hands-on work, including debugging, to subagents, each started with a fresh context window.

Communication to and from subagents should be sparse. Communicate primarily through **context pointers**: to the spec, tickets, research notes, and previous commits. Don't duplicate information already available via pointers.

**Implementer subagents** should be run in the background where possible for maximum concurrency.

## Steps

1. Read the spec and tickets to understand the task graph. For local tickets, run `pnpm tickets:check <feature-slug>` before dispatch and after each merge. Check the listed prerequisites before assigning work. If access, infrastructure or a human decision is missing, report the blocker and continue with independent tickets. Leave blocked tickets open. Track pending qualification separately from work that blocks implementation. If a checklist mixes the two, ask the maintainer to confirm the split.

2. (optional) Use an **exploration subagent** to conduct any exploration required by the tickets - relevant codebase files or external documentation. Ensure the exploration subagent can save files - it should save its markdown notes in a directory outside the repo, accessible by all future subagents. This lets **implementer subagents** focus on implementation rather than exploration.

3. Resume the existing integration branch or create one for a new effort. Check its tracker state against merged work and outstanding assignments before dispatch. Get explicit approval for each external action, including PR creation, comments, reviews and merges.

4. Use a fresh **implementer subagent** for each ticket, each in its own worktree on its own branch. Each implementer subagent:
   - confirms its worktree is based on the integration branch before starting and reports any mismatch;
   - calls the Skill tool with `tdd` to build the ticket;
   - merges the integration branch tip into its own branch before reporting done;
   - returns a [completion report](REPORT.md) for a local ticket, even if work stopped early.

5. Once an **implementer subagent** completes, use a **merger subagent** for the approved integration merge. Mark the ticket complete on the integration branch only after verifying all acceptance criteria. Simulations cannot replace live evidence. Never assign or close `ready-for-human` tickets automatically.
   - Validate the implementer's [report](REPORT.md) in its worktree before merging. Give the merger the current integration SHA and the verified implementation SHA.
   - Assign final migration numbers in merge order. Preserve existing journal entries and SQL. Give new entries consecutive indices and timestamps later than the integration tip. Run `pnpm migrations:check <pre-merge-sha>` against the combined tree. For migration changes add `--upgrade` with `TEST_DATABASE_URL` pointing to disposable local PostgreSQL with permission to create databases. Verify populated upgrades separately.
   - Validate the merger's report in the integration worktree before dispatching dependent tickets. Check that the implementation commit is an ancestor of the result.

6. Dispatch independent, unassigned agent tickets with verified prerequisites. When no work is running or executable and tickets remain open, stop. Report the integration branch, pending human decisions and missing evidence or access needed to resume.

7. Once all tickets are complete, call the Skill tool with `code-review` on the integration branch. Fix all issues raised by the code review in a single fresh **implementer subagent**.

8. Report the review and integration branch in chat. Ask before updating a draft PR's body, posting a review or changing a PR's state. Keep the closing references when updating the body.

9. Remove clean implementer worktrees only after verifying their work is on the integration branch.
