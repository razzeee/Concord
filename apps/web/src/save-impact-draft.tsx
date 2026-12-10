import * as concord from "@/api/generated/concord";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { Capability } from "@concord/contracts";
import { Button } from "@/components/ui/button";
import { useWorkspaceSlug } from "@/lib/workspace-route";

export type ImpactDraftContext = {
  workspaceId: string;
  owners: string[];
  capabilities: Capability[];
};

export function SaveImpactDraft({
  context,
  target,
  title,
  markdown,
}: {
  context: ImpactDraftContext;
  target: string;
  title: string;
  markdown: () => string;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { workspaceId, owners, capabilities } = context;
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const save = concord.usePostApiWorkspacesWorkspaceIdImpactReportsDrafts({
    mutation: {
      onSuccess: async (draft) => {
        await queryClient.invalidateQueries({
          queryKey:
            concord.getGetApiWorkspacesWorkspaceIdDraftsQueryKey(workspaceId),
        });
        await navigate({
          to: "/$workspaceSlug/drafts/$draftNumber",
          params: { workspaceSlug, draftNumber: String(draft.number) },
        });
      },
    },
  });
  function submitSave() {
    save.mutate({
      workspaceId,
      data: {
        target,
        title,
        owners,
        capabilities,
        markdown: markdown(),
      },
    });
  }
  return (
    <>
      <Button type="button" disabled={save.isPending} onClick={submitSave}>
        Save impact report as draft
      </Button>
      {save.isError && <p role="alert">{save.error.message}</p>}
    </>
  );
}
