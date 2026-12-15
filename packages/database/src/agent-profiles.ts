import { and, asc, desc, eq, or } from "drizzle-orm";
import type { createDatabase } from "./index.js";
import { workspaceAgentProfiles } from "./schema.js";

export function loadEnabledAgentProfiles(
  db: Pick<ReturnType<typeof createDatabase>["db"], "select">,
  workspaceId: string,
  userId: string,
) {
  return db
    .select()
    .from(workspaceAgentProfiles)
    .where(
      and(
        eq(workspaceAgentProfiles.workspaceId, workspaceId),
        eq(workspaceAgentProfiles.enabled, true),
        or(
          eq(workspaceAgentProfiles.scope, "workspace_bot"),
          and(
            eq(workspaceAgentProfiles.scope, "user_agent"),
            eq(workspaceAgentProfiles.ownerUserId, userId),
          ),
        ),
      ),
    )
    .orderBy(
      desc(eq(workspaceAgentProfiles.scope, "user_agent")),
      asc(workspaceAgentProfiles.name),
      asc(workspaceAgentProfiles.id),
    );
}
