import { useNavigate, useRouterState } from "@tanstack/react-router";
import type { GetApiWorkspacesWorkspaceIdGapScansScanId200IdeasItem } from "@/api/generated/models";
import { useWorkspaceSlug } from "@/lib/workspace-route";
import { createUuid } from "@/lib/uuid";
import { productSearch } from "@/story-order";

export function useCreateStoryDraft(
  workspaceId: string | undefined,
  idea?: GetApiWorkspacesWorkspaceIdGapScansScanId200IdeasItem,
) {
  const navigate = useNavigate();
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const isPending = useRouterState({ select: (state) => state.isLoading });
  const inStories = useRouterState({
    select: (state) => state.location.pathname === `/${workspaceSlug}/product`,
  });
  return {
    canCreate: Boolean(workspaceId),
    isPending,
    create: () =>
      navigate({
        to: "/$workspaceSlug/changes/$editId",
        params: { workspaceSlug, editId: createUuid() },
        search: inStories ? productSearch : {},
        ...(idea && { state: { productIdea: idea } }),
      }),
  };
}
