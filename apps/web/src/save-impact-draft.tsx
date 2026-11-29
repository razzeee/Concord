import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { Capability } from "@concord/contracts";
import { Button } from "@/components/ui/button";
import { createUuid } from "@/lib/uuid";

export type ImpactDraftContext = {
  workspaceId: string;
  owners: string[];
  capabilities: Capability[];
  api: <T>(path: string, init?: RequestInit) => Promise<T>;
};

export function SaveImpactDraft({ context, target, title, markdown }: {
  context: ImpactDraftContext; target: string; title: string; markdown: () => string;
}) {
  const navigate = useNavigate();
  const { workspaceId, owners, capabilities, api } = context;
  const save = useMutation({ mutationFn: () => {
    const id = `impact-${target}-${createUuid()}`;
    return api<{ id: string }>(`/api/workspaces/${workspaceId}/drafts`, { method: "POST", body: JSON.stringify({
      path: `context/delivery/impact-reviews/${id}.md`,
      artifact: { id, type: "impact-review", title, status: "proposed", owners, capabilities,
        relationships: [{ type: "depends-on", target }], markdown: markdown() },
    }) });
  }, onSuccess: draft => navigate({ to: "/workspaces/$workspaceId/drafts/$draftId", params: { workspaceId, draftId: draft.id } }) });
  return <>
    <Button type="button" disabled={save.isPending} onClick={() => save.mutate()}>Save impact report as draft</Button>
    {save.isError && <p role="alert">{save.error.message}</p>}
  </>;
}
