# 10: Structured questions

**What to build:** Let an initiating participant authorize the parent agent to answer a bounded factual Structured question for one child.

**Blocked by:** 07: Revocation check

**Status:** completed

- [x] Keep questions human-only by default. Require cited participant evidence. Leave insufficient evidence, private input, permissions, acceptance, publication and merge decisions for eligible people.
- [x] Record the parent agent, initiating participant and source separately. Show the first authorized answer to all participants.
- [x] Race two answers in a shared thread. Restore the parked call and answer from the execution journal. Report a missing journal as a blocker.

## Comments

Only the package manager and the operating system that reproduced the problem qualify. The initiator must authorize each reuse of their cited answer for that child.

Targeted PostgreSQL and parked-question runtime tests passed. A missing journal blocked recovery. Restoring it recovered the pending question. After competing responses, both participants saw one winner. Four controlled browser checks verified keyboard authorization, parent and initiator attribution, and the source link on desktop and narrow screens in light and dark modes.
