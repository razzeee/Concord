import type { JiraDeployment } from "@werkli/contracts";
import { createRateLimitedFetcher, DEFAULT_MAX_ISSUES } from "./http.js";
import { convertAdfToMarkdown, convertJiraWikiToMarkdown } from "./markdown.js";
import {
  StoryImportProviderError,
  type ExternalIssueRecord,
  type ProviderFetchOptions,
} from "./types.js";

export interface JiraImportInput {
  deployment: JiraDeployment;
  baseUrl: string;
  projectKey: string;
  email?: string | undefined;
  token: string;
}

interface RawJiraIssue {
  key?: string;
  fields?: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mapJiraStatus(statusObj: unknown): {
  status: "proposed" | "archived" | "deprecated";
  externalStatus: string;
} {
  if (!isRecord(statusObj))
    return { status: "proposed", externalStatus: "unknown" };
  const name = typeof statusObj.name === "string" ? statusObj.name : "unknown";
  const cat =
    isRecord(statusObj.statusCategory) &&
    typeof statusObj.statusCategory.key === "string"
      ? statusObj.statusCategory.key
      : "";
  if (cat === "done") {
    if (/won'?t\s*do|duplicate|cancel|reject|declin/i.test(name)) {
      return { status: "deprecated", externalStatus: name };
    }
    return { status: "archived", externalStatus: name };
  }
  return { status: "proposed", externalStatus: name };
}

function extractUser(userObj: unknown): string | null {
  if (!isRecord(userObj)) return null;
  for (const field of ["emailAddress", "displayName", "name", "accountId"]) {
    const val = userObj[field];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return null;
}

function mapJiraRecord(
  raw: RawJiraIssue,
  baseUrl: string,
  deployment: JiraDeployment,
  epicLinkFieldId: string | null,
): ExternalIssueRecord | null {
  if (!raw.key || !isRecord(raw.fields)) return null;
  const f = raw.fields;
  const issueType = isRecord(f.issuetype) ? f.issuetype : {};
  const typeName = typeof issueType.name === "string" ? issueType.name : "";
  const isSubtask =
    issueType.subtask === true || issueType.hierarchyLevel === -1;
  const isEpic =
    issueType.hierarchyLevel === 1 || typeName.toLowerCase() === "epic";

  const { status, externalStatus } = mapJiraStatus(f.status);
  const bodyMarkdown =
    deployment === "cloud"
      ? convertAdfToMarkdown(f.description)
      : convertJiraWikiToMarkdown(
          typeof f.description === "string" ? f.description : "",
        );

  const labels = Array.isArray(f.labels)
    ? f.labels.filter(
        (l): l is string => typeof l === "string" && l.trim().length > 0,
      )
    : [];

  let parentExternalId: string | null = null;
  let epicExternalId: string | null = null;
  if (
    epicLinkFieldId &&
    typeof f[epicLinkFieldId] === "string" &&
    f[epicLinkFieldId].trim()
  ) {
    epicExternalId = (f[epicLinkFieldId] as string).trim();
  }
  if (isRecord(f.parent) && typeof f.parent.key === "string") {
    parentExternalId = f.parent.key;
    const parentFields = isRecord(f.parent.fields) ? f.parent.fields : null;
    const parentType =
      parentFields && isRecord(parentFields.issuetype)
        ? parentFields.issuetype
        : null;
    if (
      parentType &&
      (parentType.hierarchyLevel === 1 ||
        (typeof parentType.name === "string" &&
          parentType.name.toLowerCase() === "epic"))
    ) {
      epicExternalId = f.parent.key;
    }
  } else if (epicExternalId) {
    parentExternalId = epicExternalId;
  }

  const account = isRecord(f.assignee) ? f.assignee : {};
  const key = account.accountId ?? account.key;
  const id = typeof key === "string" ? key : undefined;
  const assignee = extractUser(account) ?? (!isEpic ? id : undefined);
  const reporter = extractUser(f.reporter);

  return {
    provider: "jira",
    externalId: raw.key,
    keyPrefix: raw.key.toLowerCase(),
    kind: isEpic ? "feature" : isSubtask ? "subtask" : "story",
    title:
      typeof f.summary === "string" && f.summary.trim()
        ? f.summary.trim()
        : raw.key,
    bodyMarkdown,
    status,
    externalStatus,
    externalUrl: `${baseUrl}/browse/${encodeURIComponent(raw.key)}`,
    labels,
    milestone: null,
    assignees: assignee ? [{ name: assignee, id }] : [],
    reporter,
    parentExternalId: isEpic ? null : parentExternalId,
    epicExternalId: isEpic ? null : epicExternalId,
  };
}

export async function fetchJiraIssues(
  input: JiraImportInput,
  options: ProviderFetchOptions = {},
): Promise<ExternalIssueRecord[]> {
  const baseUrl = input.baseUrl.replace(/\/+$/, "");
  const maxIssues = options.maxIssues ?? DEFAULT_MAX_ISSUES;
  const { fetchJson } = createRateLimitedFetcher(baseUrl, options);
  const jql = `project = "${input.projectKey.replace(/"/g, "")}" ORDER BY created ASC`;

  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
    Authorization:
      input.deployment === "cloud"
        ? `Basic ${Buffer.from(`${input.email ?? ""}:${input.token}`).toString("base64")}`
        : `Bearer ${input.token}`,
  };

  const records: ExternalIssueRecord[] = [];

  if (input.deployment === "cloud") {
    let nextPageToken: string | undefined;
    const fields = [
      "summary",
      "description",
      "status",
      "issuetype",
      "labels",
      "parent",
      "assignee",
      "reporter",
      "created",
      "updated",
    ];
    while (true) {
      const res = await fetchJson(`${baseUrl}/rest/api/3/search/jql`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jql,
          maxResults: 100,
          fields,
          ...(nextPageToken ? { nextPageToken } : {}),
        }),
      });
      if (
        res.status < 200 ||
        res.status >= 300 ||
        !isRecord(res.body) ||
        !Array.isArray(res.body.issues)
      ) {
        throw new StoryImportProviderError(
          "provider_unavailable",
          "Jira Cloud API returned an unexpected response",
        );
      }
      for (const raw of res.body.issues as RawJiraIssue[]) {
        const mapped = mapJiraRecord(raw, baseUrl, "cloud", null);
        if (mapped) records.push(mapped);
        if (records.length > maxIssues) {
          throw new StoryImportProviderError(
            "issue_limit_exceeded",
            `Import exceeds the maximum limit of ${maxIssues} issues`,
          );
        }
      }
      if (options.onProgress) await options.onProgress(records.length);
      const isLast = res.body.isLast === true;
      nextPageToken =
        typeof res.body.nextPageToken === "string"
          ? res.body.nextPageToken
          : undefined;
      if (isLast || !nextPageToken) break;
    }
    return records;
  }

  let epicLinkFieldId: string | null = null;
  const fieldRes = await fetchJson(`${baseUrl}/rest/api/2/field`, {
    method: "GET",
    headers,
  });
  if (
    fieldRes.status >= 200 &&
    fieldRes.status < 300 &&
    Array.isArray(fieldRes.body)
  ) {
    for (const item of fieldRes.body) {
      if (
        isRecord(item) &&
        typeof item.id === "string" &&
        isRecord(item.schema) &&
        item.schema.custom === "com.pyxis.greenhopper.jira:gh-epic-link"
      ) {
        epicLinkFieldId = item.id;
        break;
      }
    }
  }

  let startAt = 0;
  const dcFields = [
    "summary",
    "description",
    "status",
    "issuetype",
    "labels",
    "parent",
    "assignee",
    "reporter",
    ...(epicLinkFieldId ? [epicLinkFieldId] : []),
  ];

  while (true) {
    const res = await fetchJson(`${baseUrl}/rest/api/2/search`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jql,
        startAt,
        maxResults: 100,
        fields: dcFields,
      }),
    });
    if (
      res.status < 200 ||
      res.status >= 300 ||
      !isRecord(res.body) ||
      !Array.isArray(res.body.issues)
    ) {
      throw new StoryImportProviderError(
        "provider_unavailable",
        "Jira Data Center API returned an unexpected response",
      );
    }
    const batch = res.body.issues as RawJiraIssue[];
    for (const raw of batch) {
      const mapped = mapJiraRecord(
        raw,
        baseUrl,
        "data_center",
        epicLinkFieldId,
      );
      if (mapped) records.push(mapped);
      if (records.length > maxIssues) {
        throw new StoryImportProviderError(
          "issue_limit_exceeded",
          `Import exceeds the maximum limit of ${maxIssues} issues`,
        );
      }
    }
    if (options.onProgress) await options.onProgress(records.length);
    const total =
      typeof res.body.total === "number"
        ? res.body.total
        : startAt + batch.length;
    startAt += batch.length;
    if (batch.length === 0 || startAt >= total) break;
  }

  return records;
}
