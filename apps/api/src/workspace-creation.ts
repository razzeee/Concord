import {
  createWorkspaceSchema,
  type CreateWorkspace,
} from "@concord/contracts";
import { eq, sql } from "drizzle-orm";
import { recordAudit } from "@concord/audit";
import {
  jobOutbox,
  sessionEvents,
  workspaceMemberships,
  workspaceProvisioning,
  workspaces,
  pilotInstallations,
  pilotFixtureReceipts,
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
  allocated?: { workspaceId: string; operationId: string },
) {
  const parsed = createWorkspaceSchema.parse(input);
  const [created] = await tx
    .insert(workspaces)
    .values({ ...parsed, ...(allocated ? { id: allocated.workspaceId } : {}) })
    .returning();
  if (!created) throw Error("workspace_creation_failed");
  const operationId = allocated?.operationId ?? crypto.randomUUID();
  await tx
    .insert(workspaceMemberships)
    .values({ workspaceId: created.id, userId: actorId, role: "admin" });
  await recordAudit(tx, {
    workspaceId: created.id,
    actorId,
    action: "workspace.created",
    targetType: "workspace",
    targetId: created.id,
    requestId,
    outcome: "succeeded",
    metadata: { capabilities: parsed.capabilities },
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
    role: (typeof workspaceMemberships.$inferInsert)["role"];
    actorId: string;
    requestId: string;
  },
) {
  await tx.insert(workspaceMemberships).values({
    workspaceId: input.workspaceId,
    userId: input.userId,
    role: input.role,
  });
  await recordAudit(tx, {
    workspaceId: input.workspaceId,
    actorId: input.actorId,
    action: "workspace.member_added",
    targetType: "user",
    targetId: input.userId,
    requestId: input.requestId,
    outcome: "succeeded",
    metadata: { newRole: input.role },
  });
}

export async function createPilotWorkspace(
  tx: Transaction,
  installationId: string,
  fixtureId: string,
  createIfMissing = true,
) {
  if (
    ![installationId, fixtureId].every((value) => /^[a-f0-9-]{36}$/.test(value))
  )
    throw Error("pilot_fixture_id_invalid");
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`pilot-fixture:${fixtureId}`},0))`,
  );
  const [installation] = await tx
    .select()
    .from(pilotInstallations)
    .where(eq(pilotInstallations.id, installationId))
    .for("share");
  if (
    !installation?.administratorId ||
    !installation.reviewerId ||
    !["initializing", "normal", "restoring"].includes(installation.phase)
  )
    throw Error("pilot_fixture_installation_unavailable");
  const [receipt] = await tx
    .select()
    .from(pilotFixtureReceipts)
    .where(eq(pilotFixtureReceipts.id, fixtureId));
  if (receipt) {
    if (
      receipt.installationId !== installationId ||
      receipt.kind !== "workspace" ||
      typeof receipt.identity.workspaceId !== "string"
    )
      throw Error("pilot_fixture_receipt_changed");
    const [workspace] = await tx
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, receipt.identity.workspaceId));
    const members = workspace
      ? await tx
          .select()
          .from(workspaceMemberships)
          .where(eq(workspaceMemberships.workspaceId, workspace.id))
      : [];
    if (
      !workspace ||
      workspace.slug !== `pilot-${fixtureId}` ||
      !members.some(
        (member) =>
          member.userId === installation.administratorId &&
          member.role === "admin",
      ) ||
      !members.some(
        (member) =>
          member.userId === installation.reviewerId &&
          member.role === "engineer",
      )
    )
      throw Error("pilot_fixture_identity_changed");
    return receipt.identity;
  }
  if (!createIfMissing) throw Error("pilot_fixture_receipt_missing");
  const workspace = await createWorkspace(
    tx,
    {
      name: "Concord pilot",
      slug: `pilot-${fixtureId}`,
      capabilities: ["core"],
    },
    installation.administratorId,
    fixtureId,
    true,
    { workspaceId: fixtureId, operationId: fixtureId },
  );
  await addWorkspaceMembership(tx, {
    workspaceId: workspace.id,
    userId: installation.reviewerId,
    role: "engineer",
    actorId: installation.administratorId,
    requestId: fixtureId,
  });
  const identity = {
    workspaceId: workspace.id,
    administratorId: installation.administratorId,
    reviewerId: installation.reviewerId,
    slug: workspace.slug,
  };
  await tx
    .insert(pilotFixtureReceipts)
    .values({ id: fixtureId, installationId, kind: "workspace", identity });
  return identity;
}
