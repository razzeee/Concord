import type { CodeMentionItem } from "@concord/contracts";

export type ActiveMention = {
  start: number;
  end: number;
  query: string;
};

export function findActiveMention(
  text: string,
  cursor: number,
): ActiveMention | null {
  const safeCursor = Math.max(0, Math.min(cursor, text.length));
  const before = text.slice(0, safeCursor);
  const atIndex = before.lastIndexOf("@");
  if (atIndex === -1) return null;
  if (atIndex > 0 && !/\s/.test(before[atIndex - 1]!)) return null;
  const query = before.slice(atIndex + 1);
  if (/\s/.test(query)) return null;
  return { start: atIndex, end: safeCursor, query };
}

export function formatMentionToken(item: CodeMentionItem): string {
  if (item.kind === "file") {
    return `@${item.path}`;
  }
  return `@${item.name} (${item.path}:${item.startLine})`;
}

export function applyMention(
  text: string,
  mention: Pick<ActiveMention, "start" | "end">,
  item: CodeMentionItem,
): { value: string; cursor: number } {
  const token = formatMentionToken(item);
  const after = text.slice(mention.end);
  const needsSpace = after.length === 0 || !/^\s/.test(after);
  const inserted = needsSpace ? `${token} ` : token;
  const value = `${text.slice(0, mention.start)}${inserted}${after}`;
  return { value, cursor: mention.start + inserted.length };
}

export function mentionKey(item: CodeMentionItem): string {
  return item.kind === "file"
    ? `file:${item.path}`
    : `symbol:${item.path}:${item.startLine}:${item.name}`;
}

export interface LoadedMentionContext {
  kind: "file" | "symbol";
  path: string;
  name?: string;
  line?: number;
  lines?: string;
  truncated?: boolean;
}

export interface ParsedMentionMessage {
  displayText: string;
  loadedMentions: LoadedMentionContext[];
}

function unescapeXmlAttr(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
}

function readXmlAttr(attrStr: string, name: string): string | undefined {
  const match = new RegExp(`\\b${name}="([^"]+)"`).exec(attrStr);
  return match?.[1] ? unescapeXmlAttr(match[1]) : undefined;
}

export function parseMentionContextBlocks(text: string): ParsedMentionMessage {
  const loadedMentions: LoadedMentionContext[] = [];
  const seen = new Set<string>();
  const blockRegex =
    /\s*<(mentioned_file|mentioned_symbol)\s+([^>]+)>[\s\S]*?<\/\1>\s*/g;
  const displayText = text
    .replace(blockRegex, (_full, tag: string, attrStr: string) => {
      const path = readXmlAttr(attrStr, "path");
      if (path) {
        const kind = tag === "mentioned_symbol" ? "symbol" : "file";
        const name = readXmlAttr(attrStr, "name");
        const rawLine = readXmlAttr(attrStr, "line");
        const line = rawLine ? Number(rawLine) : undefined;
        const lines = readXmlAttr(attrStr, "lines");
        const truncated = readXmlAttr(attrStr, "truncated") === "true";
        const key = `${kind}:${path}:${name ?? ""}:${line ?? ""}`;
        if (!seen.has(key)) {
          seen.add(key);
          loadedMentions.push({
            kind,
            path,
            ...(name ? { name } : {}),
            ...(line && Number.isFinite(line) ? { line } : {}),
            ...(lines ? { lines } : {}),
            ...(truncated ? { truncated } : {}),
          });
        }
      }
      return "\n";
    })
    .trim();

  return { displayText, loadedMentions };
}
