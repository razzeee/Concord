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
    "schedules.manage",
  ],
  product_owner: ["workspace.view", "product.use", "schedules.manage"],
  designer: ["workspace.view", "design.use", "schedules.manage"],
  engineer: [
    "workspace.view",
    "delivery.use",
    "engineering.use",
    "reviews.manage",
    "schedules.manage",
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
