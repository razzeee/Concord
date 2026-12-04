import type { WorkspaceAction, WorkspaceRole } from "@concord/contracts";

const roleActions: Record<WorkspaceRole, WorkspaceAction[]> = {
  admin: [
    "workspace.view",
    "workspace.setup",
    "members.manage",
    "repositories.manage",
    "product.use",
    "design.use",
    "delivery.use",
    "engineering.use",
    "reviews.manage",
  ],
  product_owner: ["workspace.view", "product.use"],
  designer: ["workspace.view", "design.use"],
  engineer: [
    "workspace.view",
    "delivery.use",
    "engineering.use",
    "reviews.manage",
  ],
  viewer: ["workspace.view"],
};

export function roleAllowsAction(role: WorkspaceRole, action: WorkspaceAction) {
  return roleActions[role].includes(action);
}

export function getRoleActions(role: WorkspaceRole) {
  return roleActions[role];
}

export function getRolesForAction(action: WorkspaceAction): WorkspaceRole[] {
  return (Object.entries(roleActions) as [WorkspaceRole, WorkspaceAction[]][])
    .filter(([, actions]) => actions.includes(action))
    .map(([role]) => role);
}
