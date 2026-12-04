import * as concord from "@/api/generated/concord";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "@/components/ui/toast";
import { sessionOptions } from "@/lib/page-primitives";

export function useCreateStoryDraft(workspaceId: string | undefined) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const session = concord.useGetApiSession(sessionOptions);
  const mutation = concord.usePostApiWorkspacesWorkspaceIdStoriesDrafts({
    mutation: {
      onSuccess: async (draft, variables) => {
        await client.invalidateQueries({
          queryKey: concord.getGetApiWorkspacesWorkspaceIdStoriesDraftsQueryKey(
            variables.workspaceId,
          ),
        });
        await navigate({
          to: "/workspaces/$workspaceId/drafts/$draftId",
          params: { workspaceId: variables.workspaceId, draftId: draft.id },
        });
      },
      onError: (error) => {
        toast.add({
          type: "error",
          title: "Could not create story",
          description: error.message,
        });
      },
    },
  });

  const ownerEmail = session.data?.user.email;

  function create() {
    if (!workspaceId || !ownerEmail || mutation.isPending) return;
    mutation.mutate({
      workspaceId,
      data: {
        requestId: crypto.randomUUID(),
        artifact: {
          title: "",
          status: "proposed",
          owners: [ownerEmail],
          relationships: [],
          markdown: "## Description\n\n## Acceptance criteria\n",
        },
      },
    });
  }

  return {
    create,
    isPending: mutation.isPending,
    canCreate: Boolean(workspaceId && ownerEmail),
  };
}
