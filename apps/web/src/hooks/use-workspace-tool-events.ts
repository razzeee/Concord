import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import * as werkli from "@/api/generated/werkli";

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
      werkli.getGetApiWorkspacesWorkspaceIdEventsUrl(workspaceId),
      { withCredentials: true },
    );
    const refreshSearch = () =>
      void client.invalidateQueries({
        queryKey:
          werkli.getGetApiWorkspacesWorkspaceIdWebSearchQueryKey(workspaceId),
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
