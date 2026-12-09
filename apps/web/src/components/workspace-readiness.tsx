import { Link } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useState } from "react";
import type { RepositoryConnection } from "@concord/contracts";
import * as concord from "@/api/generated/concord";
import { useWorkspace } from "@/lib/page-primitives";
import { useWorkspaceSlug } from "@/lib/workspace-route";
import { useWorkspaceModels } from "@/components/ai-elements";
import { Button } from "@/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";

type SetupRequirement =
  | "context"
  | "document-context"
  | "import-context"
  | "import-forge"
  | "application"
  | "application-sync"
  | "selected-application"
  | "selected-application-sync"
  | "agent"
  | "bot"
  | "check-failed";

export function hasDocumentSource(repo: RepositoryConnection) {
  return repo.kind === "context" && Boolean(repo.url && repo.revision);
}

const authoringRefresh = {
  refetchOnWindowFocus: "always",
  refetchInterval: 15_000,
} as const;

export function useAuthoringWorkspace(workspaceId: string) {
  return concord.useGetApiWorkspaces({
    query: {
      ...authoringRefresh,
      select: (workspaces) =>
        workspaces.find((workspace) => workspace.id === workspaceId),
    },
  });
}

export function useAuthoringRepositories(
  workspaceId: string,
  enabled: boolean,
) {
  return concord.useGetApiWorkspacesWorkspaceIdRepositories(workspaceId, {
    query: {
      enabled,
      ...authoringRefresh,
    },
  });
}

export function useConfirmedAuthoringReadiness(
  eligible: boolean,
  refresh: () => Promise<unknown>,
) {
  const [confirmed, setConfirmed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const check = useEffectEvent(refresh);
  useEffect(() => {
    if (!eligible) {
      setConfirmed(false);
      return;
    }
    let active = true;
    void check().then(() => {
      if (active) setConfirmed(true);
    });
    return () => {
      active = false;
    };
  }, [eligible, attempt]);
  return {
    ready: eligible && confirmed,
    retry: () => {
      setConfirmed(false);
      if (eligible) setAttempt((previous) => previous + 1);
      else void refresh();
    },
  };
}

export function useDocumentReadiness(workspaceId: string) {
  const workspaceQuery = useAuthoringWorkspace(workspaceId);
  const repositories = useAuthoringRepositories(
    workspaceId,
    Boolean(workspaceQuery.data),
  );
  const canEditDrafts = Boolean(
    workspaceQuery.data?.actions.some(
      (action) =>
        action === "product.use" ||
        action === "design.use" ||
        action === "delivery.use",
    ),
  );
  const canCreateDraft = canEditDrafts && !workspaceQuery.data?.archivedAt;
  const eligible = Boolean(
    canCreateDraft &&
    workspaceQuery.isSuccess &&
    repositories.isSuccess &&
    repositories.data.some(hasDocumentSource),
  );
  const { ready, retry } = useConfirmedAuthoringReadiness(eligible, () =>
    Promise.all([workspaceQuery.refetch(), repositories.refetch()]),
  );
  return {
    workspace: workspaceQuery.data,
    canEditDrafts,
    canCreateDraft,
    ready,
    checking:
      workspaceQuery.isPending ||
      (eligible && !ready) ||
      (workspaceQuery.isSuccess && repositories.isPending),
    failed: workspaceQuery.isError || repositories.isError,
    retry,
  };
}

export function useWorkbenchReadiness(
  workspaceId: string,
  enabled = true,
  checkModels = true,
  repositoryId?: string,
) {
  const repositories = concord.useGetApiWorkspacesWorkspaceIdRepositories(
    workspaceId,
    { query: { enabled } },
  );
  const models = useWorkspaceModels(workspaceId, enabled && checkModels);
  const applications =
    repositories.data?.filter((repo) => repo.kind !== "context") ?? [];
  const application = applications.find((repository) =>
    repositoryId
      ? repository.id === repositoryId
      : repository.kind === "primary_application",
  );
  const activeGitHost =
    application?.activeGitHost ?? Boolean(application?.provider?.fullName);
  const hasModels = Boolean(
    models.data?.some((agent) => agent.models.length > 0),
  );
  let missing: SetupRequirement | null = null;
  if (
    repositories.isSuccess &&
    !activeGitHost &&
    !application?.provider?.fullName
  )
    missing = repositoryId ? "selected-application" : "application";
  else if (repositories.isSuccess && (!activeGitHost || !application?.revision))
    missing = repositoryId ? "selected-application-sync" : "application-sync";
  else if (checkModels && models.isSuccess && !hasModels) missing = "agent";
  else if (repositories.isError || (checkModels && models.isError))
    missing = "check-failed";
  return {
    applications,
    application,
    missing,
    hasModels,
    checking:
      enabled && (repositories.isPending || (checkModels && models.isPending)),
    retry: () => {
      if (repositories.isError) void repositories.refetch();
      if (checkModels && models.isError) void models.refetch();
    },
  };
}

export function WorkbenchRepositorySelect({
  id,
  readiness,
  storyTarget,
  onChange,
}: {
  id?: string;
  readiness: ReturnType<typeof useWorkbenchReadiness>;
  storyTarget?: string;
  onChange: (repositoryId: string) => void;
}) {
  return (
    <NativeSelect
      id={id}
      value={readiness.application?.id ?? ""}
      onChange={(event) => onChange(event.target.value)}
    >
      {!readiness.application && (
        <NativeSelectOption value="">
          {storyTarget
            ? "Story target unavailable. Choose a repository"
            : "Choose a repository"}
        </NativeSelectOption>
      )}
      {readiness.applications.map((repo) => (
        <NativeSelectOption key={repo.id} value={repo.id}>
          {repo.activeRepository?.fullName ??
            repo.provider?.fullName ??
            repo.url}
          {repo.kind === "primary_application" ? " (primary)" : ""}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

export function WorkspaceSetupHint({
  workspaceId,
  missing,
  preserveTask = false,
  onRetry,
}: {
  workspaceId: string;
  missing: SetupRequirement;
  preserveTask?: boolean;
  onRetry?: () => void;
}) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const { data: workspace } = useWorkspace(workspaceId);
  const canManageSources = workspace?.actions.includes("workspace.setup");
  const target = preserveTask ? "_blank" : undefined;
  const authoringSetup = [
    "document-context",
    "import-context",
    "import-forge",
  ].includes(missing);
  const message = {
    context: "Connect and synchronize a context repository to write stories.",
    "document-context":
      "Synchronize a context repository to create a document draft.",
    "import-context":
      "Synchronize the context repository before importing stories.",
    "import-forge":
      "Connect the context repository to an active Git host to import stories for review.",
    application:
      "Connect a primary application repository through a Git host to use Workbench.",
    "application-sync":
      "Synchronize the primary application repository to use Workbench.",
    "selected-application":
      "Choose a connected Git-host repository to start this thread.",
    "selected-application-sync":
      "Synchronize the selected repository or choose another repository.",
    agent: "Enable a workspace bot or personal agent to use AI.",
    bot: "Enable a workspace bot to run schedules.",
    "check-failed": "Could not check workspace setup.",
  }[missing];

  return (
    <p className="text-sm text-muted-foreground" role="status">
      {message}{" "}
      {missing === "selected-application" ||
      missing === "selected-application-sync" ? null : missing ===
        "check-failed" ? (
        onRetry ? (
          <Button type="button" variant="link" size="sm" onClick={onRetry}>
            Retry setup check
          </Button>
        ) : null
      ) : missing === "bot" && !canManageSources ? (
        "Ask a workspace admin to enable a workspace bot."
      ) : missing === "agent" || missing === "bot" ? (
        <Link
          to="/$workspaceSlug/agents"
          params={{ workspaceSlug }}
          target={target}
          rel={target ? "noreferrer" : undefined}
          className="text-primary underline"
        >
          Open Agents &amp; skills
          {preserveTask ? " (new tab)" : null}
        </Link>
      ) : canManageSources ? (
        <Link
          to="/$workspaceSlug/repositories"
          params={{ workspaceSlug }}
          hash={
            missing === "context" || authoringSetup
              ? "context"
              : missing === "application"
                ? "git-host"
                : "primary_application"
          }
          className="text-primary underline"
          target={target}
          rel={target ? "noreferrer" : undefined}
        >
          Open Sources
          {preserveTask ? " (new tab)" : null}
        </Link>
      ) : (
        "Ask a workspace admin to update Sources."
      )}
      {onRetry && authoringSetup ? (
        <Button type="button" variant="link" size="sm" onClick={onRetry}>
          Check again
        </Button>
      ) : null}
    </p>
  );
}
