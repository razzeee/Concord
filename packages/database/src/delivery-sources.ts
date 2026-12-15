import { and, eq, inArray, isNull, or } from "drizzle-orm";
import type { createDatabase } from "./index.js";
import {
  gitForgeConnections as forge,
  repositoryConnections as repo,
} from "./schema.js";

export function deliverySources(
  db: Pick<ReturnType<typeof createDatabase>["db"], "select">,
  workspaceId: string,
  ids: string[],
) {
  return db
    .select({ id: repo.id, url: repo.url, generation: repo.sourceGeneration })
    .from(repo)
    .leftJoin(
      forge,
      and(
        eq(forge.id, repo.gitForgeConnectionId),
        eq(forge.workspaceId, workspaceId),
      ),
    )
    .where(
      and(
        eq(repo.workspaceId, workspaceId),
        inArray(repo.id, ids),
        inArray(repo.kind, ["application", "primary_application"]),
        eq(repo.status, "current"),
        isNull(repo.deletedAt),
        isNull(repo.pendingUrl),
        or(isNull(repo.gitForgeConnectionId), eq(forge.status, "current")),
      ),
    );
}
