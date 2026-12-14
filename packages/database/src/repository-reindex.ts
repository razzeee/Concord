import { createHash } from "node:crypto";
import type { ContextReindexJob } from "@concord/contracts";
import { sql } from "drizzle-orm";
import type { createDatabase } from "./index.js";
import { jobOutbox, repositoryConnections } from "./schema.js";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export async function enqueueRepositoryReindex(
  tx: Transaction,
  repository: Pick<
    typeof repositoryConnections.$inferSelect,
    "id" | "workspaceId" | "kind" | "generation"
  >,
  revision: string,
  redispatch = true,
  requestedByUserId?: string,
  action: ContextReindexJob["action"] = "repositories.manage",
) {
  const queue =
    repository.kind === "context" ? "context-reindex" : "application-reindex";
  const hash = createHash("sha256")
    .update(`${queue}:${repository.id}:${revision}`)
    .digest("hex");
  const variant = ((Number.parseInt(hash[16]!, 16) & 0x3) | 0x8).toString(16);
  const operationId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-${variant}${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  const payload = {
    ...(requestedByUserId && { requestedByUserId, action }),
    workspaceId: repository.workspaceId,
    connectionId: repository.id,
    generation: repository.generation,
    revision,
    operationId,
  };
  await tx
    .insert(jobOutbox)
    .values({ id: operationId, queue, payload })
    .onConflictDoUpdate({
      target: jobOutbox.id,
      set: { queue, payload, dispatchedAt: null },
      setWhere: sql`${redispatch} or ${jobOutbox.payload} <> ${JSON.stringify(payload)}::jsonb`,
    });
}
