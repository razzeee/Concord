import type {
  AgentProfileScope,
  Capability,
  ContextPublicationMode,
  OrganizationRole,
  SystemAction,
  WorkspaceAction,
  WorkspaceRole,
} from "@concord/contracts";
import {
  getRoleActions,
  getRolesForAction,
  roleAllowsAction,
} from "@concord/auth/workspace-roles";

export { decideCommand } from "./commands.js";

export function canCreateWorkspaceOrOrganization(
  isAdministrator: boolean,
  policy?: string,
) {
  return isAdministrator || policy === undefined || policy === "everyone";
}

export function canManageOrganization(role: OrganizationRole | null) {
  return role === "owner" || role === "admin";
}

export function canDeleteWorkspace(
  personalOwner: boolean,
  role: OrganizationRole | null,
) {
  return personalOwner || role === "owner";
}

export function canChangeOrganizationRole(
  actor: OrganizationRole,
  current: OrganizationRole | null,
  next: OrganizationRole | null,
) {
  return (
    actor === "owner" ||
    (actor === "admin" && current !== "owner" && next !== "owner")
  );
}

export function workbenchProfileRestriction(
  profile: {
    scope: AgentProfileScope;
    ownerUserId: string | null;
    enabled: boolean;
  } | null,
  userId: string,
) {
  if (
    !profile ||
    (profile.scope === "user_agent" && profile.ownerUserId !== userId)
  )
    return "private";
  return profile.enabled ? undefined : "disabled";
}

const actionCapabilities: Record<WorkspaceAction, Capability> = {
  "workspace.view": "core",
  "workspace.setup": "core",
  "members.manage": "core",
  "repositories.manage": "core",
  "product.use": "product",
  "design.use": "design",
  "delivery.use": "delivery",
  "engineering.use": "core",
  "reviews.manage": "core",
  "schedules.manage": "core",
};

const archivedAllowedActions = new Set<WorkspaceAction>([
  "workspace.view",
  "workspace.setup",
]);

export function decideWorkspaceAction(
  roles: WorkspaceRole[] | null,
  capabilities: Capability[],
  action: WorkspaceAction,
  archived = false,
  organizationRole: OrganizationRole | null = null,
) {
  if (!roles?.length)
    return { outcome: "deny", reason: "membership_required" } as const;
  const management =
    canManageOrganization(organizationRole) &&
    (action === "workspace.setup" || action === "members.manage");
  if (!management && !roles.some((role) => roleAllowsAction(role, action)))
    return { outcome: "deny", reason: "role_forbidden" } as const;
  if (archived && !archivedAllowedActions.has(action))
    return { outcome: "deny", reason: "workspace_archived" } as const;
  if (!capabilities.includes(actionCapabilities[action]))
    return { outcome: "deny", reason: "capability_disabled" } as const;
  return { outcome: "allow" } as const;
}

export function getWorkspaceActions(
  roles: WorkspaceRole[],
  capabilities: Capability[],
  archived = false,
  organizationRole: OrganizationRole | null = null,
) {
  const actions = new Set(roles.flatMap(getRoleActions));
  if (canManageOrganization(organizationRole)) {
    actions.add("workspace.setup");
    actions.add("members.manage");
  }
  return [...actions].filter(
    (action) =>
      decideWorkspaceAction(
        roles,
        capabilities,
        action,
        archived,
        organizationRole,
      ).outcome === "allow",
  );
}

export function decideBrowserCheckRead(
  roles: WorkspaceRole[] | null,
  capabilities: Capability[],
) {
  const membership = decideWorkspaceAction(
    roles,
    capabilities,
    "workspace.view",
  );
  if (membership.outcome === "deny") return membership;
  return capabilities.includes("product")
    ? membership
    : ({ outcome: "deny", reason: "capability_disabled" } as const);
}

export function decideAnalysisRead(
  roles: WorkspaceRole[] | null,
  capabilities: Capability[],
) {
  const reviewDecision = decideWorkspaceAction(
    roles,
    capabilities,
    "reviews.manage",
    false,
  );
  if (reviewDecision.outcome === "allow") return reviewDecision;
  return decideWorkspaceAction(roles, capabilities, "engineering.use", false);
}

export function getRolesAllowingAction(
  action: WorkspaceAction,
): WorkspaceRole[] {
  return getRolesForAction(action);
}

export function decideSystemAction(
  isAdministrator: boolean,
  _action: SystemAction,
) {
  return isAdministrator
    ? ({ outcome: "allow" } as const)
    : ({ outcome: "deny", reason: "role_forbidden" } as const);
}

export function decideContextPublication(mode: ContextPublicationMode) {
  return mode === "forge_review"
    ? ({ outcome: "approval_required" } as const)
    : ({ outcome: "allow" } as const);
}
