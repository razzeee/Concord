import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { createObjectRetention } from "./object-retention.js";
import type { PenpotDocumentStorage } from "./penpot.js";

export async function createPenpotDocumentStorage(env: NodeJS.ProcessEnv = process.env): Promise<PenpotDocumentStorage> {
  const rootDir = resolve((env.CONCORD_ARTIFACT_DIR ?? "/var/lib/concord-artifacts").trim());
  return {
    retention: createObjectRetention(env, "local", "penpot/"),
    async put(key, document) {
      const targetPath = resolve(rootDir, key.replace(/^\/+/, ""));
      if (!targetPath.startsWith(`${rootDir}${sep}`)) {
        throw new Error("Penpot snapshot document path is invalid");
      }
      await mkdir(dirname(targetPath), { recursive: true });
      const tmpPath = `${targetPath}.${randomUUID()}.tmp`;
      try {
        await writeFile(tmpPath, document, "utf8");
        await rename(tmpPath, targetPath);
      } catch {
        await rm(tmpPath, { force: true }).catch(() => {});
        throw new Error("Penpot snapshot document could not be stored");
      }
    },
  };
}
