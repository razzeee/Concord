import {
  createRateLimitedFetcher,
  DEFAULT_MAX_ISSUES,
  parseNextLink,
} from "./http.js";
import {
  StoryImportProviderError,
  forgeAccountId,
  type ExternalIssueRecord,
  type ProviderFetchOptions,
} from "./types.js";

export interface GitHubImportInput {
  baseUrl?: string | undefined;
  repository: string;
  token: string;
}

interface RawGitHubIssue {
  number?: number;
  title?: string;
  body?: string | null;
  state?: string;
  state_reason?: string | null;
  html_url?: string;
  pull_request?: unknown;
  type?: { name?: string } | null;
  sub_issues_summary?: { total?: number } | null;
  parent_issue_url?: string | null;
  labels?: Array<string | { name?: string }>;
  milestone?: { title?: string } | null;
  assignees?: Array<{ login?: string; id?: number }>;
  user?: { login?: string } | null;
}

export function normalizeGitHubApiBase(baseUrl?: string): string {
  const trimmed = (baseUrl ?? "https://api.github.com").replace(/\/+$/, "");
  if (trimmed === "https://github.com") return "https://api.github.com";
  if (trimmed.endsWith("/api/v3") || trimmed === "https://api.github.com")
    return trimmed;
  return `${trimmed}/api/v3`;
}

function parseParentNumber(
  parentUrl: string | null | undefined,
): string | null {
  if (!parentUrl) return null;
  const match = /\/issues\/(\d+)$/.exec(parentUrl);
  return match?.[1] ? `#${match[1]}` : null;
}

function mapGitHubStatus(
  state: string | undefined,
  stateReason: string | null | undefined,
): "proposed" | "archived" | "deprecated" {
  if (state === "closed") {
    if (stateReason === "not_planned" || stateReason === "duplicate")
      return "deprecated";
    return "archived";
  }
  return "proposed";
}

export async function fetchGitHubIssues(
  input: GitHubImportInput,
  options: ProviderFetchOptions = {},
): Promise<ExternalIssueRecord[]> {
  const apiBase = normalizeGitHubApiBase(input.baseUrl);
  const [owner, repo] = input.repository.split("/");
  if (!owner || !repo) {
    throw new StoryImportProviderError(
      "invalid_source_url",
      "GitHub repository must be in owner/repo format",
    );
  }
  const maxIssues = options.maxIssues ?? DEFAULT_MAX_ISSUES;
  const { fetchJson } = createRateLimitedFetcher(apiBase, options);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${input.token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "Werkli-Importer/1.0",
  };

  let nextUrl: string | null =
    `${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?state=all&per_page=100`;
  const records: ExternalIssueRecord[] = [];

  while (nextUrl) {
    const res = await fetchJson(nextUrl, { method: "GET", headers });
    if (res.status < 200 || res.status >= 300 || !Array.isArray(res.body)) {
      throw new StoryImportProviderError(
        "provider_unavailable",
        "GitHub API returned an unexpected response",
      );
    }

    for (const raw of res.body as RawGitHubIssue[]) {
      if (raw.pull_request !== undefined) continue;
      if (typeof raw.number !== "number") continue;

      const typeName = raw.type?.name?.toLowerCase() ?? "";
      const isFeature =
        typeName === "epic" ||
        typeName === "feature" ||
        (typeof raw.sub_issues_summary?.total === "number" &&
          raw.sub_issues_summary.total > 0);
      const labels = (raw.labels ?? [])
        .map((l) => (typeof l === "string" ? l : (l?.name ?? "")))
        .filter(Boolean);
      const assignees = (raw.assignees ?? [])
        .map(({ login, id }) => ({ name: login ?? "", id: forgeAccountId(id) }))
        .filter(({ name, id }) => name || Number.isSafeInteger(id));

      records.push({
        provider: "github",
        externalId: `#${raw.number}`,
        keyPrefix: `gh-${raw.number}`,
        kind: isFeature ? "feature" : "story",
        title: raw.title ?? `Issue #${raw.number}`,
        bodyMarkdown: raw.body ?? "",
        status: mapGitHubStatus(raw.state, raw.state_reason),
        externalStatus: raw.state_reason
          ? `${raw.state ?? "open"} (${raw.state_reason})`
          : (raw.state ?? "open"),
        externalUrl:
          raw.html_url ??
          `${apiBase}/repos/${owner}/${repo}/issues/${raw.number}`,
        labels,
        milestone: raw.milestone?.title ?? null,
        assignees,
        reporter: raw.user?.login ?? null,
        parentExternalId: isFeature
          ? null
          : parseParentNumber(raw.parent_issue_url),
      });

      if (records.length > maxIssues) {
        throw new StoryImportProviderError(
          "issue_limit_exceeded",
          `Import exceeds the maximum limit of ${maxIssues} issues`,
        );
      }
    }

    if (options.onProgress) await options.onProgress(records.length);
    nextUrl = parseNextLink(res.headers.get("link"));
  }

  return records;
}
