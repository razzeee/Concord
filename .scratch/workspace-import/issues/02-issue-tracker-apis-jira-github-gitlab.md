# 02: Jira, GitHub, and GitLab issue APIs

Type: research
Status: resolved

## Question

What are the exact primary-source API contracts needed to bulk-import all issues from a Jira project, GitHub repository, or GitLab project across both cloud and self-hosted instances?

Specifically, investigate against official first-party documentation:

1. **Authentication & base URLs**:
   - Jira Cloud (REST API v3, Basic auth with email + API token, Atlassian domain URL) vs. Jira Data Center / Server (REST API v2, Bearer PAT, self-hosted base URL).
   - GitHub.com + GitHub Enterprise Server (REST API / GraphQL, Bearer PAT, `/api/v3` base URL).
   - GitLab.com + self-hosted GitLab (REST API v4, `PRIVATE-TOKEN` or Bearer PAT, `/api/v4` base URL).
2. **Bulk listing & pagination**: Exact endpoints, pagination mechanisms (cursor / `nextPageToken` / `Link` header / `X-Next-Page`), page size limits, and rate-limit headers (`Retry-After`, `X-RateLimit-*`) for each platform. Note any recent deprecations (e.g., Jira Cloud `/rest/api/3/search` → `/rest/api/3/search/jql`).
3. **Issue & hierarchy fields**: Exact fields for title, body/description (and markup format: Jira ADF vs. wiki markup vs. GitHub/GitLab Markdown), status/state, issue type, labels, parent/epic relationships (Jira `parent` / Epic link, GitHub sub-issues / milestones / issue types, GitLab epics / milestones), assignees/reporters, canonical web URL, and updated/created timestamps.
4. **How Concord's canonical context schema (`packages/context`) represents Stories and Features**: Frontmatter fields, body format, IDs, `part_of` relationships, and `status` values, so we know the exact target shape.

## Answer

Full cited findings: [docs/research/2026-12-04-issue-tracker-apis-jira-github-gitlab.md](../../../docs/research/2026-12-04-issue-tracker-apis-jira-github-gitlab.md).

Key takeaways for designing the bulk issue-tracker importer:

1. **Auth & base URLs**:
   - **Jira Cloud (v3)**: `https://<site>.atlassian.net/rest/api/3`, HTTP Basic (`email:api_token`).
   - **Jira Data Center / Server (v2)**: `https://<host>[/<context>]/rest/api/2`, `Authorization: Bearer <PAT>` (Jira 8.14+).
   - **GitHub (.com / GHES)**: `https://api.github.com` or `http(s)://<host>/api/v3`, `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28` (or `2026-03-10`).
   - **GitLab (.com / Self-Managed)**: `https://<host>/api/v4`, `PRIVATE-TOKEN: <token>` (or `Authorization: Bearer <token>`).
2. **Bulk listing, pagination & gotchas**:
   - **Jira Cloud**: `/rest/api/3/search` was removed (`CHANGE-2046`); use `POST /rest/api/3/search/jql` with cursor pagination (`nextPageToken` + `isLast`). **Always pass `fields` explicitly** (defaults to `["id"]` only); page size caps dynamically at ~100 with fields (5,000 IDs-only). Respect `Retry-After` / `X-RateLimit-*` / `RateLimit-Reason` on 429 (API token traffic uses burst limits, exempt from March 2026 app points quotas).
   - **Jira Data Center**: `POST /rest/api/2/search` with offset pagination (`startAt`, `maxResults`, `total`, capped by `jira.search.views.default.max`); per-node token-bucket rate-limit headers (`Retry-After`, `X-RateLimit-Limit/Remaining/Interval-Seconds/FillRate`).
   - **GitHub**: `GET /repos/{owner}/{repo}/issues?state=all&per_page=100` (defaults to `state=open`), following `Link` `rel="next"`. **Filter out pull requests** via `issue.pull_request !== undefined`. Primary limit 5,000 req/hr (`x-ratelimit-*`); serialize requests and honor `retry-after` for secondary limits.
   - **GitLab**: `GET /projects/:id/issues?per_page=100` (returns `opened` + `closed` by default). Prefer keyset pagination (`pagination=keyset&order_by=id&sort=asc`, added in GitLab 18.3) with fallback to offset pagination (`Link` / `x-next-page`; note `x-total`/`x-total-pages` are omitted above 10,000 records). Honor `Retry-After` and `RateLimit-*` headers on 429.
3. **Markup & hierarchy fields**:
   - **Body**: Jira Cloud v3 returns **ADF JSON** (`fields.description`), Jira DC v2 returns **Jira Wiki Markup**, GitHub returns **GFM Markdown** (`body`), GitLab returns **GLFM Markdown** (`description`).
   - **Parent / Epic**: Jira Cloud unifies Epic→Story and Story→Subtask in `fields.parent`; Jira DC uses `fields.parent` for subtasks and a dynamic `com.pyxis.greenhopper.jira:gh-epic-link` custom field (discovered via `GET /rest/api/2/field`) for epics; GitHub exposes `parent_issue_url`, `sub_issues_summary`, `/sub_issues`, `type` (Issue Type), and `milestone`; GitLab exposes `epic` (Premium/Ultimate; REST Epics deprecated in 17.0 in favor of Work Items GraphQL, still active in v4) and `milestone`.
   - **Canonical URL**: `${baseUrl}/browse/${key}` for Jira; `html_url` for GitHub; `web_url` for GitLab.
4. **Concord canonical context target shape (`packages/context`, `packages/contracts`)**:
   - Paths: `context/product/features/<id>.md` and `context/product/stories/<id>.md` (`id` matches `/^[a-z0-9]+(?:-[a-z0-9]+)*$/`).
   - Required frontmatter: `concord_version: 1`, `id`, `type`, `title`, `status` (`proposed | active | approved | deprecated | superseded | archived` — knowledge standing, not sprint status), non-empty `owners` (needs fallback for unassigned issues), `capabilities: [product]`, optional `relationships`. Unknown frontmatter keys are preserved in `artifact.properties`.
   - Hierarchy uses hyphenated **`part-of`** (not `part_of`), valid only on `story` → `feature` (at most one per story; unlinked stories are valid; invalid parent features fail child stories).
   - **Story bodies** must have exactly one non-empty `## Description` and one non-empty `## Acceptance criteria` H2 section (demote imported `#`/`##` headings to `###`+, close fenced code blocks, and keep external URLs absolute so `unresolved_link` does not trigger).
