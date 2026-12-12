import {
  getGetApiWorkspacesWorkspaceIdEventsUrl,
  useGetApiWorkspacesWorkspaceIdForgeIssues,
} from "@/api/generated/concord";
import { useEffect } from "react";
import { browserForgeUrl } from "@/lib/git-forge";
import type { ForgeIssueSelection } from "@concord/contracts";

export function ForgeIssueLinks({
  workspaceId,
  selection,
}: {
  workspaceId: string;
  selection: ForgeIssueSelection;
}) {
  const { data, isError, refetch } = useGetApiWorkspacesWorkspaceIdForgeIssues(
    workspaceId,
    selection,
    { query: { retry: false, refetchInterval: 15_000 } },
  );
  useEffect(() => {
    if (selection.kind !== "story") return;
    const source = new EventSource(
      getGetApiWorkspacesWorkspaceIdEventsUrl(workspaceId),
      { withCredentials: true },
    );
    let pending: number | undefined;
    const refresh = () => {
      if (pending !== undefined) return;
      pending = window.setTimeout(() => {
        pending = undefined;
        void refetch();
      }, 50);
    };
    source.addEventListener("workbench.issues_changed", refresh);
    source.onopen = refresh;
    source.onerror = refresh;
    return () => {
      source.close();
      window.clearTimeout(pending);
    };
  }, [workspaceId, selection.kind, selection.id, refetch]);
  if (isError || !data?.issues?.length) return null;
  return (
    <nav
      aria-label="Linked issues"
      className="flex min-w-0 flex-wrap items-center gap-2 text-sm"
    >
      {data.issues.map(({ repository, number, url }) => (
        <a
          key={url}
          href={browserForgeUrl(url)}
          target="_blank"
          rel="noreferrer"
          className="break-all text-primary underline-offset-4 hover:underline"
        >
          {repository} issue #{number}
        </a>
      ))}
    </nav>
  );
}
