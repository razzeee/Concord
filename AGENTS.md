## Agent skills

### Issue tracker

Issues are local Markdown files under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Triage uses the canonical `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, and `wontfix` status strings. See `docs/agents/triage-labels.md`.

### Domain docs

Domain documentation uses a multi-context layout. See `docs/agents/domain.md`.

### pstack model configuration

Per-role model choices for pstack skills (`poteto-mode`, `arena`, `swarm`, `interrogate`, etc.) live in `.agents/pstack-models.md` (mirrored to `~/.cursor/rules/pstack-models.mdc`). Default to LiteLLM (`litellm/claude-opus-us#high`, `litellm/gpt-6.2-sol-us#high`).
