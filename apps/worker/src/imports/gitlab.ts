import {
  createRateLimitedFetcher,
  DEFAULT_MAX_ISSUES,
  parseNextLink,
} from "./http.js";
import {
  StoryImportProviderError,
  type ExternalIssueRecord,
  type ProviderFetchOptions,
} from "./types.js";

export interface GitLabImportInput {
  baseUrl?: string | undefined;
  project: string;
  token: string;
}

interface RawGitLabIssue {
  id?: number;
  iid?: number;
  title?: string;
  description?: string | null;
  state?: string;
  web_url?: string;
  project_id?: number;
  references?: { full?: string };
  labels?: string[];
  milestone?: { title?: string } | null;
  epic?: { id?: number; iid?: number; title?: string; url?: string } | null;
  assignees?: Array<{ username?: string; name?: string }>;
  author?: { username?: string; name?: string } | null;
}

function normalizeGitLabApiBase(baseUrl?: string): {
  apiBase: string;
  webBase: string;
} {
  const trimmed = (baseUrl ?? "https://gitlab.com").replace(/\/+$/, "");
  if (trimmed.endsWith("/api/v4")) {
    return { apiBase: trimmed, webBase: trimmed.slice(0, -"/api/v4".length) };
  }
  return { apiBase: `${trimmed}/api/v4`, webBase: trimmed };
}

export async function fetchGitLabIssues(
  input: GitLabImportInput,
  options: ProviderFetchOptions = {},
): Promise<ExternalIssueRecord[]> {
  const { apiBase, webBase } = normalizeGitLabApiBase(input.baseUrl);
  const projectRef = encodeURIComponent(input.project.trim());
  const maxIssues = options.maxIssues ?? DEFAULT_MAX_ISSUES;
  const { fetchJson, checkCancelled } = createRateLimitedFetcher(
    apiBase,
    options,
  );
  const headers: Record<string, string> = {
    "PRIVATE-TOKEN": input.token,
    Accept: "application/json",
  };

  const epicsById = new Map<string, ExternalIssueRecord>();
  const issues: ExternalIssueRecord[] = [];

  const collectBatch = (batch: RawGitLabIssue[]) => {
    for (const raw of batch) {
      if (typeof raw.iid !== "number") continue;
      let parentEpicId: string | null = null;
      if (raw.epic && typeof raw.epic.id === "number") {
        parentEpicId = `epic-${raw.epic.id}`;
        if (!epicsById.has(parentEpicId)) {
          const epicUrl = raw.epic.url
            ? raw.epic.url.startsWith("http")
              ? raw.epic.url
              : `${webBase}${raw.epic.url}`
            : `${webBase}`;
          epicsById.set(parentEpicId, {
            provider: "gitlab",
            externalId: parentEpicId,
            keyPrefix: `gl-epic-${raw.epic.iid ?? raw.epic.id}`,
            kind: "feature",
            title:
              raw.epic.title ?? `GitLab Epic ${raw.epic.iid ?? raw.epic.id}`,
            bodyMarkdown: "",
            status: "proposed",
            externalStatus: "opened",
            externalUrl: epicUrl,
            labels: [],
            milestone: null,
            assignees: [],
            reporter: raw.author?.username ?? raw.author?.name ?? null,
            parentExternalId: null,
          });
        }
      }

      const assignees = (raw.assignees ?? [])
        .map((a) => a.username ?? a.name ?? "")
        .filter(Boolean);
      const labels = Array.isArray(raw.labels)
        ? raw.labels.filter(
            (l): l is string => typeof l === "string" && l.trim().length > 0,
          )
        : [];

      issues.push({
        provider: "gitlab",
        externalId: `#${raw.iid}`,
        keyPrefix: `gl-${raw.iid}`,
        kind: "story",
        title: raw.title ?? `Issue #${raw.iid}`,
        bodyMarkdown: raw.description ?? "",
        status: raw.state === "closed" ? "archived" : "proposed",
        externalStatus: raw.state ?? "opened",
        externalUrl:
          raw.web_url ?? `${webBase}/${input.project}/-/issues/${raw.iid}`,
        labels,
        milestone: raw.milestone?.title ?? null,
        assignees,
        reporter: raw.author?.username ?? raw.author?.name ?? null,
        parentExternalId: parentEpicId,
        projectReferences: [
          ...(typeof raw.project_id === "number"
            ? [String(raw.project_id)]
            : []),
          ...(raw.references?.full?.match(/^(.+)#\d+$/)?.slice(1) ?? []),
        ],
      });

      if (issues.length > maxIssues) {
        throw new StoryImportProviderError(
          "issue_limit_exceeded",
          `Import exceeds the maximum limit of ${maxIssues} issues`,
        );
      }
    }
  };

  const keysetInitialUrl = `${apiBase}/projects/${projectRef}/issues?pagination=keyset&order_by=id&sort=asc&per_page=100`;
  const firstRes = await fetchJson(keysetInitialUrl, {
    method: "GET",
    headers,
  });

  if (
    firstRes.status >= 200 &&
    firstRes.status < 300 &&
    Array.isArray(firstRes.body)
  ) {
    collectBatch(firstRes.body as RawGitLabIssue[]);
    if (options.onProgress) await options.onProgress(issues.length);
    let nextUrl = parseNextLink(firstRes.headers.get("link"));
    while (nextUrl) {
      await checkCancelled();
      const res = await fetchJson(nextUrl, { method: "GET", headers });
      if (res.status < 200 || res.status >= 300 || !Array.isArray(res.body)) {
        throw new StoryImportProviderError(
          "provider_unavailable",
          "GitLab API returned an unexpected response",
        );
      }
      collectBatch(res.body as RawGitLabIssue[]);
      if (options.onProgress) await options.onProgress(issues.length);
      nextUrl = parseNextLink(res.headers.get("link"));
    }
  } else if (
    firstRes.status === 400 ||
    firstRes.status === 405 ||
    firstRes.status === 422
  ) {
    let page = 1;
    let nextUrl: string | null =
      `${apiBase}/projects/${projectRef}/issues?per_page=100&page=1`;
    while (nextUrl) {
      await checkCancelled();
      const res = await fetchJson(nextUrl, { method: "GET", headers });
      if (res.status < 200 || res.status >= 300 || !Array.isArray(res.body)) {
        throw new StoryImportProviderError(
          "provider_unavailable",
          "GitLab API returned an unexpected response",
        );
      }
      collectBatch(res.body as RawGitLabIssue[]);
      if (options.onProgress) await options.onProgress(issues.length);
      const linkNext = parseNextLink(res.headers.get("link"));
      const xNext = res.headers.get("x-next-page")?.trim();
      if (linkNext) {
        nextUrl = linkNext;
      } else if (xNext && /^\d+$/.test(xNext) && Number(xNext) > page) {
        page = Number(xNext);
        nextUrl = `${apiBase}/projects/${projectRef}/issues?per_page=100&page=${page}`;
      } else {
        nextUrl = null;
      }
    }
  } else {
    throw new StoryImportProviderError(
      "provider_unavailable",
      "GitLab API returned an unexpected response",
    );
  }

  return [...epicsById.values(), ...issues];
}
