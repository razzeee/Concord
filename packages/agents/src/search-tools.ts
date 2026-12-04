import type { Context } from "@earendil-works/chord/context";
import { defineTool } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { bool, num, obj, opt, str } from "@earendil-works/pi-schema";

const SEARCH_EXCLUDED_DIRS = new Set([".git", "node_modules"]);
const MAX_GREP_FILE_BYTES = 1_048_576;
const MAX_GREP_OUTPUT_BYTES = 32_768;
const MAX_GREP_LINE_CHARS = 500;

function toolText(text: string) {
  return { output: [{ type: "text" as const, text }] };
}

function toolError(text: string) {
  return { output: [{ type: "text" as const, text }], isError: true };
}

function clampLimit(
  value: number | undefined,
  fallback: number,
  max: number,
): number {
  return Math.max(1, Math.min(max, Math.floor(value ?? fallback)));
}

function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, "/");
  let re = "^";
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]!;
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        i += 1;
        if (normalized[i + 1] === "/") {
          i += 1;
          re += "(?:.*/)?";
        } else {
          re += ".*";
        }
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      re += "[^/]";
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  re += "$";
  return new RegExp(re);
}

function matchesGlobPattern(relativePath: string, pattern: string): boolean {
  const normalizedPath = relativePath.replace(/\\/g, "/");
  const trimmed = pattern.trim().replace(/^\.\//, "");
  if (!trimmed) return true;
  const regex = globToRegExp(trimmed);
  if (trimmed.includes("/")) return regex.test(normalizedPath);
  const basename = normalizedPath.slice(normalizedPath.lastIndexOf("/") + 1);
  return regex.test(basename) || regex.test(normalizedPath);
}

async function requireEnvPath(
  env: ExecutionEnv | undefined,
  rawPath: string | undefined,
  context: Context,
): Promise<
  { ok: true; env: ExecutionEnv; path: string } | { ok: false; error: string }
> {
  if (!env) return { ok: false, error: "Execution environment unavailable." };
  const target = rawPath?.trim() || ".";
  const abs = await env.absolutePath(target, context);
  if (!abs.ok) return { ok: false, error: abs.error.message };
  return { ok: true, env, path: abs.value };
}

async function listWorkspaceEntries(
  env: ExecutionEnv,
  baseDir: string,
  context: Context,
  maxEntries = 20_000,
): Promise<
  | {
      ok: true;
      entries: Array<{ path: string; kind: "file" | "directory" | "symlink" }>;
      truncated: boolean;
    }
  | { ok: false; error: string }
> {
  if (env.listFiles) {
    const listed = await env.listFiles(
      baseDir,
      {
        hidden: false,
        gitignore: true,
        exclude: [...SEARCH_EXCLUDED_DIRS],
        maxEntries,
      },
      context,
    );
    if (listed.ok) {
      return {
        ok: true,
        entries: listed.value.entries,
        truncated: listed.value.truncated,
      };
    }
    if (listed.error.code !== "not_supported") {
      return { ok: false, error: listed.error.message };
    }
  }

  const entries: Array<{
    path: string;
    kind: "file" | "directory" | "symlink";
  }> = [];
  let truncated = false;
  const queue: Array<{ abs: string; rel: string }> = [
    { abs: baseDir, rel: "" },
  ];

  while (queue.length > 0 && !truncated) {
    const current = queue.shift()!;
    const dir = await env.listDir(current.abs, context);
    if (!dir.ok) {
      if (current.rel === "") return { ok: false, error: dir.error.message };
      continue;
    }
    const sorted = [...dir.value].sort((a, b) => a.name.localeCompare(b.name));
    for (const item of sorted) {
      if (item.name.startsWith(".") || SEARCH_EXCLUDED_DIRS.has(item.name)) {
        continue;
      }
      const rel = current.rel ? `${current.rel}/${item.name}` : item.name;
      entries.push({ path: rel, kind: item.kind });
      if (entries.length >= maxEntries) {
        truncated = true;
        break;
      }
      if (item.kind === "directory") {
        queue.push({ abs: item.path, rel });
      }
    }
  }

  return { ok: true, entries, truncated };
}

export function createLsTool() {
  return defineTool({
    name: "ls",
    description:
      "List files and subdirectories in a directory (read-only). Directories end with '/'.",
    parameters: obj({
      path: opt(
        str({
          description:
            "Directory path (relative to worktree or absolute). Defaults to '.'.",
        }),
      ),
      limit: opt(
        num({
          description:
            "Maximum number of entries to return (default 200, max 500).",
        }),
      ),
    }),
    replay: "safe",
    async execute(args, api, context) {
      const target = await requireEnvPath(api.env, args.path, context);
      if (!target.ok) return toolError(target.error);
      const listed = await target.env.listDir(target.path, context);
      if (!listed.ok) return toolError(listed.error.message);

      const limit = clampLimit(args.limit, 200, 500);
      const sorted = [...listed.value].sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      const shown = sorted
        .slice(0, limit)
        .map((entry) =>
          entry.kind === "directory" ? `${entry.name}/` : entry.name,
        );
      if (shown.length === 0) return toolText("(empty directory)");
      const suffix =
        sorted.length > limit
          ? `\n... (${sorted.length - limit} more entries truncated)`
          : "";
      return toolText(`${shown.join("\n")}${suffix}`);
    },
  });
}

export function createFindTool() {
  return defineTool({
    name: "find",
    description:
      "Find files and directories matching an optional glob pattern (e.g. '**/*.ts', '*.json') in the repository (read-only; skips .git and node_modules, and respects .gitignore when supported by the environment).",
    parameters: obj({
      pattern: opt(
        str({ description: "Glob pattern to match file paths or basenames." }),
      ),
      path: opt(
        str({ description: "Base directory to search. Defaults to '.'." }),
      ),
      limit: opt(
        num({
          description:
            "Maximum number of matches to return (default 200, max 500).",
        }),
      ),
    }),
    replay: "safe",
    async execute(args, api, context) {
      const target = await requireEnvPath(api.env, args.path, context);
      if (!target.ok) return toolError(target.error);
      const walked = await listWorkspaceEntries(
        target.env,
        target.path,
        context,
      );
      if (!walked.ok) return toolError(walked.error);

      const limit = clampLimit(args.limit, 200, 500);
      const matches: string[] = [];
      let totalMatched = 0;
      for (const entry of walked.entries) {
        if (args.pattern && !matchesGlobPattern(entry.path, args.pattern)) {
          continue;
        }
        totalMatched += 1;
        if (matches.length < limit) {
          matches.push(
            entry.kind === "directory" ? `${entry.path}/` : entry.path,
          );
        }
      }
      if (matches.length === 0) return toolText("No matching files found.");
      const truncatedNote =
        totalMatched > limit || walked.truncated
          ? "\n... (results truncated; narrow path or pattern)"
          : "";
      return toolText(`${matches.join("\n")}${truncatedNote}`);
    },
  });
}

export function createGrepTool() {
  return defineTool({
    name: "grep",
    description:
      "Search file contents for a regular expression or literal string (read-only; skips .git and node_modules, and respects .gitignore when supported by the environment). Returns matching lines as path:line:text.",
    parameters: obj({
      pattern: str({
        description: "Regular expression or literal string to search for.",
      }),
      path: opt(
        str({
          description: "File or directory path to search. Defaults to '.'.",
        }),
      ),
      glob: opt(
        str({
          description:
            "Optional glob filter for file paths (e.g. '*.ts', 'src/**/*.tsx').",
        }),
      ),
      ignoreCase: opt(
        bool({ description: "Case-insensitive matching when true." }),
      ),
      literal: opt(
        bool({
          description:
            "Treat pattern as exact literal text instead of a regex.",
        }),
      ),
      limit: opt(
        num({
          description:
            "Maximum number of matching lines to return (default 100, max 300).",
        }),
      ),
    }),
    replay: "safe",
    async execute(args, api, context) {
      if (!args.pattern) return toolError("Search pattern must not be empty.");

      let matcher: RegExp;
      try {
        const source = args.literal
          ? args.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
          : args.pattern;
        matcher = new RegExp(source, args.ignoreCase ? "i" : "");
      } catch (err) {
        return toolError(
          `Invalid regular expression: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      const target = await requireEnvPath(api.env, args.path, context);
      if (!target.ok) return toolError(target.error);
      const info = await target.env.fileInfo(target.path, context);
      if (!info.ok) return toolError(info.error.message);

      const limit = clampLimit(args.limit, 100, 300);
      const filesToSearch: Array<{ abs: string; display: string }> = [];

      if (info.value.kind === "file") {
        filesToSearch.push({
          abs: target.path,
          display: args.path?.trim() || info.value.name,
        });
      } else {
        const walked = await listWorkspaceEntries(
          target.env,
          target.path,
          context,
        );
        if (!walked.ok) return toolError(walked.error);
        for (const entry of walked.entries) {
          if (entry.kind !== "file") continue;
          if (args.glob && !matchesGlobPattern(entry.path, args.glob)) continue;
          const joined = await target.env.joinPath(
            [target.path, entry.path],
            context,
          );
          if (!joined.ok) continue;
          filesToSearch.push({ abs: joined.value, display: entry.path });
        }
      }

      const linesOut: string[] = [];
      let outBytes = 0;
      let truncated = false;

      for (const file of filesToSearch) {
        const stat = await target.env.fileInfo(file.abs, context);
        if (!stat.ok || stat.value.size > MAX_GREP_FILE_BYTES) continue;
        const content = await target.env.readTextFile(file.abs, context);
        if (!content.ok || content.value.includes("\0")) continue;

        const fileLines = content.value.split(/\r?\n/);
        for (let i = 0; i < fileLines.length; i += 1) {
          const line = fileLines[i]!;
          if (!matcher.test(line)) continue;
          const clipped =
            line.length > MAX_GREP_LINE_CHARS
              ? `${line.slice(0, MAX_GREP_LINE_CHARS)}...`
              : line;
          const formatted = `${file.display}:${i + 1}:${clipped}`;
          if (
            linesOut.length >= limit ||
            outBytes + formatted.length > MAX_GREP_OUTPUT_BYTES
          ) {
            truncated = true;
            break;
          }
          linesOut.push(formatted);
          outBytes += formatted.length + 1;
        }
        if (truncated) break;
      }

      if (linesOut.length === 0) return toolText("No matches found.");
      const suffix = truncated
        ? `\n... (matches truncated at ${linesOut.length} results; narrow path, glob, or pattern)`
        : "";
      return toolText(`${linesOut.join("\n")}${suffix}`);
    },
  });
}
