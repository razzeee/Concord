import * as concord from "@/api/generated/concord";
import { idSchema } from "@concord/contracts";
import { createContext, useContext } from "react";

export type WorkspaceRouteInfo = {
  workspaceId: string;
  workspaceSlug: string;
};

export const WorkspaceRouteContext = createContext<WorkspaceRouteInfo | null>(
  null,
);

export function useWorkspaceRoute(): WorkspaceRouteInfo {
  const ctx = useContext(WorkspaceRouteContext);
  if (!ctx) {
    throw new Error(
      "useWorkspaceRoute must be used inside a workspace route layout",
    );
  }
  return ctx;
}

export function useWorkspaceSlug(workspaceId?: string): string {
  const ctx = useContext(WorkspaceRouteContext);
  const { data: workspaces } = concord.useGetApiWorkspaces({
    query: { enabled: !ctx && Boolean(workspaceId) },
  });
  if (ctx && (!workspaceId || ctx.workspaceId === workspaceId)) {
    return ctx.workspaceSlug;
  }
  const matched = workspaceId
    ? workspaces?.find((w) => w.id === workspaceId)
    : undefined;
  return matched?.slug ?? ctx?.workspaceSlug ?? workspaceId ?? "";
}

export const AGENTS_TABS = [
  "providers",
  "usage",
  "skills",
  "prompts",
  "connections",
] as const;

export type AgentsTab = (typeof AGENTS_TABS)[number];

export function isAgentsTab(value: unknown): value is AgentsTab {
  return (
    typeof value === "string" &&
    (AGENTS_TABS as readonly string[]).includes(value)
  );
}

export function isUuid(value: string): boolean {
  return idSchema.safeParse(value).success;
}

export function encodeRepoPath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}
