import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import type { MergeReceipt } from "@concord/contracts";
import { getGetApiWorkspacesWorkspaceIdArtifactQueryOptions } from "@/api/generated/concord";
import { toast } from "@/components/ui/toast";
import { useWorkspace } from "@/lib/page-primitives";
import { useWorkspaceSlug } from "@/lib/workspace-route";

export function useMergeReceipt(workspaceId: string) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const { data: workspace } = useWorkspace(workspaceId);
  return async (result: MergeReceipt) => {
    const path = result.linkedStoryPath;
    const descriptions = {
      requires_review:
        "The story was not updated. This workspace requires context review.",
      story_changed:
        "The story changed after implementation started. Concord left it unchanged.",
      write_failed: "Concord could not confirm the story update.",
      unchanged: "Concord did not update the linked story.",
      updated: `Concord recorded the merge in ${path}.`,
      already_recorded: "The story already records this merge.",
      not_linked: "No story is linked to this pull request.",
    };
    const checkStory =
      path !== null &&
      path.startsWith("context/product/") &&
      workspace?.actions.includes("product.use") &&
      result.storyOutcome !== "updated" &&
      result.storyOutcome !== "already_recorded";
    const receipt = toast.add({
      title: `Merged PR #${result.pullRequestNumber}${result.mergeCommitSha ? ` at ${result.mergeCommitSha.slice(0, 8)}` : ""}.`,
      description: descriptions[result.storyOutcome],
      timeout: checkStory ? 0 : undefined,
    });
    if (!checkStory) return;
    const detail = await client
      .fetchQuery(
        getGetApiWorkspacesWorkspaceIdArtifactQueryOptions(
          workspaceId,
          { path },
          { query: { retry: false, staleTime: 0 } },
        ),
      )
      .catch(() => null);
    if (
      detail?.sourceStatus !== "current" ||
      detail.indexStatus !== "current" ||
      detail.artifact.type !== "story" ||
      !detail.artifact.id ||
      !detail.artifact.title ||
      !detail.artifact.status
    ) {
      toast.update(receipt, {
        description:
          descriptions[result.storyOutcome] +
          " The current story is unavailable for editing.",
        timeout: 5000,
      });
      return;
    }
    toast.update(receipt, {
      timeout: 0,
      description:
        descriptions[result.storyOutcome] +
        " Open the current story to edit a draft.",
      actionProps: {
        children: "Open story",
        onClick: () => {
          toast.close(receipt);
          void navigate({
            to: "/$workspaceSlug/artifacts/$",
            params: { workspaceSlug, _splat: path },
            search: {
              mergePr: result.pullRequestNumber,
              mergeRevision: result.mergeCommitSha ?? undefined,
            },
          });
        },
      },
    });
  };
}
