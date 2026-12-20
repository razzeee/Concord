import type { OrganizationRole } from "@concord/contracts";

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
