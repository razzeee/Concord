import type {
  ArtifactStatus,
  WorkspaceImportProvider,
} from "@werkli/contracts";

export type ExternalIssueKind = "feature" | "story" | "subtask";

export function forgeAccountId(id: unknown) {
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0
    ? id
    : undefined;
}

export interface ExternalIssueRecord {
  provider: Exclude<WorkspaceImportProvider, "git">;
  externalId: string;
  keyPrefix: string;
  kind: ExternalIssueKind;
  title: string;
  bodyMarkdown: string;
  status: Extract<ArtifactStatus, "proposed" | "archived" | "deprecated">;
  externalStatus: string;
  externalUrl: string;
  labels: string[];
  milestone: string | null;
  assignees: { name: string; id?: number | string | undefined }[];
  reporter: string | null;
  parentExternalId: string | null;
  epicExternalId?: string | null;
  projectReferences?: string[];
}

export interface ProviderFetchOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  lookup?: import("@werkli/git").SafeExternalUrlOptions["lookup"];
  isCancelled?: () => Promise<boolean>;
  onProgress?: (fetchedCount: number) => Promise<void>;
  maxIssues?: number;
  budgetMs?: number;
}

export class StoryImportProviderError extends Error {
  constructor(
    public readonly code:
      | "invalid_source_url"
      | "blocked_source_host"
      | "provider_auth_failed"
      | "provider_not_found"
      | "provider_unavailable"
      | "rate_limited"
      | "issue_limit_exceeded"
      | "import_cancelled",
    message?: string,
  ) {
    super(message ?? code);
    this.name = "StoryImportProviderError";
  }
}
