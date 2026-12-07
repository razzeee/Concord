# 29: Integrate RevEngine code review and inline comment display

**Status:** wontfix

The [decision to keep code review on Pi Durable](../../../docs/adr/0002-keep-code-review-on-pi-durable.md) supersedes this proposal.

**What to build:** Integrate `laude-institute/rev-engine` into Concord as a read-only automated code reviewer for agent worktrees/branches and Forgejo pull requests, persist its structured findings and maintainer decisions in PostgreSQL, and display its merge advice and line-anchored comments in the Live Agent Workbench diff inspector and PR/delivery views.

**Blocked by:** 16: Run Pi Durable against pinned repositories; 27: Configure workspace bot and user-specific AI agents; 28: Build live multi-session agent workbench view.

## Acceptance criteria

- [ ] A workspace can trigger RevEngine on a pinned branch/worktree diff or Forgejo pull request in either `human` mode (ranked inline findings + merge advice) or `agent` mode (verifier-confirmed findings list for an agent).
- [ ] RevEngine runs strictly read-only against pinned base and head commits (never executing PR code), reading project rules and canonical context from the base commit so a PR cannot alter its own review rules.
- [ ] RevEngine runs use workspace bot or user-specific model credentials without exposing Forgejo or repository write tokens to the model review step.
- [ ] Structured outputs—merge advice, summary, severity, verifier confirmation count, file path, line range, and explanation—are persisted in PostgreSQL bound to the exact workspace, PR/session, and base/head SHAs.
- [ ] The **Live Agent Workbench** diff inspector renders RevEngine comments inline on the matching file/line ranges alongside a merge-advice summary banner and severity filter, with an action for authorized users to send unresolved findings to the Pi Durable session as a follow-up turn.
- [ ] PR / delivery views (and linked story delivery evidence) show the latest RevEngine merge advice, open finding count, and full comment thread, with optional mirroring of `human`-mode reviews to Forgejo PR comments.
- [ ] Maintainers can mark findings `fixed` or `dismissed` with an optional note; subsequent RevEngine runs receive prior decisions and avoid repeating already-decided findings unless HEAD still reproduces the issue.
- [ ] Automated tests cover read-only execution, finding persistence, inline diff comment rendering, maintainer decision carryover, RBAC enforcement, and stale-head marking when a PR advances.
