import { and, eq, arrayOverlaps, ne } from "drizzle-orm";
import { type createDatabase, workspaceMemberships } from "@concord/database";
import { getRolesAllowingAction } from "@concord/policy";

type Database = Omit<ReturnType<typeof createDatabase>["db"], "$client">;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export async function hasOtherCommandReviewer(
  tx: Transaction,
  workspaceId: string,
  excludedUserId: string,
) {
  const reviewerRoles = getRolesAllowingAction("reviews.manage");
  if (reviewerRoles.length === 0) return false;
  const [otherReviewer] = await tx
    .select({ userId: workspaceMemberships.userId })
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        arrayOverlaps(workspaceMemberships.roles, reviewerRoles),
        ne(workspaceMemberships.userId, excludedUserId),
      ),
    )
    .limit(1);
  return Boolean(otherReviewer);
}
