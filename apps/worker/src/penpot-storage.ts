import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, mkdir, open, rm, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { createObjectRetention } from "./object-retention.js";
import type { PenpotDocumentStorage } from "./penpot.js";

export async function createPenpotDocumentStorage(
  env: NodeJS.ProcessEnv = process.env,
): Promise<PenpotDocumentStorage> {
  const rootDir = resolve(
    (env.CONCORD_ARTIFACT_DIR ?? "/var/lib/concord-artifacts").trim(),
  );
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
        await link(tmpPath, targetPath).catch(
          async (error: NodeJS.ErrnoException) => {
            if (error.code !== "EEXIST") throw error;
            const existing = await open(
              targetPath,
              constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
            );
            try {
              const info = await existing.stat();
              const expected = Buffer.from(document);
              if (
                !info.isFile() ||
                info.size !== expected.length ||
                !(await existing.readFile()).equals(expected)
              )
                throw error;
            } finally {
              await existing.close();
            }
          },
        );
      } catch {
        throw new Error("Penpot snapshot document could not be stored");
      } finally {
        await rm(tmpPath, { force: true }).catch(() => {});
      }
    },
  };
}
