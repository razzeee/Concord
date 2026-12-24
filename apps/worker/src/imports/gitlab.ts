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
  assignees?: Array<{ username?: string; name?: string; id?: number }>;
  author?: { username?: string; name?: string } | null;
}

export function normalizeGitLabApiBase(baseUrl?: string): {
  apiBase: string;
  webBase: string;
} {
  const trimmed = (baseUrl ?? "https://gitlab.com").replace(/\/+$/, "");
  if (trimmed.endsWith("/api/v4")) {
    return { apiBase: trimmed, webBase: trimmed.slice(0, -"/api/v4".length) };
  }
  return { apiBase: `${trimmed}/api/v4`, webBase: trimmed };
}

export function gitLabAccountApi(baseUrl?: string) {
  return normalizeGitLabApiBase(baseUrl).apiBase;
}

export async function fetchGitLabIssues(
  input: GitLabImportInput,
  options: ProviderFetchOptions = {},
): Promise<ExternalIssueRecord[]> {
  const { apiBase, webBase } = normalizeGitLabApiBase(input.baseUrl);
  const projectRef = encodeURIComponent(input.project.trim());
  const maxIssues = options.maxIssues ?? DEFAULT_MAX_ISSUES;
  const { fetchJson } = createRateLimitedFetcher(apiBase, options);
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
        .map((a) => ({
          name: a.username ?? a.name ?? "",
          id: forgeAccountId(a.id),
        }))
        .filter(({ name, id }) => name || Number.isSafeInteger(id));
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

  const endpoint = `${apiBase}/projects/${projectRef}/issues`;
  const getPage = (url: string) => fetchJson(url, { method: "GET", headers });
  const offsetUrl = (page: number) => `${endpoint}?per_page=100&page=${page}`;
  let res = await getPage(
    `${endpoint}?pagination=keyset&order_by=id&sort=asc&per_page=100`,
  );
  const offset = [400, 405, 422].includes(res.status);
  let page = 1;
  if (offset) res = await getPage(offsetUrl(page));

  while (true) {
    if (res.status < 200 || res.status >= 300 || !Array.isArray(res.body)) {
      throw new StoryImportProviderError(
        "provider_unavailable",
        "GitLab API returned an unexpected response",
      );
    }
    collectBatch(res.body);
    await options.onProgress?.(issues.length);
    let next = parseNextLink(res.headers.get("link"));
    if (!next && offset) {
      const value = res.headers.get("x-next-page")?.trim();
      if (!value || !/^\d+$/.test(value) || Number(value) <= page) break;
      page = Number(value);
      next = offsetUrl(page);
    }
    if (!next) break;
    res = await getPage(next);
  }

  return [...epicsById.values(), ...issues];
}
