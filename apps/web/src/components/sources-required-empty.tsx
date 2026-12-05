import { Link } from "@tanstack/react-router";
import { PlugIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { useWorkspace } from "@/lib/page-primitives";
import { useWorkspaceRoute } from "@/lib/workspace-route";

export function SourcesRequiredEmpty({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  const { workspaceId, workspaceSlug } = useWorkspaceRoute();
  const { data: workspace } = useWorkspace(workspaceId);
  const canSetup = Boolean(workspace?.actions.includes("workspace.setup"));
  return (
    <Empty variant="outline">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <PlugIcon />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>
          {canSetup
            ? description
            : `${description} Ask a workspace admin to connect it in Sources.`}
        </EmptyDescription>
      </EmptyHeader>
      {canSetup ? (
        <EmptyContent>
          <Link
            to="/$workspaceSlug/repositories"
            params={{ workspaceSlug }}
            className={buttonVariants({ size: "sm" })}
          >
            Open Sources
          </Link>
        </EmptyContent>
      ) : null}
    </Empty>
  );
}
