import { readdir, rm, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";

async function* walkFiles(dir: string): AsyncGenerator<string> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walkFiles(full);
    } else if (entry.isFile()) {
      yield full;
    }
  }
}

export function createObjectRetention(env: NodeJS.ProcessEnv, _bucket: string | undefined, prefix: string) {
  const rootDir = resolve((env.CONCORD_ARTIFACT_DIR ?? "/var/lib/concord-artifacts").trim());
  const cleanPrefix = prefix.replace(/^\/+|\/+$/g, "");
  const startDir = cleanPrefix ? resolve(rootDir, cleanPrefix) : rootDir;
  return {
    async *expired(cutoff: Date) {
      for await (const fullPath of walkFiles(startDir)) {
        try {
          const info = await stat(fullPath);
          if (info.mtime < cutoff) {
            const key = relative(rootDir, fullPath).split(sep).join("/");
            yield { key, etag: String(info.mtimeMs) };
          }
        } catch {
          // ignore files removed concurrently
        }
      }
    },
    async remove(key: string, _etag: string) {
      const target = resolve(rootDir, key.replace(/^\/+/, ""));
      if (!target.startsWith(`${rootDir}${sep}`)) return;
      await rm(target, { force: true });
    },
  };
}
