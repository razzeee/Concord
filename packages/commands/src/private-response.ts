import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
} from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  interactiveThreads,
  workspaceAgentProfiles,
  workspaceMemberships,
  workspaces,
  type commandRequests,
  type commandReviews,
  type createDatabase,
} from "@concord/database";
import type { Capability } from "@concord/contracts";
import { decideWorkspaceAction } from "@concord/policy";

type Database = ReturnType<typeof createDatabase>["db"];
type Command = typeof commandRequests.$inferSelect;

export async function canDeliverPrivateResponse(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  command: Command,
  responder: string,
  lock = true,
) {
  const request = command.privateRequest;
  if (
    !request ||
    responder === command.requestedByUserId ||
    request.expectedDigest !== command.digest ||
    command.workbenchCapture ||
    command.requestedDestination ||
    command.requestedSecretName
  )
    return false;
  const query = tx
    .select({
      roles: workspaceMemberships.roles,
      capabilities: workspaces.capabilities,
      archived: workspaces.archivedAt,
    })
    .from(interactiveThreads)
    .innerJoin(workspaces, eq(workspaces.id, interactiveThreads.workspaceId))
    .innerJoin(
      workspaceMemberships,
      eq(workspaceMemberships.workspaceId, workspaces.id),
    )
    .innerJoin(
      workspaceAgentProfiles,
      eq(workspaceAgentProfiles.id, interactiveThreads.agentProfileId),
    )
    .where(
      and(
        eq(interactiveThreads.id, request.threadId),
        eq(interactiveThreads.status, "active"),
        eq(workspaces.id, command.workspaceId),
        eq(workspaceMemberships.userId, responder),
        eq(workspaceAgentProfiles.workspaceId, command.workspaceId),
        eq(workspaceAgentProfiles.scope, "workspace_bot"),
        eq(workspaceAgentProfiles.enabled, true),
      ),
    );
  const [access] = await (lock ? query.for("share") : query);
  return (
    !!access &&
    (["reviews.manage", "engineering.use"] as const).every(
      (action) =>
        decideWorkspaceAction(
          access.roles,
          access.capabilities as Capability[],
          action,
          access.archived !== null,
        ).outcome === "allow",
    )
  );
}

export function responseKey(
  encoded: string,
  command: Command,
  review: typeof commandReviews.$inferSelect,
  expiresAt: Date,
) {
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32) throw Error("command_secret_unavailable");
  return createHmac("sha256", key)
    .update(
      JSON.stringify([
        "concord:private-command-response:v1",
        command.workspaceId,
        command.id,
        command.digest,
        command.privateRequest!.threadId,
        command.privateRequest!.purpose,
        command.requestedByUserId,
        review.reviewerUserId,
        review.id,
        review.consumingOperationId,
        expiresAt,
      ]),
    )
    .digest();
}

export function sealResponse(key: Buffer, value: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  return Buffer.concat([
    nonce,
    cipher.update(value),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64");
}

export function openResponse(key: Buffer, ciphertext: string) {
  const bytes = Buffer.from(ciphertext, "base64");
  const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  cipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([
    cipher.update(bytes.subarray(12, -16)),
    cipher.final(),
  ]);
}
