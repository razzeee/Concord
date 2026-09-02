import type { WorkspaceAction, WorkspaceRole } from "@concord/contracts";

const roleActions: Record<WorkspaceRole, WorkspaceAction[]> = {
  owner: ["workspace.view", "workspace.setup", "members.manage", "repositories.manage", "product.use", "design.use", "delivery.use", "engineering.use", "reviews.manage"],
  product_contributor: ["workspace.view", "product.use"],
  designer: ["workspace.view", "design.use"],
  engineer: ["workspace.view", "delivery.use", "engineering.use"],
  reviewer: ["workspace.view", "reviews.manage"],
  viewer: ["workspace.view"],
};

export function roleAllowsAction(role: WorkspaceRole, action: WorkspaceAction) {
  return roleActions[role].includes(action);
}

export function getRoleActions(role: WorkspaceRole) {
  return roleActions[role];
}
