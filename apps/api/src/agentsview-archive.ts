import { constants } from "node:fs";
import { copyFile, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import {
  analysisSessions,
  createDatabase,
  interactiveThreads,
  workspaces,
} from "@concord/database";

export async function prepareAgentsViewArchive(
  databaseUrl: string,
  root: string,
  workspaceId: string,
) {
  const destination = join(root, "scoped-agentsview", workspaceId);
  await mkdir(destination, { recursive: true });
  const { db, pool } = createDatabase(databaseUrl);
  try {
    const [workspace] = await db
      .select({ slug: workspaces.slug })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    if (!workspace) return;
    for (const [directory, table] of [
      [workspaceId, interactiveThreads],
      [workspace.slug, analysisSessions],
    ] as const) {
      const source = join(root, "agentsview-pi", directory);
      const files = await readdir(source, { withFileTypes: true }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return [];
          throw error;
        },
      );
      if (!files.length) continue;
      const sessions = await db
        .select({ id: table.id })
        .from(table)
        .where(eq(table.workspaceId, workspaceId));
      const names = new Set(sessions.map((session) => `${session.id}.jsonl`));
      for (const file of files) {
        if (!file.isFile() || !names.has(file.name)) continue;
        try {
          await copyFile(
            join(source, file.name),
            join(destination, file.name),
            constants.COPYFILE_EXCL,
          );
        } catch (error) {
          if (!(
            error instanceof Error &&
            "code" in error &&
            error.code === "EEXIST"
          ))
            throw error;
        }
      }
    }
  } finally {
    await pool.end();
  }
}
