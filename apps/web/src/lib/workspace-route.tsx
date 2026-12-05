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
  "mcp",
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

function mapLegacyPathQueryRoute(
  workspaceSlug: string,
  section: "artifacts" | "code",
  params: URLSearchParams,
  suffixHash: string,
): string {
  const targetPath = params.get("path") ?? "";
  params.delete("path");
  const rev = params.get("revision");
  if (rev) {
    params.delete("revision");
    params.set("rev", rev);
  }
  const q = params.toString();
  const base = targetPath
    ? `/${workspaceSlug}/${section}/${encodeRepoPath(targetPath)}`
    : `/${workspaceSlug}/${section}`;
  return `${base}${q ? `?${q}` : ""}${suffixHash}`;
}

export function mapLegacyWorkspaceRedirect(
  workspaceSlug: string,
  splat: string,
  rawSearch: string,
  hash: string,
): string {
  const params = new URLSearchParams(
    rawSearch.startsWith("?") ? rawSearch.slice(1) : rawSearch,
  );
  const cleanSplat = splat.replace(/^\/+|\/+$/g, "");
  const suffixHash = hash ? (hash.startsWith("#") ? hash : `#${hash}`) : "";
  if (!cleanSplat) {
    const q = params.toString();
    return `/${workspaceSlug}${q ? `?${q}` : ""}${suffixHash}`;
  }
  if (
    cleanSplat === "modules/product" ||
    cleanSplat === "modules/design" ||
    cleanSplat === "modules/delivery"
  ) {
    const mod = cleanSplat.slice("modules/".length);
    const q = params.toString();
    return `/${workspaceSlug}/${mod}${q ? `?${q}` : ""}${suffixHash}`;
  }
  if (cleanSplat === "artifact") {
    return mapLegacyPathQueryRoute(
      workspaceSlug,
      "artifacts",
      params,
      suffixHash,
    );
  }
  if (cleanSplat === "code/file") {
    return mapLegacyPathQueryRoute(workspaceSlug, "code", params, suffixHash);
  }
  if (cleanSplat === "agentsview") {
    params.set("tab", "usage");
    const q = params.toString();
    return `/${workspaceSlug}/agents${q ? `?${q}` : ""}${suffixHash}`;
  }
  if (cleanSplat === "workbench") {
    const thread = params.get("thread");
    if (thread) {
      params.delete("thread");
      const q = params.toString();
      return `/${workspaceSlug}/workbench/${encodeURIComponent(thread)}${q ? `?${q}` : ""}${suffixHash}`;
    }
  }
  const q = params.toString();
  return `/${workspaceSlug}/${cleanSplat}${q ? `?${q}` : ""}${suffixHash}`;
}
