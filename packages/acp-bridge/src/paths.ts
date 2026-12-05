export interface PathSanitizeContext {
  workspaceId: string;
  threadId?: string;
  knownPrefixes?: readonly string[];
}

export type AcpToolKind =
  | "read"
  | "edit"
  | "delete"
  | "move"
  | "search"
  | "execute"
  | "think"
  | "fetch"
  | "other";

export interface AcpToolLocation {
  path: string;
  line?: number;
}

const PATH_SEGMENT_CHARS = `[^/\\s"'\\\`<>|:,;()\\[\\]{}]`;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildWorktreeMatchers(context: PathSanitizeContext): RegExp[] {
  const matchers: RegExp[] = [];

  if (context.knownPrefixes) {
    for (const rawPrefix of context.knownPrefixes) {
      const normalized = rawPrefix.replace(/\/+$/, "");
      if (!normalized) continue;
      matchers.push(new RegExp(`${escapeRegExp(normalized)}(\\/)?`, "g"));
    }
  }

  const wsEsc = escapeRegExp(context.workspaceId);
  const threadPattern = context.threadId
    ? escapeRegExp(context.threadId)
    : `${PATH_SEGMENT_CHARS}+`;

  matchers.push(
    new RegExp(
      `(?:\\/${PATH_SEGMENT_CHARS}+)*\\/${wsEsc}\\/worktrees\\/${threadPattern}(\\/|(?=$|[\\s"'\\x60]))`,
      "g",
    ),
    new RegExp(
      `(?:\\/${PATH_SEGMENT_CHARS}+)+\\/${wsEsc}\\/threads\\/${threadPattern}\\/worktree(\\/)?`,
      "g",
    ),
  );

  matchers.push(
    new RegExp(
      `(?:\\/${PATH_SEGMENT_CHARS}+)*\\/concord-worktrees\\/${PATH_SEGMENT_CHARS}+\\/(?:threads\\/${PATH_SEGMENT_CHARS}+\\/worktree|bare)(\\/)?`,
      "g",
    ),
  );

  return matchers;
}

export function stripWorktreePaths(
  input: string,
  context: PathSanitizeContext,
): string {
  if (!input || !input.includes("/")) return input;
  const matchers = buildWorktreeMatchers(context);
  let output = input;

  for (const matcher of matchers) {
    output = output.replace(
      matcher,
      (
        match: string,
        trailingSlash: string | undefined,
        offset: number,
        full: string,
      ) => {
        if (trailingSlash) {
          return "";
        }
        const nextChar = full[offset + match.length];
        if (nextChar === "/") {
          return "";
        }
        return ".";
      },
    );
  }

  output = output.replace(/\b([ab])\/\//g, "$1/");

  return output;
}

export function stripWorktreePathsInValue(
  value: unknown,
  context: PathSanitizeContext,
): unknown {
  if (typeof value === "string") {
    return stripWorktreePaths(value, context);
  }
  if (Array.isArray(value)) {
    return value.map((entry) => stripWorktreePathsInValue(entry, context));
  }
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      out[key] = stripWorktreePathsInValue(val, context);
    }
    return out;
  }
  return value;
}

const LOCATION_KEYS = [
  "path",
  "file_path",
  "filePath",
  "target_path",
  "targetPath",
  "old_path",
  "new_path",
  "filename",
];

export function extractToolLocations(rawInput: unknown): AcpToolLocation[] {
  if (
    typeof rawInput !== "object" ||
    rawInput === null ||
    Array.isArray(rawInput)
  ) {
    return [];
  }
  const record = rawInput as Record<string, unknown>;
  const seen = new Set<string>();
  const locations: AcpToolLocation[] = [];

  for (const key of LOCATION_KEYS) {
    const val = record[key];
    if (typeof val === "string" && val.trim().length > 0 && val !== ".") {
      const normalized = val.trim();
      if (!seen.has(normalized)) {
        seen.add(normalized);
        const line =
          typeof record.line === "number" && Number.isInteger(record.line)
            ? record.line
            : typeof record.offset === "number" &&
                Number.isInteger(record.offset)
              ? record.offset
              : undefined;
        locations.push(
          line !== undefined
            ? { path: normalized, line }
            : { path: normalized },
        );
      }
    }
  }

  return locations;
}

export function inferToolKind(toolName?: string): AcpToolKind {
  const name = (toolName ?? "").toLowerCase();
  if (!name) return "other";
  if (name === "read" || name.includes("read") || name === "ls") return "read";
  if (
    name === "edit" ||
    name === "write" ||
    name.includes("write") ||
    name.includes("patch")
  ) {
    return "edit";
  }
  if (name.includes("delete") || name.includes("remove")) return "delete";
  if (name.includes("move") || name.includes("rename")) return "move";
  if (
    name === "grep" ||
    name === "find" ||
    name === "glob" ||
    name.includes("search")
  ) {
    return "search";
  }
  if (
    name === "bash" ||
    name === "shell" ||
    name.includes("command") ||
    name.includes("exec") ||
    name.includes("run")
  ) {
    return "execute";
  }
  if (name.includes("fetch") || name.includes("http") || name.includes("web")) {
    return "fetch";
  }
  if (name.includes("think") || name.includes("plan")) return "think";
  return "other";
}

export function formatToolTitle(
  toolName: string | undefined,
  locations: readonly AcpToolLocation[],
  rawInput: unknown,
): string {
  const name = toolName?.trim() || "tool";
  const firstLocation = locations[0]?.path;
  if (firstLocation) {
    return `${name} ${firstLocation}`;
  }
  if (
    typeof rawInput === "object" &&
    rawInput !== null &&
    !Array.isArray(rawInput)
  ) {
    const record = rawInput as Record<string, unknown>;
    if (
      typeof record.command === "string" &&
      record.command.trim().length > 0
    ) {
      const cmd = record.command.trim().split("\n")[0]!.slice(0, 80);
      return `${name}: ${cmd}`;
    }
    if (
      typeof record.pattern === "string" &&
      record.pattern.trim().length > 0
    ) {
      return `${name}: ${record.pattern.trim().slice(0, 60)}`;
    }
  }
  return name;
}
