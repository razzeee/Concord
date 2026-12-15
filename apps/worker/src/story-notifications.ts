import { publicStoryNotificationJobSchema } from "@concord/contracts";
import {
  type createDatabase,
  publicStoryFollows as follows,
  publicStoryRevisions as revisions,
  publicStoryNotifications as notifications,
  publicStoryVisible,
  users,
} from "@concord/database";
import { and, eq, isNull } from "drizzle-orm";

export async function deliverStoryNotification(
  db: ReturnType<typeof createDatabase>["db"],
  input: unknown,
) {
  const job = publicStoryNotificationJobSchema.parse(input);
  const eligible = db
    .select({ followId: follows.id, revision: revisions.id })
    .from(follows)
    .innerJoin(users, eq(users.id, follows.userId))
    .innerJoin(
      revisions,
      and(
        eq(revisions.storyId, follows.storyId),
        eq(revisions.workspaceId, follows.workspaceId),
      ),
    )
    .where(
      and(
        eq(follows.id, job.followId),
        eq(revisions.id, job.revision),
        eq(revisions.storyId, job.storyId),
        eq(revisions.workspaceId, job.workspaceId),
        publicStoryVisible(),
        isNull(users.deletedAt),
        isNull(users.deactivatedAt),
        eq(users.suspended, false),
      ),
    )
    .for("share");
  const delivered = await db
    .insert(notifications)
    .select(eligible)
    .onConflictDoNothing()
    .returning();
  return delivered.length === 1;
}
