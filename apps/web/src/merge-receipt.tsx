import { Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import type { MergeReceipt } from "@concord/contracts";
import {
  getGetApiWorkspacesWorkspaceIdArtifactQueryOptions,
  useGetApiWorkspacesWorkspaceIdArtifact,
} from "@/api/generated/concord";
import type { GetApiWorkspacesWorkspaceIdArtifact200 } from "@/api/generated/models";
import { toast } from "@/components/ui/toast";
import { useWorkspace } from "@/lib/page-primitives";
import { useWorkspaceSlug } from "@/lib/workspace-route";

const unavailableStory = "The current story is unavailable for editing.";
const openCurrentStory = "Open current story";

function storyDescription(result: MergeReceipt) {
  return {
    requires_review:
      "Concord did not update the story. This workspace requires context review.",
    story_changed:
      "The story changed after implementation started. Concord left it unchanged.",
    write_failed: "Concord could not confirm the story update.",
    unchanged: "Concord did not update the linked story.",
    updated: `Concord recorded the merge in ${result.linkedStoryPath}.`,
    already_recorded: "The story already records this merge.",
    not_linked: "No story is linked to this pull request.",
  }[result.storyOutcome];
}

function followUpPath(result: MergeReceipt, canEdit: boolean) {
  return canEdit &&
    result.linkedStoryPath?.startsWith("context/product/") &&
    result.storyOutcome !== "updated" &&
    result.storyOutcome !== "already_recorded"
    ? result.linkedStoryPath
    : null;
}

function editableStory(detail?: GetApiWorkspacesWorkspaceIdArtifact200 | null) {
  return (
    detail?.sourceStatus === "current" &&
    detail.indexStatus === "current" &&
    detail.artifact.type === "story" &&
    detail.artifact.id &&
    detail.artifact.title &&
    detail.artifact.status
  );
}

function draftReference(receipt: MergeReceipt, mergeSha?: string | null) {
  return {
    mergePr: receipt.pullRequestNumber,
    mergeRevision: receipt.mergeCommitSha ?? mergeSha ?? undefined,
  };
}

export function DeliveryMergeReceipt({
  workspaceId,
  receipt,
  mergeSha,
}: {
  workspaceId: string;
  receipt: MergeReceipt;
  mergeSha?: string | null | undefined;
}) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const { data: workspace } = useWorkspace(workspaceId);
  const path = followUpPath(
    receipt,
    !!workspace?.actions.includes("product.use"),
  );
  const detail = useGetApiWorkspacesWorkspaceIdArtifact(
    workspaceId,
    { path: path ?? "" },
    { query: { enabled: !!path, retry: false } },
  );
  return (
    <p className="mt-2 text-sm text-muted-foreground">
      {storyDescription(receipt)}{" "}
      {path &&
        !detail.isPending &&
        (editableStory(detail.data) && !detail.isError ? (
          <Link
            to="/$workspaceSlug/artifacts/$"
            params={{ workspaceSlug, _splat: path }}
            search={draftReference(receipt, mergeSha)}
            className="font-medium text-primary hover:underline"
          >
            {openCurrentStory}
          </Link>
        ) : (
          unavailableStory
        ))}
    </p>
  );
}

export function useMergeReceipt(workspaceId: string) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const { data: workspace } = useWorkspace(workspaceId);
  return async (result: MergeReceipt) => {
    const path = followUpPath(
      result,
      !!workspace?.actions.includes("product.use"),
    );
    const description = storyDescription(result);
    const receipt = toast.add({
      title: `Merged PR #${result.pullRequestNumber}${result.mergeCommitSha ? ` at ${result.mergeCommitSha.slice(0, 8)}` : ""}.`,
      description,
      timeout: path ? 0 : undefined,
    });
    if (!path) return;
    const detail = await client
      .fetchQuery(
        getGetApiWorkspacesWorkspaceIdArtifactQueryOptions(
          workspaceId,
          { path },
          { query: { retry: false, staleTime: 0 } },
        ),
      )
      .catch(() => null);
    if (!editableStory(detail)) {
      toast.update(receipt, {
        description: `${description} ${unavailableStory}`,
        timeout: 5000,
      });
      return;
    }
    toast.update(receipt, {
      timeout: 0,
      description: description + " Open the current story to edit a draft.",
      actionProps: {
        children: openCurrentStory,
        onClick: () => {
          toast.close(receipt);
          void navigate({
            to: "/$workspaceSlug/artifacts/$",
            params: { workspaceSlug, _splat: path },
            search: draftReference(result),
          });
        },
      },
    });
  };
}
