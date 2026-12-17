import { useNavigate } from "@tanstack/react-router";
import * as concord from "@/api/generated/concord";
import { Button } from "@/components/ui/button";
import { useWorkspace } from "@/lib/page-primitives";
import { useWorkspaceRoute } from "@/lib/workspace-route";

type Props = {
  workspaceId: string;
  documents?: readonly { artifactId: string; authoritative: boolean }[];
};

export type GapScanSetup = { documentIds?: string[] };
type ScanStatus =
  concord.GetApiWorkspacesWorkspaceIdGapScansScanIdQueryResult["status"];

export const gapScanStatusLabels = {
  queued: "Scan queued",
  running: "Scanning",
  completed: "Scan complete",
  failed: "Scan failed",
  partial: "Partial results",
  cancelled: "Scan cancelled",
} satisfies Record<ScanStatus, string>;

export function isGapScanActive(status: ScanStatus) {
  return status === "queued" || status === "running";
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    gapScanSetup?: GapScanSetup | undefined;
  }
}

export function canScanGaps(
  workspace: ReturnType<typeof useWorkspace>["data"],
) {
  return Boolean(
    workspace?.aiValidationEnabled &&
    !workspace.archivedAt &&
    workspace.actions.includes("product.use"),
  );
}

export function useGapScanHistory(workspaceId: string, enabled: boolean) {
  return concord.useGetApiWorkspacesWorkspaceIdGapScans(workspaceId, {
    query: {
      enabled,
      refetchInterval: (query) =>
        query.state.data?.some(({ status }) => isGapScanActive(status))
          ? 2000
          : false,
    },
  });
}

export function FindGaps({ workspaceId, documents }: Props) {
  const { workspaceSlug } = useWorkspaceRoute();
  const navigate = useNavigate();
  const { data: workspace } = useWorkspace(workspaceId);
  const enabled = canScanGaps(workspace);
  const history = useGapScanHistory(workspaceId, enabled);
  if (!enabled) return null;
  const latest = history.data?.[0];
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-auto flex-col gap-0.5"
      onClick={() =>
        void navigate({
          to: "/$workspaceSlug/gaps/scans/new",
          params: { workspaceSlug },
          state: {
            gapScanSetup: documents
              ? {
                  documentIds: documents
                    .filter((document) => document.authoritative)
                    .map((document) => document.artifactId),
                }
              : {},
          },
        })
      }
    >
      Find gaps
      <span
        role="status"
        className="text-xs text-muted-foreground empty:hidden"
      >
        {latest && gapScanStatusLabels[latest.status]}
      </span>
    </Button>
  );
}
