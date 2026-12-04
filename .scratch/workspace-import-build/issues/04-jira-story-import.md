# 04: Jira Cloud & Data Center Story import

**What to build:** Extend Story import to support bulk-importing all issues from Jira Cloud (REST API v3) and Jira Data Center / Server (REST API v2) projects into Concord's canonical context with deterministic ADF and Wiki Markup conversion, Epic-to-Feature parenting, and subtask folding.

**Blocked by:** 03: GitHub Story import into canonical context

**Status:** ready-for-agent

- [ ] Users can select **Jira Cloud** (Atlassian site URL, project key, account email + API token via HTTP Basic) or **Jira Data Center / Server** (self-hosted base URL, project key, PAT via `Authorization: Bearer`) in the Import Stories form.
- [ ] The Jira Cloud adapter queries `POST /rest/api/3/search/jql` with bounded JQL, explicit `fields`, cursor pagination (`nextPageToken` + `isLast`), unified `fields.parent` hierarchy, and converts Atlassian Document Format (ADF) JSON descriptions to normalized Markdown (demoting `#`/`##` headings to `###`+, closing fences, preserving absolute links).
- [ ] The Jira Data Center adapter queries `POST /rest/api/2/search` with offset pagination (`startAt`, `maxResults`, `total`), discovers the dynamic `com.pyxis.greenhopper.jira:gh-epic-link` custom field via `GET /rest/api/2/field` for Epic links, and converts Jira Wiki Markup descriptions to normalized Markdown.
- [ ] Both Jira adapters map Epics (`hierarchyLevel === 1` / `Epic`) → **Features**, standard issues → **Stories** with `part-of` to their Epic Feature when present, and subtasks (`subtask === true` / `hierarchyLevel === -1`) folded as a checklist/sub-section into their parent Story (or imported as Stories linked to the parent's Epic if orphaned), with canonical `${baseUrl}/browse/${key}` URLs and conservative **Artifact status** mapping from `statusCategory.key` (`new`/`indeterminate` → `proposed`, `done` → `archived`).
- [ ] Both adapters enforce the shared HTTPS-only/no-redirect SSRF policy, bounded `Retry-After` / `X-RateLimit-*` backoff, 5,000-issue cap, cooperative cancellation between pages, and strict credential redaction/wiping.
- [ ] Covered by offline Vitest fixture tests (Jira Cloud v3 + Jira DC v2 pagination, dynamic Epic Link discovery, ADF JSON & Wiki Markup conversion, subtask folding, rate limits) and DB-backed integration tests.
