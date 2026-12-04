# Issue Tracker APIs (Jira, GitHub, GitLab) & Concord Canonical Context Target Shape

Date: 2026-12-04
Research ticket: `.scratch/workspace-import/issues/02-issue-tracker-apis-jira-github-gitlab.md`

---

## Executive Summary

Bulk-importing issues across Jira (Cloud & Data Center/Server), GitHub (.com & Enterprise Server), and GitLab (.com & Self-Managed) into Concord canonical context requires handling four major cross-platform divergences:

1. **Auth & base URLs**: Jira Cloud v3 uses Basic auth (`email:api_token`) on `https://<site>.atlassian.net/rest/api/3`; Jira Data Center/Server v2 uses `Authorization: Bearer <PAT>` on `https://<host>[/<context>]/rest/api/2`; GitHub uses `Authorization: Bearer <token>` on `https://api.github.com` or `https://<host>/api/v3`; GitLab uses `PRIVATE-TOKEN: <token>` (or `Authorization: Bearer <token>`) on `https://<host>/api/v4`.
2. **Pagination & recent deprecations**: Jira Cloud **removed** `GET/POST /rest/api/3/search` (`CHANGE-2046`) and now requires `POST /rest/api/3/search/jql` with cursor pagination (`nextPageToken` + `isLast`) and explicit `fields` (defaults to `["id"]` only). GitHub's repository issues endpoint returns **both issues and pull requests** (filter by absence of `pull_request`) and defaults to `state=open` (must pass `state=all`). GitLab supports both offset pagination and keyset pagination (added to project issues in GitLab 18.3), and omits `x-total`/`x-total-pages` above 10,000 records.
3. **Markup & hierarchy**: GitHub and GitLab bodies are Markdown (GFM / GLFM); Jira Cloud v3 returns **Atlassian Document Format (ADF)** JSON while Jira Data Center v2 returns **Jira Wiki Markup**. Parent/epic links live in `fields.parent` (Jira Cloud), a dynamic `com.pyxis.greenhopper.jira:gh-epic-link` custom field (Jira Data Center), `parent_issue_url` / sub-issues endpoints + `milestone` (GitHub), and `epic` (Premium/Ultimate) + `milestone` (GitLab).
4. **Concord target schema**: Canonical Features (`context/product/features/<id>.md`) and Stories (`context/product/stories/<id>.md`) use YAML frontmatter with hyphenated **`part-of`** (not `part_of`), a non-empty `owners` array, `status` from Concord's knowledge-standing enum (`proposed`, `active`, `approved`, `deprecated`, `superseded`, `archived`), and—for Stories—strictly one `## Description` and one `## Acceptance criteria` H2 section (both non-empty).

---

## 1. Jira Cloud (REST API v3)

### Authentication & Base URL

- **Base URL (API token / Basic auth)**: `https://<site>.atlassian.net/rest/api/3/<resource>` ([Jira Cloud REST API v3 — Intro](https://developer.atlassian.com/cloud/jira/platform/rest/v3/intro/)).
  - For distributable OAuth 2.0 (3LO) apps, the base URL is `https://api.atlassian.com/ex/jira/<cloudId>/rest/api/3/<resource>` ([Jira Cloud REST API v3 — Intro](https://developer.atlassian.com/cloud/jira/platform/rest/v3/intro/)).
- **Authentication**: HTTP Basic authentication with an Atlassian account email and API token (`Authorization: Basic base64("<email>:<api_token>")`), authorized with the user's Jira permissions (requires _Browse Projects_ permission; issue-level security is respected) ([Basic auth for REST APIs](https://developer.atlassian.com/cloud/jira/platform/basic-auth-for-rest-apis/)). Password-based Basic auth and cookie auth were disabled in June 2019 ([Deprecation notice — Basic auth with passwords](https://developer.atlassian.com/cloud/jira/platform/deprecation-notice-basic-auth-and-cookie-based-auth)).
  - Note: Atlassian's security policy recommends Basic auth + API tokens for scripts, bots, and ad-hoc/self-hosted clients, while Marketplace/distributable cloud apps must use OAuth 2.0 (3LO) or Forge ([Basic auth for REST APIs](https://developer.atlassian.com/cloud/jira/platform/basic-auth-for-rest-apis/)).

### Bulk Listing, Pagination & Recent Deprecations

- **Critical deprecation (`CHANGE-2046` / RFC-61)**: `GET /rest/api/3/search` and `POST /rest/api/3/search` have been deprecated and removed on Jira Cloud (returning an error directing callers to `/rest/api/3/search/jql`) ([Jira Cloud REST API v3 — Issue search](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/), [RFC-61: Enhanced Search API](https://community.developer.atlassian.com/t/rfc-61-evolving-search-capabilities-addressing-scalability-with-a-new-enhanced-search-api/83027)).
- **Endpoint**: `POST /rest/api/3/search/jql` (preferred over `GET /rest/api/3/search/jql` to avoid query-string length limits) ([Issue search](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/)).
  - Use a bounded JQL query such as `project = "PROJ" ORDER BY created ASC` (Atlassian discourages unbounded JQL) ([RFC-61](https://community.developer.atlassian.com/t/rfc-61-evolving-search-capabilities-addressing-scalability-with-a-new-enhanced-search-api/83027)).
  - **Default `fields` gotcha**: `/rest/api/3/search/jql` returns **only `id` by default** (plus `key` when fields are requested). Callers must explicitly pass `fields` (e.g., `["summary","description","status","issuetype","labels","parent","assignee","reporter","created","updated"]` or `"*navigable"`) ([RFC-61](https://community.developer.atlassian.com/t/rfc-61-evolving-search-capabilities-addressing-scalability-with-a-new-enhanced-search-api/83027), [Work item picker — Best practices](https://developer.atlassian.com/platform/forge/work-item-picker-custom-field-in-jira)).
- **Pagination**: Cursor-based via `nextPageToken` and `isLast` (no `startAt` or `total`; use `POST /rest/api/3/search/approximate-count` if a count estimate is needed) ([Issue search](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/), [Search and Reconcile](https://developer.atlassian.com/cloud/jira/platform/search-and-reconcile/)).
  - First request omits `nextPageToken`; subsequent requests pass the previous response's `nextPageToken` until `isLast === true` or `nextPageToken` is absent. Tokens expire after **7 days** ([RFC-61](https://community.developer.atlassian.com/t/rfc-61-evolving-search-capabilities-addressing-scalability-with-a-new-enhanced-search-api/83027)).
  - **`maxResults`**: Maximum 5,000 when requesting `id`/`key` only, but dynamically capped (typically **100**) when requesting issue fields; the API may return fewer items than requested, so always loop on `nextPageToken` / `isLast` ([Jira Cloud Postman spec / Issue search](https://developer.atlassian.com/cloud/jira/software/jswcloud.postman.json), [Issue search](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/)).
  - Eventual consistency: `/search/jql` is eventually consistent; for read-after-write consistency up to 50 issue IDs can be passed in `reconcileIssues` ([Search and Reconcile](https://developer.atlassian.com/cloud/jira/platform/search-and-reconcile/)).

### Rate Limits

- Jira Cloud enforces three independent rate-limiting systems: per-hour points-based quota (enforced March 2, 2026 for Forge/Connect/3LO apps; **API token traffic is exempt from points-based quotas and remains governed by burst limits**), per-second burst limits, and per-issue write limits ([Rate limiting](https://developer.atlassian.com/cloud/jira/platform/rate-limiting/)).
- On HTTP `429 Too Many Requests` (and some `503` responses), respect:
  - `Retry-After` (seconds; preferred delay header)
  - `X-RateLimit-Reset` (ISO 8601 timestamp, fallback if `Retry-After` is absent)
  - `X-RateLimit-Limit`, `X-RateLimit-Remaining`
  - `RateLimit-Reason` (`jira-burst-based`, `jira-quota-global-based`, `jira-quota-tenant-based`, `jira-per-issue-on-write`)
  - Structured `RateLimit` / `RateLimit-Policy` headers (`r` remaining, `t` seconds until reset, `q` quota, `w` window) ([Build an app that respects rate limits](https://developer.atlassian.com/cloud/jira/platform/build-an-app-that-respects-rate-limits/)).

### Issue & Hierarchy Fields (v3)

- **Title**: `fields.summary` (`string`)
- **Body / description**: `fields.description` — **Atlassian Document Format (ADF)** JSON object (`{ version: 1, type: "doc", content: [...] }`, nullable) ([Jira Cloud REST API v3 — Intro](https://developer.atlassian.com/cloud/jira/platform/rest/v3/intro/), [Atlassian Document Format](https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/)). Passing `expand: "renderedFields"` also returns rendered HTML in `renderedFields.description`. (Alternatively, calling `/rest/api/2/search/jql` on Jira Cloud returns Jira Wiki Markup instead of ADF.)
- **Status**: `fields.status.name` (`string`) and `fields.status.statusCategory.key` (`"new"` | `"indeterminate"` | `"done"`) ([Jira expressions types](https://developer.atlassian.com/cloud/jira/platform/jira-expressions-type-reference)).
- **Issue type**: `fields.issuetype.name` (`string`), `fields.issuetype.subtask` (`boolean`), `fields.issuetype.hierarchyLevel` (`1` = Epic, `0` = Story/Task/Bug, `-1` = Subtask) ([Get project issue type hierarchy](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-projects/), [Change notice — hierarchy levels](https://developer.atlassian.com/cloud/jira/platform/change-notice-removing-hierarchy-level-ids-from-team-managed-apis)).
- **Labels**: `fields.labels` (`string[]`).
- **Parent / Epic hierarchy**: Unified `fields.parent` (`{ id, key, fields: { summary, status, issuetype } }`) for both Epic→Story and Story→Subtask in both company-managed and team-managed projects. Legacy `Epic Link` and `Parent Link` custom fields were deprecated in Jira Cloud REST APIs ([Deprecation of Epic Link, Parent Link](https://community.developer.atlassian.com/t/deprecation-of-the-epic-link-parent-link-and-other-related-fields-in-rest-apis-and-webhooks/54048), [Edit issue](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues)).
- **Assignees / reporters**: `fields.assignee`, `fields.reporter` (`{ accountId, displayName, emailAddress? } | null`). `username`/`name` and `userKey`/`key` were removed in Jira Cloud for GDPR privacy; `emailAddress` may be hidden depending on user privacy settings ([User privacy API migration guide](https://developer.atlassian.com/cloud/jira/platform/deprecation-notice-user-privacy-api-migration-guide)).
- **Canonical web URL**: Not a top-level field (`issue.self` is the REST API URL); construct `https://<site>.atlassian.net/browse/${issue.key}`.
- **Timestamps**: `fields.created`, `fields.updated` (ISO 8601 strings).

---

## 2. Jira Data Center / Server (REST API v2)

### Authentication & Base URL

- **Base URL**: `https://<host>[:<port>][/<context>]/rest/api/2/<resource>` (or `/rest/api/latest/<resource>`, which resolves to `2`) ([About the Jira Server REST APIs](https://developer.atlassian.com/server/jira/platform/about-the-jira-server-rest-apis), [Jira Data Center REST API](https://developer.atlassian.com/server/jira/platform/rest/v10002/)).
- **Authentication**: Personal Access Token (PAT, supported in Jira Core/Software 8.14+ and JSM 4.15+) sent as a Bearer token: `Authorization: Bearer <PAT>` (no username required). OAuth 2.0 and HTTP Basic are also supported, with OAuth 2.0 and PAT recommended ([Using Personal Access Tokens](https://confluence.atlassian.com/enterprise/using-personal-access-tokens-1026032365.html), [Jira Data Center REST API](https://developer.atlassian.com/server/jira/platform/rest/v10002/)).

### Bulk Listing, Pagination & Rate Limits

- **Endpoint**: `POST /rest/api/2/search` (preferred for long JQL) or `GET /rest/api/2/search` ([Jira Server/DC Search API](https://developer.atlassian.com/server/jira-servicedesk/rest/v1103/api-group-search/), [Query issues example](https://developer.atlassian.com/server/jira/platform/jira-rest-api-example-query-issues-6291606)).
  - Default `fields` is `*navigable` (unlike Cloud `/search/jql`).
- **Pagination**: Offset-based via `startAt` (0-based integer) and `maxResults` (default 50; capped by instance property `jira.search.views.default.max`, typically 1000). Response returns `{ startAt, maxResults, total, issues: [...] }` ([Query issues example](https://developer.atlassian.com/server/jira/platform/jira-rest-api-example-query-issues-6291606), [Jira Server/DC Search API](https://developer.atlassian.com/server/jira-servicedesk/rest/v1103/api-group-search/)).
- **Rate limits**: Admin-configurable token-bucket rate limiting on Jira Data Center (applied **per cluster node, per user**). Every authenticated response when enabled includes:
  - `X-RateLimit-Limit` (bucket max tokens)
  - `X-RateLimit-Remaining` (tokens remaining)
  - `X-RateLimit-Interval-Seconds` (refill interval in seconds)
  - `X-RateLimit-FillRate` (tokens added per interval)
  - `Retry-After` (seconds to wait; `0` when tokens remain; non-zero on HTTP `429 Too Many Requests`) ([Improving instance stability with rate limiting — Jira DC 11.3](https://confluence.atlassian.com/adminjiraserver/improving-instance-stability-with-rate-limiting-983794911.html), [Adjusting your code for rate limiting](https://confluence.atlassian.com/adminjiraserver112/adjusting-your-code-for-rate-limiting-1688897806.html)).

### Issue & Hierarchy Fields (v2)

- Same core fields as Cloud (`fields.summary`, `fields.status`, `fields.issuetype`, `fields.labels`, `fields.assignee`, `fields.reporter`, `fields.created`, `fields.updated`), with four key differences:
  1. **Description markup**: `fields.description` is **Jira Wiki Markup** (`string | null`), not ADF (`expand: ["renderedFields"]` yields HTML in `renderedFields.description`).
  2. **Epic parenting**: Atlassian did **not** backport Cloud's `parent` unification for Epics to Server/Data Center ([Atlassian Staff confirmation on Epic Link deprecation](https://community.developer.atlassian.com/t/deprecation-of-the-epic-link-parent-link-and-other-related-fields-in-rest-apis-and-webhooks/54048)). On Data Center/Server, `fields.parent` links **subtasks → parent issue**, while **story/issue → epic** is stored in the dynamic Jira Software custom field whose schema is `"custom": "com.pyxis.greenhopper.jira:gh-epic-link"` (discover its `id`, e.g. `customfield_10014`, via `GET /rest/api/2/field`; its value on an issue is the Epic's key string, e.g. `"PROJ-1"`).
  3. **User objects**: Include `name` (username), `key`, `displayName`, and `emailAddress` rather than Cloud `accountId` ([Jira Data Center REST API](https://developer.atlassian.com/server/jira/platform/rest/v10002/)).
  4. **Canonical web URL**: Construct `${baseUrl}/browse/${issue.key}`.

---

## 3. GitHub (GitHub.com & GitHub Enterprise Server)

### Authentication & Base URL

- **Base URL**:
  - GitHub.com: `https://api.github.com` ([REST API endpoints for issues](https://docs.github.com/en/rest/issues/issues))
  - GitHub Enterprise Server (GHES): `http(s)://<HOSTNAME>/api/v3` ([GHES — Getting started with the REST API](https://docs.github.com/en/enterprise-server@3.22/rest/using-the-rest-api/getting-started-with-the-rest-api), [GHES — Authenticating to the REST API](https://docs.github.com/en/enterprise-server@3.21/rest/authentication/authenticating-to-the-rest-api))
- **Headers**:
  - `Authorization: Bearer <YOUR-TOKEN>`
  - `Accept: application/vnd.github+json` (returns raw Markdown in `body`; explicit media type `application/vnd.github.raw+json` is equivalent)
  - `X-GitHub-Api-Version: 2022-11-28` (or `2026-03-10`) ([REST API endpoints for issues](https://docs.github.com/en/rest/issues/issues), [GHES — Authenticating](https://docs.github.com/en/enterprise-server@3.21/rest/authentication/authenticating-to-the-rest-api?apiVersion=2026-03-10)).
- **Token permissions**: Fine-grained PAT requires repository `Issues` (read) and `Metadata` (read) (for `/issue-types`); classic PAT requires `repo` for private repositories ([Permissions for fine-grained PATs](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens), [REST API endpoints for issue types](https://docs.github.com/en/rest/repos/issue-types)).

### Bulk Listing, Pagination & Rate Limits

- **Endpoint**: `GET /repos/{owner}/{repo}/issues?state=all&per_page=100` ([REST API endpoints for issues](https://docs.github.com/en/rest/issues/issues)).
  - **Default `state` gotcha**: Omitting `state` returns **only `open` issues**; pass `state=all` for full import.
  - **Pull-request gotcha**: GitHub's REST API considers every pull request an issue, so `GET /repos/{owner}/{repo}/issues` returns **both issues and PRs**. Filter out PRs by checking `issue.pull_request !== undefined` ([REST API endpoints for issues](https://docs.github.com/en/rest/issues/issues)).
- **Pagination**: `per_page` defaults to `30`, max `100`. Follow the `rel="next"` URL in the response `Link` header until no `rel="next"` is present; do not manually construct pagination URLs ([Using pagination in the REST API](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api), [Best practices for using the REST API](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)).
- **Rate limits**:
  - **Primary**: 5,000 requests/hour for authenticated users (PAT / OAuth / GitHub App UAT); 60 requests/hour unauthenticated; 15,000 requests/hour for GitHub Enterprise Cloud app installations ([Rate limits for the REST API](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)).
  - **Headers**: `x-ratelimit-limit`, `x-ratelimit-remaining`, `x-ratelimit-used`, `x-ratelimit-reset` (UTC epoch seconds), `x-ratelimit-resource`.
  - **Secondary rate limits**: Triggered by excessive concurrency or rapid requests (returns HTTP `403` or `429`). Best practice: serialize requests; if `retry-after` is present wait that many seconds; if `x-ratelimit-remaining` is `0` wait until `x-ratelimit-reset`; otherwise back off ≥60s exponentially ([Best practices for using the REST API](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)).

### Issue & Hierarchy Fields

- **Title**: `title` (`string`)
- **Body**: `body` (`string | null`, GitHub Flavored Markdown)
- **Status / state**: `state` (`"open"` | `"closed"`) and `state_reason` (`"completed"` | `"not_planned"` | `"reopened"` | `"duplicate"` | `null`) ([REST API endpoints for issues](https://docs.github.com/en/rest/issues/issues)).
- **Issue type**: `type` (`{ id, node_id, name, description, color, is_enabled } | null`), representing organization/user-defined issue types (e.g. `Epic`, `Feature`, `Bug`, `Task`); list enabled types via `GET /repos/{owner}/{repo}/issue-types` ([REST API endpoints for issues](https://docs.github.com/en/rest/issues/issues), [REST API endpoints for issue types](https://docs.github.com/en/rest/repos/issue-types)).
- **Labels**: `labels` (array of label objects `{ id, name, description, color }`).
- **Hierarchy**:
  - **Sub-issues (native parent-child)**: Issue objects include `parent_issue_url` (`string | null`, REST API URL of parent issue) and `sub_issues_summary` (`{ total, completed, percent_completed }`). Dedicated endpoints also exist: `GET /repos/{owner}/{repo}/issues/{issue_number}/parent` and `GET /repos/{owner}/{repo}/issues/{issue_number}/sub_issues` ([REST API endpoints for issues](https://docs.github.com/en/rest/issues/issues), [REST API endpoints for sub-issues](https://docs.github.com/en/rest/issues/sub-issues)).
  - **Milestones**: `milestone` (`{ id, number, title, description, state, html_url, due_on } | null`) ([REST API endpoints for issues](https://docs.github.com/en/rest/issues/issues)).
- **Assignees / reporter**: `assignees` (`SimpleUser[]` with `login`, `id`, `html_url`), `user` (author/reporter `SimpleUser | null`).
- **Canonical web URL**: `html_url` (`string`).
- **Timestamps**: `created_at`, `updated_at`, `closed_at` (ISO 8601).

---

## 4. GitLab (GitLab.com & Self-Managed / Dedicated)

### Authentication & Base URL

- **Base URL**: `https://gitlab.com/api/v4` (GitLab.com) or `https://<host>/api/v4` (Self-Managed / Dedicated) ([GitLab REST API](https://docs.gitlab.com/api/rest/)).
- **Authentication**: Personal, project, or group access token via `PRIVATE-TOKEN: <token>` (recommended) or `Authorization: Bearer <token>` (also used for OAuth 2.0 tokens). Never pass tokens in URL query strings ([REST API authentication](https://docs.gitlab.com/api/rest/authentication), [GitLab token overview](https://docs.gitlab.com/security/tokens)).

### Bulk Listing, Pagination & Rate Limits

- **Endpoint**: `GET /projects/:id/issues` where `:id` is the numeric project ID or URL-encoded full path (`group%2Fproject`). Returns both `opened` and `closed` issues by default; private projects return `404` if unauthorized ([Issues API](https://docs.gitlab.com/api/issues/)).
- **Pagination**:
  - **Offset-based (default, all versions)**: `page` (default `1`), `per_page` (default `20`, max `100`). Returns `Link` header (`prev`, `next`, `first`, `last`) plus `x-next-page`, `x-page`, `x-per-page`, `x-prev-page`, `x-total`, `x-total-pages`.
    - **Large-collection caveats**: Above **10,000 records**, GitLab omits `x-total`, `x-total-pages`, and `rel="last"` for performance; instances also enforce a configurable max offset limit ([REST API — Pagination](https://docs.gitlab.com/api/rest/)).
  - **Keyset-based (recommended on GitLab 18.3+)**: Support for keyset pagination on `GET /projects/:id/issues` was introduced in **GitLab 18.3** ([Issues API](https://docs.gitlab.com/api/issues/)). Pass `pagination=keyset&order_by=id&sort=asc&per_page=100` (both `order_by` and `sort` are mandatory) and follow the `Link` header `rel="next"` URL (which carries the `cursor` query parameter) ([REST API — Keyset pagination](https://docs.gitlab.com/api/rest/)). For older self-hosted instances (<18.3), fall back to offset pagination following `Link` `rel="next"` or `x-next-page`.
- **Rate limits**:
  - **Headers on all responses** (Rack::Attack): `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Observed`, `RateLimit-Reset` (Unix epoch seconds), `RateLimit-Name`.
  - **On HTTP `429 Too Many Requests`**: Also returns `Retry-After` (seconds) and `RateLimit-ResetTime` (RFC 1123/2616 HTTP date) ([User and IP rate limits](https://docs.gitlab.com/administration/settings/user_and_ip_rate_limits)).
  - **GitLab.com quotas**: Authenticated API traffic is capped at 2,000 req/min globally, with plan-based burst and sustained limits: Free (100/min, 5,000/hr), Premium (1,250/min, 15,000/hr), Ultimate (2,000/min, 25,000/hr) ([GitLab.com rate limits](https://docs.gitlab.com/user/gitlab_com/rate_limits/)). Self-Managed limits are operator-configured ([Rate limits](https://docs.gitlab.com/rate_limits)).

### Issue & Hierarchy Fields

- **Identifiers**: `id` (global integer ID), `iid` (project-scoped integer ID, e.g., `#42`), `project_id`.
- **Title**: `title` (`string`).
- **Body**: `description` (`string | null`, GitLab Flavored Markdown).
- **Status / state**: `state` (`"opened"` | `"closed"`).
- **Issue type**: `issue_type` (`"issue"` | `"incident"` | `"test_case"` | `"task"`) ([Issues API](https://docs.gitlab.com/api/issues/)).
- **Labels**: `labels` (`string[]` by default; pass `with_labels_details=true` for `{ name, color, description, ... }` objects).
- **Hierarchy**:
  - **Epics (Premium / Ultimate)**: Issue objects include `epic: { id, iid, title, url, group_id }` (`epic_iid` is deprecated for v5 removal) ([Issues API](https://docs.gitlab.com/api/issues/)). Note on **deprecation**: the Epics REST API (`GET /groups/:id/epics`, `GET /groups/:id/epics/:epic_iid/issues`) was deprecated in GitLab 17.0 in favor of the Work Items GraphQL API (epics as work items became GA in GitLab 18.1), though v4 REST endpoints continue to work with no active v5 removal date ([Epics API (deprecated)](https://docs.gitlab.com/api/epics), [Migrate epic APIs to work items](https://docs.gitlab.com/api/graphql/epic_work_items_api_migration_guide/), [REST API deprecations](https://docs.gitlab.com/api/rest/deprecations)).
  - **Milestones (all tiers)**: `milestone` (`{ id, iid, project_id, title, description, state, due_date, created_at, updated_at } | null`).
- **Assignees / reporter**: `assignees` (`User[]` with `id`, `username`, `name`, `web_url`; singular `assignee` is deprecated), `author` (`User`).
- **Canonical web URL**: `web_url` (`string`).
- **Timestamps**: `created_at`, `updated_at`, `closed_at` (ISO 8601).

---

## 5. Cross-Platform Comparison Matrix

| Dimension              | Jira Cloud (v3)                                                 | Jira DC / Server (v2)                                                  | GitHub (.com / GHES)                                       | GitLab (.com / Self-Managed)                                                             |
| ---------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| **Base URL**           | `https://<site>.atlassian.net/rest/api/3`                       | `https://<host>[/<ctx>]/rest/api/2`                                    | `https://api.github.com` or `https://<host>/api/v3`        | `https://gitlab.com/api/v4` or `https://<host>/api/v4`                                   |
| **Auth header**        | `Authorization: Basic base64(email:token)`                      | `Authorization: Bearer <PAT>`                                          | `Authorization: Bearer <token>`                            | `PRIVATE-TOKEN: <token>` or `Authorization: Bearer <token>`                              |
| **List endpoint**      | `POST /search/jql` (`fields` required!)                         | `POST /search`                                                         | `GET /repos/{o}/{r}/issues?state=all`                      | `GET /projects/:id/issues`                                                               |
| **Pagination**         | Cursor (`nextPageToken`, `isLast`)                              | Offset (`startAt`, `maxResults`, `total`)                              | `Link` header `rel="next"` (`per_page<=100`)               | Keyset (`pagination=keyset`, GL 18.3+) or Offset (`Link`/`x-next-page`, `per_page<=100`) |
| **Max page size**      | 100 w/ fields (5,000 IDs-only)                                  | `jira.search.views.default.max` (~1000)                                | 100                                                        | 100                                                                                      |
| **Rate-limit headers** | `Retry-After`, `X-RateLimit-*`, `RateLimit-Reason`, `RateLimit` | `Retry-After`, `X-RateLimit-Limit/Remaining/Interval-Seconds/FillRate` | `x-ratelimit-limit/remaining/reset`, `retry-after`         | `RateLimit-Limit/Remaining/Reset/ResetTime`, `Retry-After`                               |
| **Body format**        | ADF JSON (`fields.description`)                                 | Jira Wiki Markup (`fields.description`)                                | GFM Markdown (`body`)                                      | GLFM Markdown (`description`)                                                            |
| **Parent / Epic**      | `fields.parent` (unified)                                       | `fields.parent` (subtasks) + `gh-epic-link` custom field (epics)       | `parent_issue_url`, `/sub_issues`, `milestone`             | `epic` (Premium/Ultimate), `milestone`                                                   |
| **Canonical URL**      | `${baseUrl}/browse/${key}`                                      | `${baseUrl}/browse/${key}`                                             | `html_url`                                                 | `web_url`                                                                                |
| **Major gotcha**       | `/search` removed; `/search/jql` defaults to `id` only          | Dynamic custom field ID for Epic Link                                  | PRs mixed in (filter `pull_request`); default `state=open` | Epics REST deprecated (still works); `x-total` omitted >10k                              |

---

## 6. Concord Canonical Context Target Shape (`packages/context`)

All rules below are taken directly from `packages/context/src/index.ts`, `packages/context/src/story.ts`, `packages/context/src/targets.ts`, `packages/contracts/src/index.ts`, and `packages/context/GLOSSARY.md`.

### Canonical Paths & File Naming

- **Features**: `context/product/features/<id>.md` (`type: "feature"`, capability `"product"`)
- **Stories**: `context/product/stories/<id>.md` (`type: "story"`, capability `"product"`)
- Path regex (`packages/contracts/src/index.ts:445`):
  `^context/(?:product/(?:initiatives|features|stories|...)|...)/[a-z0-9]+(?:-[a-z0-9]+)*\.md$`
- `parseArtifact` (`packages/context/src/index.ts:159-175`) rejects artifacts outside canonical directories (`invalid_path`) or whose frontmatter `type` mismatches their directory (`type_path_mismatch`).

### Frontmatter Contract

Rendered by `renderContextArtifact` (`packages/context/src/index.ts:74-102`) and validated by `parseArtifact` (`packages/context/src/index.ts:159-218`):

```yaml
---
concord_version: 1
id: my-story-id
type: story # or "feature"
title: Human-readable title
status: proposed # proposed | active | approved | deprecated | superseded | archived
owners:
  - alice@example.com
capabilities:
  - product
relationships:
  - type: part-of
    target: my-feature-id
---
```

Key constraints:

- **`id`**: Required, must match `/^[a-z0-9]+(?:-[a-z0-9]+)*$/`, unique across the entire snapshot (`invalid_id`, `duplicate_id`) (`packages/context/src/index.ts:165,173,234-237`).
- **`type`**: Required; `"feature"` or `"story"` (from `artifactTypeSchema`, `packages/contracts/src/index.ts:361`).
- **`title`**: Required non-empty trimmed string (`invalid_title`).
- **`status`**: Required; must be one of `proposed | active | approved | deprecated | superseded | archived` (`artifactStatusSchema`, `packages/contracts/src/index.ts:362`). Per `packages/context/GLOSSARY.md:31-33`, _Artifact status_ is the declared standing of product knowledge, **not** sprint/workflow status—imported backlog items should typically map to `proposed` or `active` (and closed/wontfix items to `archived` or `deprecated` as appropriate).
- **`owners`**: Required **non-empty** `string[]` of non-blank strings (`invalid_owners` if empty, `packages/context/src/index.ts:169,178`). Unassigned imported issues will need a fallback owner (e.g., importing user or reporter).
- **`capabilities`**: Required deduplicated list of known capabilities; must include `"product"` for `context/product/*`, and every non-`"core"` entry must be enabled on the workspace (`packages/context/src/index.ts:179-187`).
- **Extra frontmatter properties**: `parseArtifact` stores all parsed YAML keys in `artifact.properties` without rejecting unknown keys, and `renderContextArtifact` preserves existing keys not in the 7 managed fields (`packages/context/src/index.ts:87-100,217`). Import provenance fields (e.g., `external_id`, `external_url`, `imported_from`) can therefore coexist cleanly in frontmatter if desired, though `draftArtifactInputSchema` (`packages/contracts/src/index.ts:446-455`) is `.strict()` and only accepts the 7 managed fields plus `markdown`.

### `part-of` Relationship (Note: Hyphenated)

- The relationship type enum is `implements | verified-by | represented-by | depends-on | supersedes | part-of` (`packages/contracts/src/index.ts:363`) — note the **hyphen** (`part-of`, not `part_of`).
- Rules enforced in `parseContextSnapshot` (`packages/context/src/index.ts:241-265`):
  - Only a `story` may declare `part-of`, and its resolved target must be a different artifact of `type: "feature"` in the same snapshot (`invalid_story_parent`).
  - A story may have **at most one** `part-of` relationship (`duplicate_story_parent`). An unlinked story (zero `part-of` entries) is valid (`packages/context/GLOSSARY.md:12`).
  - If the parent Feature has any validation errors, the child Story also fails validation with `invalid_story_parent` (`packages/context/src/index.ts:261-264`).
  - Target resolution (`packages/context/src/targets.ts:8-17`) checks unique `id` first, then relative/absolute path, then unique filename stem or `title`. Emitting the parent Feature's stable `id` is canonical.

### Markdown Body Format & Story Validation Constraints

- Max body size in `draftArtifactInputSchema`: 512 KB (`packages/contracts/src/index.ts:454`).
- **Stories** (`packages/context/src/index.ts:189-195`, `packages/context/src/story.ts:5-52`):
  - Must contain **exactly one** level-2 heading `## Description` and **exactly one** level-2 heading `## Acceptance criteria` (exact heading text, depth 2). Duplicates or non-H2 headings produce `ambiguous_story_section`.
  - **Both sections must be non-empty** (`missing_story_section`). Imported issues with empty descriptions or no extractable acceptance criteria must be given placeholder/fallback content or flagged before publication.
  - Unclosed fenced code blocks produce `ambiguous_story_section`.
  - When editing via `updateStoryMarkdown` (without `allowSectionBreaks: true`), H1 (`#`) and H2 (`##`) headings inside section bodies are rejected—importers should demote `#`/`##` headings from external issue bodies to `###`+ inside `## Description`.
- **Features**: Freeform Markdown; no mandatory H2 sections.
- **Links**: External URLs (`http://`, `https://`, etc.) are ignored by link resolution, while relative/wikilink references to `.md` or extensionless paths are validated against the snapshot (`unresolved_link`, `packages/context/src/index.ts:250-257`). Importers should rewrite or leave tracker links as full `https://` URLs so they do not fail `unresolved_link` validation.
