import { useGetApiWorkspacesWorkspaceIdForgeIssues } from "@/api/generated/concord";
import { browserForgeUrl } from "@/lib/git-forge";
import type { ForgeIssueSelection } from "@concord/contracts";

export function ForgeIssueLinks({
  workspaceId,
  selection,
}: {
  workspaceId: string;
  selection: ForgeIssueSelection;
}) {
  const { data } = useGetApiWorkspacesWorkspaceIdForgeIssues(
    workspaceId,
    selection,
    { query: { refetchInterval: selection.kind === "story" ? 15000 : false } },
  );
  if (!data?.issues?.length) return null;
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
