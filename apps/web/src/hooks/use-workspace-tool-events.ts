import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import * as concord from "@/api/generated/concord";

export function useWorkspaceToolEvents(
  workspaceId: string,
  view: "catalog" | "thread" | "disclosures",
  refetch: () => void,
  enabled = true,
) {
  const client = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    const stream = new EventSource(
      concord.getGetApiWorkspacesWorkspaceIdEventsUrl(workspaceId),
      { withCredentials: true },
    );
    const refreshSearch = () =>
      void client.invalidateQueries({
        queryKey:
          concord.getGetApiWorkspacesWorkspaceIdWebSearchQueryKey(workspaceId),
      });
    const refresh = () => void refetch();
    stream.addEventListener("workspace.remote_catalog_changed", refresh);
    stream.addEventListener(
      "workspace.web_search_changed",
      view === "catalog" ? refreshSearch : refresh,
    );
    if (view === "disclosures")
      stream.addEventListener(
        "workspace.schedule_disclosures_changed",
        refresh,
      );
    stream.onopen = () => {
      refresh();
      if (view === "catalog") refreshSearch();
    };
    return () => stream.close();
  }, [workspaceId, view, refetch, enabled, client]);
}
