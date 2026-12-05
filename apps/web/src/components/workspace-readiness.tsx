import { Link } from "@tanstack/react-router";
import * as concord from "@/api/generated/concord";
import { useWorkspace } from "@/lib/page-primitives";
import { useWorkspaceSlug } from "@/lib/workspace-route";
import { useWorkspaceModels } from "@/components/ai-elements";
import { Button } from "@/components/ui/button";

type SetupRequirement =
  | "context"
  | "application"
  | "application-sync"
  | "agent"
  | "bot"
  | "check-failed";

export function useWorkbenchReadiness(
  workspaceId: string,
  enabled = true,
  checkModels = true,
) {
  const repositories = concord.useGetApiWorkspacesWorkspaceIdRepositories(
    workspaceId,
    { query: { enabled } },
  );
  const models = useWorkspaceModels(workspaceId, enabled && checkModels);
  const application = repositories.data?.find(
    (repository) => repository.kind === "primary_application",
  );
  const activeGitHost =
    application?.activeGitHost ?? Boolean(application?.provider?.fullName);
  const missing: SetupRequirement | null =
    repositories.isSuccess && !activeGitHost && !application?.provider?.fullName
      ? "application"
      : repositories.isSuccess && (!activeGitHost || !application?.revision)
        ? "application-sync"
        : checkModels &&
            models.isSuccess &&
            !models.data.some((agent) => agent.models.length > 0)
          ? "agent"
          : repositories.isError || (checkModels && models.isError)
            ? "check-failed"
            : null;
  return {
    missing,
    hasModels: Boolean(models.data?.some((agent) => agent.models.length > 0)),
    checking:
      enabled && (repositories.isPending || (checkModels && models.isPending)),
    retry: () => {
      if (repositories.isError) void repositories.refetch();
      if (checkModels && models.isError) void models.refetch();
    },
  };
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
  const message = {
    context: "Connect and synchronize a context repository to write stories.",
    application:
      "Connect a primary application repository through a Git host to use Workbench.",
    "application-sync":
      "Synchronize the primary application repository to use Workbench.",
    agent: "Enable a workspace bot or personal agent to use AI.",
    bot: "Enable a workspace bot to run schedules.",
    "check-failed": "Could not check workspace setup.",
  }[missing];

  return (
    <p className="text-sm text-muted-foreground" role="status">
      {message}{" "}
      {missing === "check-failed" ? (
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
            missing === "context"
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
    </p>
  );
}
