import { createHmac } from "node:crypto";
import type { ContextDraftConflict } from "@concord/contracts";
import {
  type createDatabase,
  organizationMemberships,
  users,
  workspaceMemberships,
  workspaceOwners,
} from "@concord/database";
import { and, eq, inArray, isNull, or } from "drizzle-orm";

type Database = ReturnType<typeof createDatabase>["db"];
type SqlExecutor =
  Database | Parameters<Parameters<Database["transaction"]>[0]>[0];

export function workspaceAccounts(db: SqlExecutor, workspaceId: string) {
  const direct = db
    .select({ id: workspaceMemberships.userId })
    .from(workspaceMemberships)
    .where(eq(workspaceMemberships.workspaceId, workspaceId));
  const inherited = db
    .select({ id: organizationMemberships.userId })
    .from(organizationMemberships)
    .innerJoin(
      workspaceOwners,
      eq(
        workspaceOwners.organizationId,
        organizationMemberships.organizationId,
      ),
    )
    .where(eq(workspaceOwners.workspaceId, workspaceId));
  return and(
    isNull(users.deletedAt),
    or(inArray(users.id, direct), inArray(users.id, inherited)),
  );
}

export async function documentOwners(
  db: SqlExecutor,
  workspaceId: string,
  secret: string,
) {
  const accounts = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(workspaceAccounts(db, workspaceId));
  const idsByEmail = new Map(
    accounts.map(({ email, id }) => [email.toLowerCase(), id]),
  );
  const publicRef = (owner: string) => {
    if (!owner.includes("@")) return owner;
    const email = owner.trim().toLowerCase();
    const id = idsByEmail.get(email);
    if (id) return id;
    const reference = createHmac("sha256", secret)
      .update(JSON.stringify(["document-owner", workspaceId, email]))
      .digest("hex");
    return `legacy-owner:${reference}`;
  };
  const project = (owners: string[]) => [...new Set(owners.map(publicRef))];
  const artifact = <T extends { owners: string[] }>(value: T): T => ({
    ...value,
    owners: project(value.owners),
  });
  const conflictValue = (
    field: ContextDraftConflict["field"],
    value: unknown,
  ): unknown => {
    if (
      field === "artifact" &&
      value &&
      typeof value === "object" &&
      "owners" in value
    )
      return { ...value, owners: conflictValue("owners", value.owners) };
    if (
      field === "owners" &&
      Array.isArray(value) &&
      value.every((owner) => typeof owner === "string")
    )
      return project(value);
    return value;
  };
  return {
    publicRef,
    project,
    artifact,
    conflicts(conflicts: ContextDraftConflict[]) {
      return conflicts.map(({ field, base, draft, current }) => ({
        field,
        base: conflictValue(field, base),
        draft: conflictValue(field, draft),
        current: conflictValue(field, current),
      }));
    },
    restore(selection: string[], stored: string[]) {
      const byRef = new Map<string, string[]>();
      for (const owner of stored) {
        const ref = publicRef(owner);
        const originals = byRef.get(ref) ?? [];
        originals.push(owner);
        byRef.set(ref, originals);
      }
      return selection.flatMap((owner) => byRef.get(owner) ?? [owner]);
    },
  };
}
