import { createHash } from "node:crypto";
import { type createDatabase, replyTombstones } from "@werkli/database";
import { eq, sql } from "drizzle-orm";

type Database = ReturnType<typeof createDatabase>["db"];

export async function replyDeleted(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  inbox: "workspace" | "personal",
  recipient: string,
  actor: string,
  object: string,
  activity: "Create" | "Delete",
) {
  const identityHash = createHash("sha256")
    .update(JSON.stringify([inbox, recipient, actor, object]))
    .digest("hex");
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${identityHash}, 0))`,
  );
  if (activity === "Delete") {
    await tx
      .insert(replyTombstones)
      .values({ identityHash })
      .onConflictDoNothing();
    return true;
  }
  const [deleted] = await tx
    .select()
    .from(replyTombstones)
    .where(eq(replyTombstones.identityHash, identityHash));
  return !!deleted;
}
