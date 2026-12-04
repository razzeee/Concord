# 05: GitLab Story import

**What to build:** Extend Story import to support bulk-importing all issues from GitLab (.com and Self-Managed) projects into Concord's canonical context with keyset/offset pagination, Epic-to-Feature parenting, and Milestone metadata preservation.

**Blocked by:** 03: GitHub Story import into canonical context

**Status:** ready-for-agent

- [ ] Users can select **GitLab** (base URL defaulting to `https://gitlab.com`, project ID or path, and one-time PAT sent via `PRIVATE-TOKEN`) in the Import Stories form.
- [ ] The GitLab adapter fetches `GET /projects/:id/issues?per_page=100` (including both `opened` and `closed`), prefers keyset pagination (`pagination=keyset&order_by=id&sort=asc`) with automatic fallback to offset pagination (`Link` `rel="next"` / `x-next-page`) for older self-hosted instances, and handles large collections where `x-total` is omitted.
- [ ] Referenced GitLab Epics (`issue.epic`) are mapped to **Features**, issues are mapped to **Stories** with `part-of` to their Epic Feature when present (or left unlinked), Milestones are stored as `external_milestone` frontmatter metadata rather than Features, and GLFM descriptions are normalized to valid Concord Story Markdown.
- [ ] Enforces the shared HTTPS-only/no-redirect SSRF policy, bounded `Retry-After` / `RateLimit-*` backoff, 5,000-issue cap, cooperative cancellation between pages, and strict credential redaction/wiping.
- [ ] Covered by offline Vitest fixture tests (keyset pagination, offset fallback, Epic/Milestone mapping, GLFM normalization, rate limits) and DB-backed integration tests.
