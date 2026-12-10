import { and, eq, exists, inArray, isNull, lt, or } from "drizzle-orm";
import { readSkillAdoptions } from "@concord/contracts";
import type { createDatabase } from "./index.js";
import {
  repositoryConnections,
  repositoryRevisions,
  workspaceAgentSkills,
} from "./schema.js";

type Database = ReturnType<typeof createDatabase>["db"];

export async function hasActiveLegacySkills(
  db: Pick<Database, "select">,
  workspaceId: string,
) {
  const [row] = await db
    .select({ id: workspaceAgentSkills.id })
    .from(workspaceAgentSkills)
    .where(visibleWorkspaceSkills(db, workspaceId))
    .limit(1);
  return Boolean(row);
}

export async function retireAdoptedSkills(
  db: Pick<Database, "update">,
  workspaceId: string,
  files: readonly { path: string; content: string }[],
) {
  const ids = Object.keys(readSkillAdoptions(files));
  if (!ids.length) return;
  await db
    .update(workspaceAgentSkills)
    .set({ retiredAt: new Date() })
    .where(
      and(
        eq(workspaceAgentSkills.workspaceId, workspaceId),
        isNull(workspaceAgentSkills.retiredAt),
        inArray(workspaceAgentSkills.id, ids),
      ),
    );
}

export function visibleWorkspaceSkills(
  db: Pick<Database, "select">,
  workspaceId: string,
  revision?: string | null,
  connectionId?: string | null,
) {
  const historical = revision
    ? exists(
        db
          .select({ id: repositoryRevisions.id })
          .from(repositoryRevisions)
          .innerJoin(
            repositoryConnections,
            and(
              eq(repositoryConnections.id, repositoryRevisions.connectionId),
              eq(
                repositoryConnections.sourceGeneration,
                repositoryRevisions.sourceGeneration,
              ),
            ),
          )
          .where(
            and(
              eq(repositoryConnections.workspaceId, workspaceId),
              eq(repositoryConnections.kind, "context"),
              isNull(repositoryConnections.deletedAt),
              connectionId
                ? eq(repositoryConnections.id, connectionId)
                : undefined,
              eq(repositoryRevisions.revision, revision),
              lt(
                repositoryRevisions.synchronizedAt,
                workspaceAgentSkills.retiredAt,
              ),
            ),
          ),
      )
    : undefined;
  return and(
    eq(workspaceAgentSkills.workspaceId, workspaceId),
    or(isNull(workspaceAgentSkills.retiredAt), historical),
  );
}
