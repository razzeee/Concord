# 30: Integrate AgentsView for agent session intelligence and behavior improvement

**What to build:** Integrate AgentsView (`agentsview.io`) with Concord so authorized workspace members can search, score, and analyze historical Pi Durable agent sessions—tracking token/cost usage, tool effectiveness, command approval/denial patterns, and Git/RevEngine outcomes—to systematically improve agent behavior, prompts, and project rules.

**Blocked by:** 16: Run Pi Durable against pinned repositories; 27: Configure workspace bot and user-specific AI agents; 28: Build live multi-session agent workbench view.

**Status:** needs-triage

## Acceptance criteria

- [ ] Concord exports sanitized, workspace-scoped Pi Durable session archives (transcripts, tool calls/results, token/cost metrics, agent profile `workspace_bot` vs. `user_agent`, command review outcomes, RevEngine summaries, and Git/PR outcomes) in an AgentsView-compatible format.
- [ ] A workspace-scoped AgentsView surface (integrated view or authenticated self-hosted service link) provides full-text transcript search, cost/token and active-time analytics, and Git outcome totals filtered by workspace, agent profile, model, and date range.
- [ ] Tool-effectiveness analysis highlights repeated tool failures, retries, and wasted turns with direct citations back to the corresponding Concord session and tool-call records.
- [ ] Every AgentsView view and export enforces Concord workspace RBAC and isolation; users cannot search or view transcripts from workspaces they do not belong to.
- [ ] Exported transcripts and analytics redact API keys, repository credentials, session cookies, and private user-agent secrets before persistence or indexing.
- [ ] Automated tests cover archive serialization, secret redaction, cross-workspace isolation, RBAC enforcement, and metric/citation accuracy against fixture sessions.
