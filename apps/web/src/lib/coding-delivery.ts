import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import * as werkli from "@/api/generated/werkli";
import type { PostApiWorkspacesWorkspaceIdWorkbenchThreads201 } from "@/api/generated/models";
import { toast } from "@/components/ui/toast";
import { createUuid } from "@/lib/uuid";

export function useCodingDelivery(workspaceId: string) {
  const [codingRequestId] = useState(createUuid);
  const client = useQueryClient();
  function published(reviewUrl?: string | null) {
    void client.invalidateQueries({
      queryKey:
        werkli.getGetApiWorkspacesWorkspaceIdArtifactQueryKey(workspaceId),
    });
    if (reviewUrl) {
      toast({
        title: "Story delivery awaits review",
        duration: Infinity,
        action: {
          label: "Open review",
          onAction: () => {
            window.open(reviewUrl, "_blank", "noopener,noreferrer");
          },
        },
      });
    } else toast({ title: "Story delivery updated" });
  }
  const retry = werkli.usePostApiWorkspacesWorkspaceIdStoriesDelivery({
    mutation: {
      onSuccess: (result) => published(result.reviewUrl),
      onError: (error, { data }) =>
        failed(error.message, data.path, data.baseRevision),
    },
  });
  function failed(description: string, path: string, baseRevision: string) {
    const notice = toast({
      title: "Thread created. Check Story delivery.",
      description,
      duration: Infinity,
      action: {
        label: "Retry delivery",
        onAction: () => {
          toast.dismiss(notice);
          retry.mutate({
            workspaceId,
            data: { path, baseRevision, action: "start" },
          });
        },
      },
    });
  }
  function report({
    storyPath,
    storyRevision,
    deliveryError,
    deliveryReviewUrl,
  }: PostApiWorkspacesWorkspaceIdWorkbenchThreads201) {
    if (!storyPath || !storyRevision) return;
    if (deliveryError) failed(deliveryError, storyPath, storyRevision);
    else published(deliveryReviewUrl);
  }
  return { codingRequestId, report };
}
