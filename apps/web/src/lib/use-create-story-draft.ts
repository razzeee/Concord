import { useNavigate, useRouterState } from "@tanstack/react-router";
import type { GetApiWorkspacesWorkspaceIdGapScansScanId200IdeasItem } from "@/api/generated/models";
import { useWorkspaceSlug } from "@/lib/workspace-route";
import { createUuid } from "@/lib/uuid";

export function useCreateStoryDraft(
  workspaceId: string | undefined,
  idea?: GetApiWorkspacesWorkspaceIdGapScansScanId200IdeasItem,
) {
  const navigate = useNavigate();
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const isPending = useRouterState({ select: (state) => state.isLoading });
  return {
    canCreate: Boolean(workspaceId),
    isPending,
    create: () =>
      navigate({
        to: "/$workspaceSlug/changes/$editId",
        params: { workspaceSlug, editId: createUuid() },
        ...(idea && { state: { productIdea: idea } }),
      }),
  };
}
