import * as concord from "@/api/generated/concord";

export function useReviewSuggestions(
  workspaceId: string,
  reviewerId: string | undefined,
  visible = true,
) {
  return concord.useGetApiWorkspacesWorkspaceIdSuggestions(workspaceId, {
    query: {
      queryKey: [
        ...concord.getGetApiWorkspacesWorkspaceIdSuggestionsQueryKey(
          workspaceId,
        ),
        reviewerId,
      ],
      enabled: visible && !!reviewerId,
      gcTime: 0,
      staleTime: 0,
      retry: false,
      refetchInterval: visible && reviewerId ? 15000 : false,
    },
  });
}
