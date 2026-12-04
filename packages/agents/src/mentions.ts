import {
  BACKGROUND_CONTEXT,
  type Context,
} from "@earendil-works/chord/context";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { escapeXmlAttr } from "./skills.js";

export type CodeMentionReference =
  | { kind: "file"; path: string; line?: number }
  | { kind: "symbol"; name: string; path: string; line: number };

export type ResolvedCodeMention =
  | {
      kind: "file";
      path: string;
      line?: number;
      startLine: number;
      endLine: number;
      truncated: boolean;
      content: string;
    }
  | {
      kind: "symbol";
      name: string;
      path: string;
      line: number;
      startLine: number;
      endLine: number;
      truncated: boolean;
      content: string;
    };

const MAX_MENTIONS = 8;
const MAX_CANDIDATE_MENTIONS = 64;
const MAX_MENTION_READ_BYTES = 256_000;
const MAX_FILE_LINES = 200;
const MAX_FILE_CHARS = 12_000;
const MAX_SYMBOL_CHARS = 8_000;
const MAX_TOTAL_MENTION_CHARS = 24_000;
const MIN_REMAINING_MENTION_CHARS = 200;
const SYMBOL_CONTEXT_BEFORE = 10;
const SYMBOL_CONTEXT_AFTER = 50;

function normalizeSafeWorktreePath(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\0") || trimmed.includes("\\")) return null;
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("~") ||
    /^[a-zA-Z]:/.test(trimmed)
  ) {
    return null;
  }
  const withoutDotPrefix = trimmed.replace(/^(?:\.\/)+/, "");
  if (!withoutDotPrefix) return null;
  const segments = withoutDotPrefix.split("/");
  if (
    segments.some(
      (seg) => !seg || seg === "." || seg === ".." || seg.includes("\0"),
    )
  ) {
    return null;
  }
  if (segments[0] === ".git") return null;
  return segments.join("/");
}

export function extractCodeMentions(text: string): CodeMentionReference[] {
  const results: CodeMentionReference[] = [];
  const seen = new Set<string>();
  const symbolSpans: Array<{ start: number; end: number }> = [];

  const symbolRegex =
    /(?:^|[\s(])@([A-Za-z0-9_$.-]+)\s+\(([^()\s]+):([1-9]\d*)\)/g;
  for (const match of text.matchAll(symbolRegex)) {
    const full = match[0]!;
    const matchIndex = match.index ?? 0;
    const atOffset = full.indexOf("@");
    const spanStart = matchIndex + atOffset;
    const spanEnd = matchIndex + full.length;
    symbolSpans.push({ start: spanStart, end: spanEnd });

    const name = match[1]!;
    const path = normalizeSafeWorktreePath(match[2]!);
    const line = Number(match[3]!);
    if (!path || !Number.isSafeInteger(line) || line < 1) continue;
    const key = `symbol:${path}:${line}:${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({ kind: "symbol", name, path, line });
    if (results.length >= MAX_CANDIDATE_MENTIONS) return results;
  }

  const fileRegex = /(?:^|[\s(])@([^\s()]+)/g;
  for (const match of text.matchAll(fileRegex)) {
    const full = match[0]!;
    const matchIndex = match.index ?? 0;
    const atIndex = matchIndex + full.indexOf("@");
    if (
      symbolSpans.some((span) => atIndex >= span.start && atIndex < span.end)
    ) {
      continue;
    }
    const rawToken = match[1]!.replace(/[.,;:!?)]+$/, "");
    if (!rawToken) continue;

    let rawPath = rawToken;
    let line: number | undefined;
    const lineMatch = /^(.+):([1-9]\d*)$/.exec(rawToken);
    if (lineMatch) {
      const parsedLine = Number(lineMatch[2]!);
      if (Number.isSafeInteger(parsedLine) && parsedLine >= 1) {
        rawPath = lineMatch[1]!;
        line = parsedLine;
      }
    }

    const path = normalizeSafeWorktreePath(rawPath);
    if (!path) continue;
    const key = `file:${path}:${line ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(
      line !== undefined
        ? { kind: "file", path, line }
        : { kind: "file", path },
    );
    if (results.length >= MAX_CANDIDATE_MENTIONS) return results;
  }

  return results;
}

function isLikelyBinary(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 8_192);
  for (let i = 0; i < limit; i++) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

function clampTextToBudget(
  text: string,
  maxChars: number,
): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: text.slice(0, maxChars), truncated: true };
}

export function formatMentionBlock(mention: ResolvedCodeMention): string {
  const tag = mention.kind === "symbol" ? "mentioned_symbol" : "mentioned_file";
  const attrs = [
    ...(mention.kind === "symbol"
      ? [`name="${escapeXmlAttr(mention.name)}"`]
      : []),
    `path="${escapeXmlAttr(mention.path)}"`,
    ...(mention.line !== undefined ? [`line="${mention.line}"`] : []),
    `lines="${mention.startLine}-${mention.endLine}"`,
    ...(mention.truncated ? ['truncated="true"'] : []),
  ].join(" ");
  const body = mention.truncated
    ? `${mention.content}\n... (truncated; use the read tool to inspect more of ${mention.path})`
    : mention.content;
  const safeBody = body.replace(
    new RegExp(`</${tag}>`, "gi"),
    `&lt;/${tag}&gt;`,
  );
  return `<${tag} ${attrs}>\n${safeBody}\n</${tag}>`;
}

async function resolveSingleMention(
  env: ExecutionEnv,
  worktreePrefix: string,
  ref: CodeMentionReference,
  remainingChars: number,
  context: Context,
): Promise<ResolvedCodeMention | null> {
  if (remainingChars < MIN_REMAINING_MENTION_CHARS) return null;

  const canonical = await env.canonicalPath(ref.path, context);
  if (!canonical.ok || !canonical.value.startsWith(worktreePrefix)) {
    return null;
  }

  const reader = await env.openBinaryReader(
    ref.path,
    { noFollow: true },
    context,
  );
  if (!reader.ok) return null;

  try {
    const info = await reader.value.info(context);
    if (!info.ok || info.value.kind !== "file" || info.value.size <= 0) {
      return null;
    }

    const readLen = Math.min(info.value.size, MAX_MENTION_READ_BYTES);
    const bytes = await reader.value.read(0, readLen, context);
    if (!bytes.ok || bytes.value.length === 0 || isLikelyBinary(bytes.value)) {
      return null;
    }

    const readWasCapped = info.value.size > readLen;
    const decoded = new TextDecoder("utf-8", { fatal: false }).decode(
      bytes.value,
    );
    const allLines = decoded.split(/\r?\n/);
    if (allLines.length === 0) return null;

    if (ref.kind === "symbol" || ref.line !== undefined) {
      if (
        readWasCapped &&
        ref.line !== undefined &&
        ref.line > allLines.length
      ) {
        return null;
      }
      const targetLine = Math.max(1, Math.min(ref.line ?? 1, allLines.length));
      const startLine = Math.max(1, targetLine - SYMBOL_CONTEXT_BEFORE);
      const endLine = Math.min(
        allLines.length,
        targetLine + SYMBOL_CONTEXT_AFTER,
      );
      const rawSlice = allLines.slice(startLine - 1, endLine).join("\n");
      const maxChars = Math.min(MAX_SYMBOL_CHARS, remainingChars);
      const clamped = clampTextToBudget(rawSlice, maxChars);
      if (ref.kind === "symbol") {
        return {
          kind: "symbol",
          name: ref.name,
          path: ref.path,
          line: ref.line,
          startLine,
          endLine,
          truncated: clamped.truncated || readWasCapped,
          content: clamped.text,
        };
      }
      return {
        kind: "file",
        path: ref.path,
        ...(ref.line !== undefined ? { line: ref.line } : {}),
        startLine,
        endLine,
        truncated: clamped.truncated || readWasCapped,
        content: clamped.text,
      };
    }

    const endLine = Math.min(allLines.length, MAX_FILE_LINES);
    const rawSlice = allLines.slice(0, endLine).join("\n");
    const maxChars = Math.min(MAX_FILE_CHARS, remainingChars);
    const clamped = clampTextToBudget(rawSlice, maxChars);
    return {
      kind: "file",
      path: ref.path,
      startLine: 1,
      endLine,
      truncated:
        clamped.truncated || readWasCapped || allLines.length > MAX_FILE_LINES,
      content: clamped.text,
    };
  } finally {
    await reader.value.close(BACKGROUND_CONTEXT);
  }
}

export async function expandMentionedContext(
  content: string,
  env: ExecutionEnv | undefined,
  context: Context,
): Promise<{
  mentions: ResolvedCodeMention[];
  blocks: string[];
}> {
  if (!env) return { mentions: [], blocks: [] };
  const refs = extractCodeMentions(content);
  if (refs.length === 0) return { mentions: [], blocks: [] };

  const worktree = await env.canonicalPath(".", context);
  if (!worktree.ok) return { mentions: [], blocks: [] };
  const worktreePrefix = worktree.value.endsWith("/")
    ? worktree.value
    : `${worktree.value}/`;

  const mentions: ResolvedCodeMention[] = [];
  const blocks: string[] = [];
  let remainingChars = MAX_TOTAL_MENTION_CHARS;

  for (const ref of refs) {
    if (mentions.length >= MAX_MENTIONS) break;
    const resolved = await resolveSingleMention(
      env,
      worktreePrefix,
      ref,
      remainingChars,
      context,
    );
    if (!resolved) continue;
    mentions.push(resolved);
    blocks.push(formatMentionBlock(resolved));
    remainingChars -= resolved.content.length;
    if (remainingChars < MIN_REMAINING_MENTION_CHARS) break;
  }

  return { mentions, blocks };
}
