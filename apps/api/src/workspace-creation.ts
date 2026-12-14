import {
  createWorkspaceSchema,
  type CreateWorkspace,
} from "@concord/contracts";
import { recordAudit } from "@concord/audit";
import { and, eq } from "drizzle-orm";
import {
  jobOutbox,
  sessionEvents,
  workspaceMemberships,
  workspaceInvitations,
  workspaceOwners,
  workspaceProvisioning,
  workspaces,
  type createDatabase,
} from "@concord/database";

type Transaction = Parameters<
  Parameters<ReturnType<typeof createDatabase>["db"]["transaction"]>[0]
>[0];

export async function createWorkspace(
  tx: Transaction,
  input: CreateWorkspace,
  actorId: string,
  requestId: string,
  provisioningEnabled: boolean,
) {
  const { organizationId, ...parsed } = createWorkspaceSchema.parse(input);
  const [created] = await tx.insert(workspaces).values(parsed).returning();
  if (!created) throw Error("workspace_creation_failed");
  const operationId = crypto.randomUUID();
  await tx.insert(workspaceOwners).values({
    workspaceId: created.id,
    userId: organizationId ? null : actorId,
    organizationId,
  });
  if (!organizationId)
    await tx
      .insert(workspaceMemberships)
      .values({ workspaceId: created.id, userId: actorId, roles: ["admin"] });
  await recordAudit(tx, {
    workspaceId: created.id,
    actorId,
    action: "workspace.created",
    targetType: "workspace",
    targetId: created.id,
    requestId,
    outcome: "succeeded",
    metadata: { capabilities: parsed.capabilities, organizationId },
  });
  await tx.insert(sessionEvents).values({
    workspaceId: created.id,
    type: "workspace.created",
    payload: { name: created.name, actorId },
  });
  await tx.insert(jobOutbox).values({
    id: operationId,
    queue: "workspace-created",
    payload: {
      workspaceId: created.id,
      operationId,
      requestedByUserId: actorId,
      action: "workspace.setup",
    },
  });
  if (provisioningEnabled)
    await tx.insert(workspaceProvisioning).values({
      workspaceId: created.id,
      operationId,
      requestedByUserId: actorId,
    });
  return created;
}

export async function addWorkspaceMembership(
  tx: Transaction,
  input: {
    workspaceId: string;
    userId: string;
    roles: (typeof workspaceMemberships.$inferInsert)["roles"];
    actorId: string;
    requestId: string;
  },
) {
  await tx.insert(workspaceMemberships).values({
    workspaceId: input.workspaceId,
    userId: input.userId,
    roles: input.roles,
  });
  await tx
    .delete(workspaceInvitations)
    .where(
      and(
        eq(workspaceInvitations.workspaceId, input.workspaceId),
        eq(workspaceInvitations.userId, input.userId),
      ),
    );
  await recordAudit(tx, {
    workspaceId: input.workspaceId,
    actorId: input.actorId,
    action: "workspace.member_added",
    targetType: "user",
    targetId: input.userId,
    requestId: input.requestId,
    outcome: "succeeded",
    metadata: {
      newRoles: input.roles,
      selfGrant: input.actorId === input.userId,
    },
  });
}
