import { canChangeOrganizationRole } from "../src/organization-roles.ts";

type Role = "member" | "admin" | "owner" | null;

let owner: Role = "owner";
let alice: Role = "admin";
let bob: Role = "member";
let changedByMember = false;

export function changeRole(
  actor: "alice" | "bob",
  target: "owner" | "alice" | "bob",
  next: Role,
) {
  const role = actor === "alice" ? alice : bob;
  const current = target === "owner" ? owner : target === "alice" ? alice : bob;
  if (role === null || !canChangeOrganizationRole(role, current, next)) return;
  changedByMember = role === "member" && current !== next;
  if (target === "owner") owner = next;
  if (target === "alice") alice = next;
  if (target === "bob") bob = next;
}

export const ownershipIsUnchanged = () =>
  owner === "owner" && alice !== "owner" && bob !== "owner";

export const membersCannotChangeRoles = () => !changedByMember;
