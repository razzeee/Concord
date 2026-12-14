import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

async function retainedBytes(path: string): Promise<number> {
  try {
    const stat = await lstat(path);
    if (stat.isFile()) return stat.size;
    if (!stat.isDirectory()) return 0;
    let bytes = 0;
    for (const name of await readdir(path)) {
      if (!name.endsWith(".tmp"))
        bytes += await retainedBytes(join(path, name));
    }
    return bytes;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return 0;
    throw error;
  }
}

export async function workspaceStorage(workspaceId: string) {
  const root =
    process.env.CONCORD_ARTIFACT_DIR?.trim() || "/var/lib/concord-artifacts";
  const bytes =
    (await retainedBytes(join(root, "workspaces", workspaceId))) +
    (await retainedBytes(join(root, "penpot", workspaceId)));
  const warning =
    process.env.CONCORD_STORAGE_WARNINGS !== "true" || bytes < 900_000_000
      ? null
      : bytes < 1_000_000_000
        ? "near"
        : "reached";
  return { bytes, warning };
}
