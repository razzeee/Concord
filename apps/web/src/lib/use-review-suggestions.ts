import * as werkli from "@/api/generated/werkli";

export function useReviewSuggestions(
  workspaceId: string,
  reviewerId: string | undefined,
  visible = true,
) {
  return werkli.useGetApiWorkspacesWorkspaceIdSuggestions(workspaceId, {
    query: {
      queryKey: [
        ...werkli.getGetApiWorkspacesWorkspaceIdSuggestionsQueryKey(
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
