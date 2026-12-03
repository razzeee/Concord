import { randomUUID } from "node:crypto";
import { link, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { createObjectRetention } from "./object-retention.js";
import type { PenpotDocumentStorage } from "./penpot.js";

export async function createPenpotDocumentStorage(env: NodeJS.ProcessEnv = process.env): Promise<PenpotDocumentStorage> {
  const rootDir = resolve((env.CONCORD_ARTIFACT_DIR ?? "/var/lib/concord-artifacts").trim());
  return {
    retention: createObjectRetention(env, "penpot/"),
    async put(key, document) {
      const targetPath = resolve(rootDir, key.replace(/^\/+/, ""));
      if (!targetPath.startsWith(`${rootDir}${sep}`)) {
        throw new Error("Penpot snapshot document path is invalid");
      }
      const tmpPath = `${targetPath}.${randomUUID()}.tmp`;
      try {
        await mkdir(dirname(targetPath), { recursive: true });
        await writeFile(tmpPath, document, "utf8");
        await link(tmpPath, targetPath).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
        });
      } catch {
        throw new Error("Penpot snapshot document could not be stored");
      } finally {
        await rm(tmpPath, { force: true }).catch(() => {});
      }
    },
  };
}
