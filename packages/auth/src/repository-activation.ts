import { and, eq, sql } from "drizzle-orm";
import {
  type createDatabase,
  gitForgeConnections,
  legacyRepositorySources,
  organizationMemberships,
  repositoryAccessSources,
  workspaceMemberships,
  workspaceOwners,
  workspaces,
} from "@concord/database";
import { verifyRepositoryAccess } from "./repository-access.js";

type Database = ReturnType<typeof createDatabase>["db"];

export async function activateRepositoryAccess(
  db: Database,
  workspaceId: string,
  forgeId: string,
  generation: number,
  mappings: ReadonlyMap<string, number>,
) {
  return db.transaction(async (tx) => {
    await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .for("update");
    const [forge] = await tx
      .select()
      .from(gitForgeConnections)
      .where(
        and(
          eq(gitForgeConnections.workspaceId, workspaceId),
          eq(gitForgeConnections.id, forgeId),
          eq(gitForgeConnections.generation, generation),
          eq(gitForgeConnections.managed, false),
        ),
      )
      .for("share");
    if (!forge) throw new Error("Git host changed");
    const staged = await tx
      .select()
      .from(legacyRepositorySources)
      .where(eq(legacyRepositorySources.workspaceId, workspaceId))
      .for("update");
    if (
      !staged.length ||
      [...mappings.keys()].some(
        (id) =>
          !staged.some((row) => row.id === id && !row.externalRepositoryId),
      )
    )
      throw new Error("Source selection changed");
    for (const row of staged) {
      const externalRepositoryId =
        row.externalRepositoryId || mappings.get(row.id);
      if (
        !externalRepositoryId ||
        !Number.isSafeInteger(externalRepositoryId) ||
        externalRepositoryId < 1 ||
        (row.provider && row.provider !== forge.provider) ||
        (row.baseUrl && row.baseUrl !== forge.baseUrl)
      )
        throw new Error("Repository identity unresolved");
      await tx
        .insert(repositoryAccessSources)
        .values({
          workspaceId,
          url: row.url,
          provider: forge.provider,
          baseUrl: forge.baseUrl,
          externalRepositoryId,
        })
        .onConflictDoNothing();
    }
    const members = await tx
      .select({ id: workspaceMemberships.userId })
      .from(workspaceMemberships)
      .where(eq(workspaceMemberships.workspaceId, workspaceId))
      .for("share");
    const inherited = await tx
      .select({ id: organizationMemberships.userId })
      .from(workspaceOwners)
      .innerJoin(
        organizationMemberships,
        eq(
          organizationMemberships.organizationId,
          workspaceOwners.organizationId,
        ),
      )
      .where(eq(workspaceOwners.workspaceId, workspaceId))
      .for("share");
    const participants = new Set(
      [...members, ...inherited].map(({ id }) => id),
    );
    if (!participants.size) throw new Error("Workspace membership unverified");
    for (const userId of participants) {
      if (!(await verifyRepositoryAccess(tx, userId, workspaceId)))
        throw new Error("Repository access unverified");
    }
    await tx.execute(sql`
      update context_drafts d set independently_authored=true
      where d.workspace_id=${workspaceId} and not d.independently_authored
        and d.status='draft' and not d.review_input_only
        and d.updated_at=d.created_at and d.last_saved_by_user_id is null
        and d.base_content is null and d.merge_receipt_id is null
        and d.artifact->>'type' in ('story','feature','requirement')
        and d.path like 'context/product/%'
        and exists (
          select 1 from audit_events a
          where a.workspace_id=d.workspace_id and a.actor_id=d.created_by_user_id
            and a.target_type='context_draft' and a.target_id=d.id::text
            and a.action='context_draft.created' and a.outcome='succeeded'
            and a.created_at=d.created_at
            and a.metadata=jsonb_build_object('path',d.path,'baseRevision',d.base_revision)
        )
    `);
    await tx
      .delete(legacyRepositorySources)
      .where(eq(legacyRepositorySources.workspaceId, workspaceId));
    return staged.length;
  });
}
