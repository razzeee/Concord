import { formatHandle } from "@werkli/auth";
import { createHmac } from "node:crypto";
import type { ContextDraftConflict } from "@werkli/contracts";
import {
  type createDatabase,
  federationHandles,
  organizationMemberships,
  users,
  workspaceMemberships,
  workspaceOwners,
} from "@werkli/database";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { ExtensionHttpError } from "./extension-http-error.js";

type Database = ReturnType<typeof createDatabase>["db"];
type SqlExecutor =
  Database | Parameters<Parameters<Database["transaction"]>[0]>[0];

export async function validateOwnerHandles(db: SqlExecutor, owners: string[]) {
  const addresses = new Set(
    owners
      .map((owner) => owner.trim().toLowerCase())
      .filter((owner) => owner.startsWith("@")),
  );
  if (!addresses.size) return;
  const handles = await db
    .select({
      handle: federationHandles.handle,
      origin: federationHandles.origin,
    })
    .from(federationHandles)
    .where(
      and(
        isNull(federationHandles.userId),
        isNull(federationHandles.personalActorId),
        inArray(
          federationHandles.handle,
          [...addresses].map((owner) => owner.split("@")[1]!),
        ),
      ),
    );
  if (
    handles.some(({ handle, origin }) =>
      addresses.has(formatHandle(handle, origin)),
    )
  )
    throw new ExtensionHttpError(
      422,
      "invalid_owners",
      "Choose a personal Handle. A workspace cannot own a document.",
    );
}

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

export async function personalHandle(db: SqlExecutor, userId: string) {
  const [identity] = await db
    .select({
      handle: federationHandles.handle,
      origin: federationHandles.origin,
    })
    .from(federationHandles)
    .where(eq(federationHandles.userId, userId));
  return identity && formatHandle(identity.handle, identity.origin);
}

export async function activeAssignees(
  db: SqlExecutor,
  workspaceId: string,
  refs: string[],
) {
  if (!refs.length) return [];
  const accounts = await db
    .select({
      handle: federationHandles.handle,
      origin: federationHandles.origin,
    })
    .from(users)
    .innerJoin(federationHandles, eq(users.id, federationHandles.userId))
    .where(workspaceAccounts(db, workspaceId));
  const members = new Set(
    accounts.map(({ handle, origin }) => formatHandle(handle, origin)),
  );
  return [
    ...new Set(
      refs.map((ref) => ref.toLowerCase()).filter((ref) => members.has(ref)),
    ),
  ];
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
    if (!owner.includes("@") || /^@[^@\s]+@[^@\s]+$/.test(owner)) return owner;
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
    async restore(selection: string[], stored: string[]) {
      await validateOwnerHandles(db, selection);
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
