# 28: Build live multi-session agent workbench view

**What to build:** Add a live workbench view in `apps/web` where workspace members can watch AI agents working in flight—switching between active and recent sessions, following streamed conversation turns, tool calls, and command output in real time, inspecting live diffs and pinned evidence, and handling inline approvals, steering, cancellation, or retries.

**Blocked by:** 16: Run Pi Durable against pinned repositories; 27: Configure workspace bot and user-specific AI agents.

**Status:** needs-triage

## Acceptance criteria

- [ ] The workspace **Sessions** view provides a live workbench with a session rail/sidebar showing all in-flight and recent sessions, filterable by status (`queued`, `running`, `waiting_for_approval`, `completed`, `failed`, `cancelled`) and agent class (`workspace_bot` vs. `user_agent`).
- [ ] Selecting a session streams ordered events over SSE with `Last-Event-ID` replay, rendering conversation turns, tool calls/results, command status, progress updates, and findings in real time without losing history on page reload or reconnect.
- [ ] Waiting command requests render inline review cards with approve/deny actions and notes for authorized second-user reviewers; controls are hidden/forbidden for the requesting user and roles without `reviews.manage`.
- [ ] An inspector panel shows pinned context/code revisions, changed files and diffs (when available), stdout/stderr artifact previews, evidence links, and links to any created drafts or Forgejo pull requests.
- [ ] Authorized users can cancel, retry, or steer an active Pi Durable session directly from the workbench, with every control action audited and enforced server-side.
- [ ] The workbench degrades cleanly on narrow/mobile viewports without horizontal overflow and preserves selected session and filters across reload.
- [ ] Playwright desktop and narrow-screen tests cover multi-session switching, live SSE updates and reload replay, inline second-user approval/denial, hidden controls for unauthorized roles, and cancellation/retry states.
