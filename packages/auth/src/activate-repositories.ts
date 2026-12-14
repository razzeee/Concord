import { and, eq } from "drizzle-orm";
import {
  createDatabase,
  legacyRepositorySources as sources,
  gitForgeConnections as hosts,
} from "@concord/database";
import { activateRepositoryAccess } from "./repository-activation.js";

const [action = "check", workspaceId, forgeId, generation, ...entries] =
  process.argv.slice(2);
const { db, pool } = createDatabase();
try {
  if (action === "check") {
    const pending = await db
      .select({
        workspaceId: sources.workspaceId,
        sourceId: sources.id,
        repositoryId: sources.externalRepositoryId,
        forgeId: hosts.id,
        generation: hosts.generation,
      })
      .from(sources)
      .leftJoin(
        hosts,
        and(
          eq(hosts.workspaceId, sources.workspaceId),
          eq(hosts.managed, false),
        ),
      );
    console.log(JSON.stringify(pending));
    if (pending.length) process.exitCode = 1;
  } else if (action === "activate" && workspaceId && forgeId && generation) {
    const mappings = new Map(
      entries.map((entry) => {
        const [source, id, ...rest] = entry.split(":");
        if (!source || !id || rest.length) throw new Error("Invalid mapping");
        return [source, Number(id)] as const;
      }),
    );
    if (mappings.size !== entries.length) throw new Error("Duplicate source");
    const count = await activateRepositoryAccess(
      db,
      workspaceId,
      forgeId,
      Number(generation),
      mappings,
    );
    console.log(`Activated ${count} sources.`);
  } else throw new Error("Invalid action");
} catch {
  console.error(
    "Could not verify the selection and member access. Check the host, source IDs and personal accounts.",
  );
  process.exitCode = 1;
} finally {
  await pool.end();
}
