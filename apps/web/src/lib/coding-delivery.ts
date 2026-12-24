import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useDeliveryCache } from "@/components/board-moves";
import * as werkli from "@/api/generated/werkli";
import type { PostApiWorkspacesWorkspaceIdWorkbenchThreads201 } from "@/api/generated/models";
import { toast } from "@/components/ui/toast";
import { createUuid } from "@/lib/uuid";

export function useCodingDelivery(workspaceId: string) {
  const [codingRequestId] = useState(createUuid);
  const client = useQueryClient();
  const { invalidate } = useDeliveryCache(workspaceId);
  function published(path: string, reviewUrl?: string | null) {
    invalidate(path);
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
      onSuccess: (result, { data }) => published(data.path, result.reviewUrl),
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
    void client.invalidateQueries({
      queryKey: werkli.getGetApiWorkspacesWorkspaceIdWorkbenchThreadsQueryKey(
        workspaceId,
        { storyPath },
      ),
    });
    if (deliveryError) {
      invalidate(storyPath);
      failed(deliveryError, storyPath, storyRevision);
    } else published(storyPath, deliveryReviewUrl);
  }
  return { codingRequestId, report };
}
