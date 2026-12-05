import type { Workspace } from "@concord/contracts";

export function canImportWorkspaceCode(
  workspace: Workspace | undefined,
): boolean {
  return Boolean(workspace?.actions.includes("repositories.manage"));
}

export function canImportWorkspaceStories(
  workspace: Workspace | undefined,
): boolean {
  return Boolean(
    workspace?.capabilities.includes("product") &&
    workspace?.actions.includes("product.use"),
  );
}

export function canImportWorkspace(workspace: Workspace | undefined): boolean {
  return (
    canImportWorkspaceCode(workspace) || canImportWorkspaceStories(workspace)
  );
}
