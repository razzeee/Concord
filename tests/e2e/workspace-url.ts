import type { Page } from "@playwright/test";

export async function workspaceUrl(page: Page, workspaceId: string) {
  const response = await page.request.get("/api/workspaces");
  if (!response.ok())
    throw new Error(`Workspace list returned ${response.status()}`);
  const workspaces: { id: string; slug: string }[] = await response.json();
  const workspace = workspaces.find(({ id }) => id === workspaceId);
  if (!workspace) throw new Error(`Workspace ${workspaceId} is not visible`);
  return `/${workspace.slug}`;
}

export function artifactUrl(
  workspace: string,
  path: string,
  revision?: string,
) {
  return `${workspace}/artifacts/${path.split("/").map(encodeURIComponent).join("/")}${revision ? `?${new URLSearchParams({ rev: revision })}` : ""}`;
}
