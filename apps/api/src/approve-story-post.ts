import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { recordAudit } from "@werkli/audit";
import { eligibleWorkspaceFollow } from "@werkli/auth/federation";
import { type createDatabase, federatedStories } from "@werkli/database";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Post = typeof federatedStories.$inferSelect;

export async function approveStoryPost(
  tx: Transaction,
  workspaceId: string,
  requestId: string,
  existing: Post | undefined,
  fields: Pick<
    Post,
    | "storyId"
    | "actor"
    | "revision"
    | "approvedBy"
    | "identityVersion"
    | "title"
    | "summary"
    | "permalink"
  >,
) {
  const id = existing?.id ?? randomUUID();
  if (existing) {
    await tx
      .update(federatedStories)
      .set({
        ...fields,
        updatedAt: sql`greatest(clock_timestamp(), coalesce(updated_at, approved_at) + interval '1 millisecond')`,
      })
      .where(eq(federatedStories.id, id));
    await tx.execute(sql`
      update story_deliveries set is_update = is_update or story_deliveries.attempts > 0,
        status='pending', attempts=0, next_attempt=now()
      from workspace_follows
      where post_id=${id} and follow_id=workspace_follows.id
        and status <> 'cancelled' and ${eligibleWorkspaceFollow()}
    `);
  } else {
    await tx.insert(federatedStories).values({
      ...fields,
      id,
      objectUri: `${fields.actor}/stories/${id}`,
      audience: "https://www.w3.org/ns/activitystreams#Public",
    });
    await tx.execute(sql`
      insert into story_deliveries(post_id,follow_id)
      select ${id}, id from workspace_follows
      where workspace_id=${workspaceId} and ${eligibleWorkspaceFollow()}
    `);
  }
  await recordAudit(tx, {
    workspaceId,
    actorId: fields.approvedBy,
    requestId,
    action: existing ? "federation.story_updated" : "federation.story_shared",
    targetType: "federated_story",
    targetId: id,
    outcome: "succeeded",
    metadata: { revision: fields.revision },
  });
  return { ...fields, id };
}
