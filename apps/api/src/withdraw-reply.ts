import type { withdrawReplySchema } from "@werkli/contracts";
import {
  type createDatabase,
  replyRemovals as removals,
  remoteReplies as replies,
  remoteWorkspaceFollows as follows,
  storyComments as comments,
  storyReplyDeliveries as deliveries,
} from "@werkli/database";
import { and, eq, isNotNull, sql, type SQLWrapper } from "drizzle-orm";
import type { z } from "zod";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export function removalStatus(uri: SQLWrapper) {
  return sql<string>`(select case
    when bool_or(status='failed') then 'failed'
    when bool_or(status='pending') then 'pending'
    when count(*)>0 then 'sent' else 'local' end
    from reply_removals where object_uri=${uri})`;
}

export async function withdrawReply(
  tx: Transaction,
  userId: string,
  { id, source, retry }: z.infer<typeof withdrawReplySchema>,
) {
  async function retryFailed(objectUri: string) {
    const updated = await tx
      .update(removals)
      .set({ status: "pending" })
      .where(
        and(
          eq(removals.userId, userId),
          eq(removals.objectUri, objectUri),
          eq(removals.status, "failed"),
        ),
      )
      .returning({ recipient: removals.recipient });
    return updated.length ? 204 : 409;
  }
  if (source === "home") {
    const [target] = await tx
      .select({
        reply: replies,
        recipient: follows.actor,
        inbox: follows.inbox,
      })
      .from(replies)
      .innerJoin(follows, eq(follows.id, replies.followId))
      .where(
        and(
          eq(replies.id, id),
          eq(follows.userId, userId),
          isNotNull(replies.delivery),
        ),
      )
      .for("update");
    if (!target) return 404;
    const { reply, recipient, inbox } = target;
    if (retry) return retryFailed(reply.objectUri);
    if (reply.deletedAt) return 204;
    await tx
      .update(replies)
      .set({
        content: "",
        deletedAt: new Date(),
        delivery: reply.delivery === "queued" ? "failed" : reply.delivery,
      })
      .where(eq(replies.id, id));
    await tx
      .update(replies)
      .set({ delivery: "failed" })
      .where(
        and(
          eq(replies.followId, reply.followId),
          eq(replies.parent, reply.objectUri),
          eq(replies.delivery, "queued"),
        ),
      );
    await tx
      .insert(removals)
      .values({ userId, objectUri: reply.objectUri, recipient, inbox });
    return 204;
  }
  const [comment] = await tx
    .select()
    .from(comments)
    .where(
      and(
        eq(comments.id, id),
        eq(comments.authorId, userId),
        isNotNull(comments.personalActor),
      ),
    )
    .for("update");
  if (!comment?.objectUri) return 404;
  const objectUri = comment.objectUri;
  if (retry) return retryFailed(objectUri);
  if (comment.remoteDeletedAt) return 204;
  await tx
    .update(comments)
    .set({
      text: "",
      status: "hidden",
      reviewed: false,
      remoteDeletedAt: new Date(),
    })
    .where(eq(comments.id, id));
  const targets = await tx
    .update(deliveries)
    .set({
      status: sql`case when ${deliveries.status}='sent' then 'sent' else 'cancelled' end`,
    })
    .where(eq(deliveries.commentId, id))
    .returning();
  for (const { actor, inbox } of targets) {
    if (inbox)
      await tx.insert(removals).values({
        userId,
        workspaceId: comment.workspaceId,
        objectUri,
        recipient: actor,
        inbox,
      });
  }
  return 204;
}
