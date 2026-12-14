---
name: implement-spec
description: "Implement the result of /to-spec and /to-tickets in code."
disable-model-invocation: true
---

You have been provided a spec. This spec should have tickets associated with it, describing how to implement the spec.

The issue tracker should have been provided to you. If not, tell the user to run `/setup-matt-pocock-skills`.

Implement the approved active tickets on one **integration branch**. The spec supplies context. Exclude deferred proposals until a maintainer promotes them.

The **frontier** contains tickets whose dependencies are complete. It can be empty while work remains open.

Start every subagent with a fresh context window.

Communication to and from subagents should be sparse. Communicate primarily through **context pointers**: to the spec, tickets, research notes, and previous commits. Don't duplicate information already available via pointers.

**Implementer subagents** should be run in the background where possible for maximum concurrency.

## Steps

1. Read the spec and tickets to understand the task graph. For local tickets, run `pnpm tickets:check <feature-slug>` before dispatch and after each merge. Check the listed prerequisites before assigning work. If access, infrastructure or a human decision is missing, report the blocker and continue with independent tickets. Leave blocked tickets open.

2. (optional) Use an **exploration subagent** to conduct any exploration required by the tickets - relevant codebase files or external documentation. Ensure the exploration subagent can save files - it should save its markdown notes in a directory outside the repo, accessible by all future subagents. This lets **implementer subagents** focus on implementation rather than exploration.

3. Resume the existing integration branch or create one for a new effort. Check its tracker state against merged work and outstanding assignments before dispatch. Get explicit approval for each external action, including PR creation, comments, reviews and merges.

4. Use a fresh **implementer subagent** for each ticket, each in its own worktree on its own branch. Each implementer subagent:
   - verifies that the integration tip is an ancestor of its worktree HEAD before starting. On a mismatch, stop and report it. Preserve existing work and start from the correct tip in a fresh worktree. Verify the base again before TDD;
   - calls the Skill tool with `tdd` to build the ticket;
   - merges the integration branch tip into its own branch before reporting done

5. Once an **implementer subagent** completes, use a **merger subagent** for the approved integration merge. Mark the ticket complete on the integration branch only after verifying all acceptance criteria. Simulations cannot replace live evidence. Never assign or close `ready-for-human` tickets automatically.

6. Dispatch independent, unassigned agent tickets with verified prerequisites. When no work is running or executable and tickets remain open, stop. Report the integration branch, pending human decisions and missing evidence or access needed to resume.

7. Once all tickets are complete, call the Skill tool with `code-review` on the integration branch. Fix all issues raised by the code review in a single fresh **implementer subagent**.

8. Report the review and integration branch in chat. Ask before posting a review or changing a PR's state.

9. Remove clean implementer worktrees only after verifying their work is on the integration branch.
