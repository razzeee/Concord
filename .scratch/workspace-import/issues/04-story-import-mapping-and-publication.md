# 04: Story import mapping and canonical context publication

Type: grilling
Status: resolved
Blocked by: 02

## Question

How should "import all and map as good as you can" translate external issues from Jira, GitHub, and GitLab into Concord's canonical context?

Decisions to settle:

1. **Mapping strategy**: Deterministic field mapping vs. optional AI-assisted structuring into **Stories**, **Features** (**Part-of relationships**), and **Acceptance criteria** (grounded in [02: Jira, GitHub, and GitLab issue APIs](./02-issue-tracker-apis-jira-github-gitlab.md)).
2. **Field & status mapping**: How external issue states (open/closed/in-progress/done) map to Concord's **Artifact status**, how Jira ADF/Markdown descriptions convert, and how source provenance (external ID + URL) and unmapped metadata (labels, comments) are preserved or dropped.
3. **Publication & review model**: How a bulk import lands in canonical context without violating the **Context draft** / **Authoritative revision** boundary (e.g., one batch draft/PR vs. individual drafts, behavior under `direct` vs. `forgejo_review` publication modes).
4. **Re-import / duplicate behavior**: What happens if someone runs a second one-time import from the same project/repo (skip existing by provenance ID, create new, or warn).

## Answer

### 1. Deterministic Mapping & Hierarchy

- **Deterministic only (no LLM calls in bulk import):** Fast, predictable, works with no AI provider configured; users can run Concord's Story validation / Workbench on imported artifacts afterward.
- **Hierarchy → Features & Stories:**
  - **Jira (Cloud & Data Center):** Epics (`hierarchyLevel === 1` or `issuetype.name === "Epic"`) → **Feature** (`context/product/features/<id>.md`). Standard issues (Story, Task, Bug, etc.) → **Story** (`context/product/stories/<id>.md`) with `part-of` linking to their Epic Feature when present (via `fields.parent` on Cloud or dynamic `com.pyxis.greenhopper.jira:gh-epic-link` on DC). Subtasks (`subtask === true` / `hierarchyLevel === -1`) → folded as a checklist/sub-section into their parent Story (or imported as Stories linked to the parent's Epic if orphaned).
  - **GitHub:** Non-PR issues (`pull_request === undefined`) with `type` matching `Epic`/`Feature` or with sub-issues (`sub_issues_summary.total > 0`) → **Feature**; other non-PR issues → **Story** with `part-of` to their parent issue Feature (via `parent_issue_url`) or left unlinked.
  - **GitLab:** Referenced Epics (`issue.epic`) → **Feature**; issues → **Story** with `part-of` to their Epic Feature or left unlinked.
  - **Milestones (GitHub / GitLab):** Do **not** convert Milestones into Features (to avoid polluting product Features with sprint/release buckets); preserve as `external_milestone` frontmatter metadata.
- **Story body formatting:**
  - Convert Jira Cloud ADF JSON and Jira DC Wiki Markup to Markdown (GitHub/GitLab are already GFM/GLFM), demoting `#`/`##` headings to `###`+, closing unclosed code fences, and keeping external links absolute `https://` URLs.
  - Deterministically extract an explicit `Acceptance criteria` heading/section if present; otherwise place the body in `## Description` and populate `## Acceptance criteria` with a fallback placeholder (e.g., `- To be defined — imported from <provider> (<key>).`) so every Story satisfies `missing_story_section`.

### 2. Artifact Status, Owners, IDs & Provenance

- **Artifact status (conservative, never auto-`approved`):**
  - Open / in-progress issues → `proposed`
  - Closed / completed issues → `archived`
  - Closed as `not_planned` / `duplicate` → `deprecated`
- **Story owners (`owners` non-empty):** Assignees (display name / username / email) → fallback to reporter/author → fallback to the Concord user who triggered the import.
- **Canonical IDs:** Key-prefixed title slugs matching `/^[a-z0-9]+(?:-[a-z0-9]+)*$/` (e.g., `proj-123-user-can-reset-password`, `gh-42-...`, `gl-42-...`), capped at ~80 chars with deterministic `-2`, `-3` collision suffixing.
- **Provenance & unmapped metadata:** Store `external_source`, `external_id`, `external_url`, `external_status`, `external_labels`, and `external_milestone` in extra YAML frontmatter properties (preserved by `packages/context` in `artifact.properties`). Do not import comments, attachments, or history in V1.

### 3. Atomic Batch Publication & Review Model

- Validate the entire imported batch together against the current authoritative snapshot via `parseContextSnapshot` before writing.
- **Obey workspace `contextPublicationMode`:**
  - `direct` mode: create **one atomic multi-file commit** on the context repo's tracked branch via `apps/runner`, then trigger `context-reindex` so it becomes the new **Authoritative revision**.
  - `forgejo_review` mode: create **one review branch and one Forgejo Pull Request** containing all imported Features and Stories; nothing becomes the **Authoritative revision** until reviewed and merged, and closing the PR cleanly abandons the import.

### 4. Re-Import / Duplicate Behavior & Partial-Batch Resilience

- **Idempotent re-import:** Scan the current authoritative context snapshot for existing `(external_source, external_id)` provenance; **skip** already-imported items (recording `skippedExistingCount`) and never overwrite manual edits in Concord.
- **Best-effort per-issue resilience:**
  - Truncate bodies exceeding ~500 KB with a clear notice linking to `external_url`.
  - If a Story's parent Feature is missing or fails validation, import the Story **unlinked** (omitting `part-of`) with a structured warning.
  - If an individual issue still fails `parseArtifact`, skip it (recording `external_id` + reason in the import summary) and publish the remaining valid batch; fail the run only on fatal upstream errors (auth/network/rate-limit) or if 0 new valid artifacts remain.

### 5. Preconditions, Limits & SSRF Policy

- **Preconditions (fail-closed):** Require workspace `product` capability (`capability_disabled`), synchronized `context` repository (`context_repository_not_ready`), and—when `contextPublicationMode === "forgejo_review"`—an active Forgejo connection for the context repo (`forgejo_review_unavailable`).
- **Volume & rate limits:** Cap a single import run at **5,000 issues** (fail-closed `issue_limit_exceeded`); honor `Retry-After` / `X-RateLimit-Reset` up to a bounded wait (60s per pause, 10-minute overall job budget), failing visibly with `rate_limited` if exhausted.
- **Transport & SSRF:** Share the HTTPS-only, no-redirect SSRF policy settled in [03: Code import behavior and overwrite safety](./03-code-import-behavior-and-safety.md) (loopback/link-local/metadata/internal Compose hosts unconditionally blocked; private/RFC 1918 IPs blocked by default with an operator opt-in allowlist env var for self-hosted Jira DC / GHES / GitLab).
