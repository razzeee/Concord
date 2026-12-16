import { fromMarkdown } from "mdast-util-from-markdown";
import { toString } from "mdast-util-to-string";
import type { WorkspaceImportProvider } from "@concord/contracts";

const MAX_BODY_BYTES = 500 * 1024;

interface AdfNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: Array<{ type?: string; attrs?: Record<string, unknown> }>;
  content?: AdfNode[];
}

function renderAdfInline(nodes: AdfNode[] | undefined): string {
  if (!Array.isArray(nodes)) return "";
  return nodes
    .map((node) => {
      if (node.type === "hardBreak") return "\n";
      if (node.type === "mention") {
        const text =
          typeof node.attrs?.text === "string" ? node.attrs.text : "";
        return text || "@user";
      }
      if (node.type === "emoji") {
        return typeof node.attrs?.text === "string" ? node.attrs.text : "";
      }
      if (node.type === "inlineCard" && typeof node.attrs?.url === "string") {
        return `[${node.attrs.url}](${node.attrs.url})`;
      }
      let value =
        typeof node.text === "string"
          ? node.text
          : renderAdfInline(node.content);
      if (Array.isArray(node.marks)) {
        for (const mark of node.marks) {
          if (mark.type === "code") value = `\`${value}\``;
          else if (mark.type === "strong") value = `**${value}**`;
          else if (mark.type === "em") value = `*${value}*`;
          else if (mark.type === "strike") value = `~~${value}~~`;
          else if (
            mark.type === "link" &&
            typeof mark.attrs?.href === "string"
          ) {
            value = `[${value}](${mark.attrs.href})`;
          }
        }
      }
      return value;
    })
    .join("");
}

function renderAdfBlocks(
  nodes: AdfNode[] | undefined,
  listIndent = "",
): string {
  if (!Array.isArray(nodes)) return "";
  const parts: string[] = [];
  for (const node of nodes) {
    switch (node.type) {
      case "heading": {
        const rawLevel =
          typeof node.attrs?.level === "number" ? node.attrs.level : 3;
        const level = Math.min(6, Math.max(3, rawLevel + 2));
        parts.push(
          `${"#".repeat(level)} ${renderAdfInline(node.content).trim()}`,
        );
        break;
      }
      case "paragraph": {
        const text = renderAdfInline(node.content).trim();
        if (text) parts.push(text);
        break;
      }
      case "bulletList": {
        const items = (node.content ?? []).map((item) => {
          const inner = renderAdfBlocks(item.content, `${listIndent}  `).trim();
          return `${listIndent}- ${inner.replace(/\n/g, `\n${listIndent}  `)}`;
        });
        if (items.length) parts.push(items.join("\n"));
        break;
      }
      case "orderedList": {
        const items = (node.content ?? []).map((item, idx) => {
          const inner = renderAdfBlocks(
            item.content,
            `${listIndent}   `,
          ).trim();
          return `${listIndent}${idx + 1}. ${inner.replace(/\n/g, `\n${listIndent}   `)}`;
        });
        if (items.length) parts.push(items.join("\n"));
        break;
      }
      case "taskList": {
        const items = (node.content ?? []).map((item) => {
          const checked = item.attrs?.state === "DONE" ? "x" : " ";
          const inner = renderAdfInline(item.content).trim();
          return `${listIndent}- [${checked}] ${inner}`;
        });
        if (items.length) parts.push(items.join("\n"));
        break;
      }
      case "codeBlock": {
        const lang =
          typeof node.attrs?.language === "string" ? node.attrs.language : "";
        const code = (node.content ?? []).map((c) => c.text ?? "").join("");
        parts.push(`\`\`\`${lang}\n${code}\n\`\`\``);
        break;
      }
      case "blockquote":
      case "panel": {
        const inner = renderAdfBlocks(node.content).trim();
        if (inner) {
          parts.push(
            inner
              .split("\n")
              .map((line) => `> ${line}`)
              .join("\n"),
          );
        }
        break;
      }
      case "rule": {
        parts.push("---");
        break;
      }
      case "table": {
        const rows = (node.content ?? []).map((row) =>
          (row.content ?? [])
            .map((cell) =>
              renderAdfBlocks(cell.content).replace(/\n+/g, " ").trim(),
            )
            .join(" | "),
        );
        if (rows.length) {
          const cols = (node.content?.[0]?.content ?? []).length || 1;
          parts.push(
            `| ${rows[0]} |\n| ${Array(cols).fill("---").join(" | ")} |\n${rows
              .slice(1)
              .map((r) => `| ${r} |`)
              .join("\n")}`,
          );
        }
        break;
      }
      default: {
        const fallback =
          renderAdfBlocks(node.content, listIndent) ||
          renderAdfInline(node.content);
        if (fallback.trim()) parts.push(fallback.trim());
        break;
      }
    }
  }
  return parts.join("\n\n");
}

export function convertAdfToMarkdown(doc: unknown): string {
  if (!doc) return "";
  if (typeof doc === "string") return doc;
  if (typeof doc !== "object") return "";
  return renderAdfBlocks((doc as AdfNode).content).trim();
}

export function convertJiraWikiToMarkdown(
  raw: string | null | undefined,
): string {
  if (!raw) return "";
  let text = raw.replace(/\r\n/g, "\n");
  text = text.replace(
    /\{code(?::([^}\n]+))?\}\n?([\s\S]*?)\n?\{code\}/g,
    (_m, lang, body) => {
      const cleanLang =
        typeof lang === "string" ? (lang.split("|")[0]?.trim() ?? "") : "";
      return `\`\`\`${cleanLang}\n${body}\n\`\`\``;
    },
  );
  text = text.replace(
    /\{noformat\}\n?([\s\S]*?)\n?\{noformat\}/g,
    (_m, body) => {
      return `\`\`\`\n${body}\n\`\`\``;
    },
  );

  const lines = text.split("\n");
  let inFence = false;
  const out: string[] = [];
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }
    let next = line;
    const headingMatch = /^h([1-6])\.\s+(.*)$/.exec(next);
    if (headingMatch) {
      const level = Math.min(6, Math.max(3, Number(headingMatch[1]) + 2));
      next = `${"#".repeat(level)} ${headingMatch[2]}`;
    } else if (/^(\*+)\s+(.*)$/.test(next)) {
      const m = /^(\*+)\s+(.*)$/.exec(next)!;
      const indent = "  ".repeat(Math.max(0, m[1]!.length - 1));
      next = `${indent}- ${m[2]}`;
    } else if (/^(#+)\s+(.*)$/.test(next)) {
      const m = /^(#+)\s+(.*)$/.exec(next)!;
      const indent = "  ".repeat(Math.max(0, m[1]!.length - 1));
      next = `${indent}1. ${m[2]}`;
    } else if (/^bq\.\s+(.*)$/.test(next)) {
      next = `> ${next.slice(4)}`;
    }
    next = next.replace(/\[([^\]|]+)\|(https:\/\/[^\]]+)\]/g, "[$1]($2)");
    next = next.replace(/\[(https:\/\/[^\]]+)\]/g, "[$1]($1)");
    next = next.replace(/\{\{([^}]+)\}\}/g, "`$1`");
    next = next.replace(
      /(^|[\s(])\*([^*\n]+)\*(?=[\s.,;:!?)']|$)/g,
      "$1**$2**",
    );
    out.push(next);
  }
  return out.join("\n").trim();
}

export function closeUnclosedFences(markdown: string): string {
  let fence = "";
  for (const line of markdown.split("\n")) {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match) continue;
    const marker = match[1]!;
    const rest = match[2]!;
    if (!fence) {
      if (marker.startsWith("~") || !rest.includes("`")) fence = marker;
    } else if (marker.startsWith(fence) && !rest.trim()) {
      fence = "";
    }
  }
  return fence ? `${markdown}\n${fence}` : markdown;
}

function splitSections(markdown: string, extractCriteria: boolean) {
  const headings = fromMarkdown(markdown).children.filter(
    (node) => node.type === "heading",
  );
  const criteria = extractCriteria
    ? headings.find((node) =>
        /^acceptance\s+criteria$/i.test(toString(node).trim()),
      )
    : undefined;
  let description = "";
  let acceptanceCriteria = "";
  let inCriteria = false;
  let offset = 0;
  function append(text: string) {
    if (inCriteria) acceptanceCriteria += text;
    else description += text;
  }
  for (const heading of headings) {
    const start = heading.position!.start.offset!;
    const end = heading.position!.end.offset!;
    append(markdown.slice(offset, start));
    offset = end;
    if (heading === criteria) {
      inCriteria = true;
      continue;
    }
    if (criteria && heading.depth <= criteria.depth) inCriteria = false;
    const raw = markdown.slice(start, end);
    if (heading.depth > 2) append(raw);
    else if (raw.includes("\n")) {
      const title = raw
        .split("\n")
        .slice(0, -1)
        .map((line) => line.trim())
        .join(" ");
      append(`### ${title}`);
    } else append(raw.replace(/^#+/, "###"));
  }
  append(markdown.slice(offset));
  return { description, acceptanceCriteria };
}

export function demoteTopLevelHeadings(markdown: string): string {
  return splitSections(markdown, false).description;
}

function truncateBody(
  text: string,
  externalUrl: string,
): { text: string; truncated: boolean } {
  const byteLen = Buffer.byteLength(text, "utf8");
  if (byteLen <= MAX_BODY_BYTES) return { text, truncated: false };
  const notice = `\n\n> Body truncated at 500 KB during import. View the full original issue at [${externalUrl}](${externalUrl}).`;
  const maxBytes = MAX_BODY_BYTES - Buffer.byteLength(notice, "utf8") - 32;
  let sliced = Buffer.from(text, "utf8")
    .subarray(0, Math.max(0, maxBytes))
    .toString("utf8");
  sliced = sliced.replace(/\uFFFD+$/, "");
  sliced = closeUnclosedFences(sliced);
  return { text: `${sliced}${notice}`, truncated: true };
}

export function normalizeImportedStoryBody(
  rawMarkdown: string,
  meta: {
    provider: Exclude<WorkspaceImportProvider, "git">;
    externalId: string;
    externalUrl: string;
  },
): { description: string; acceptanceCriteria: string; truncated: boolean } {
  const normalized = (rawMarkdown ?? "").replace(/\r\n/g, "\n").trim();
  const { text: bounded, truncated } = truncateBody(
    normalized,
    meta.externalUrl,
  );

  const sections = splitSections(bounded, true);
  const description =
    closeUnclosedFences(sections.description.trim()) ||
    `Imported from ${meta.provider} (${meta.externalId}): [${meta.externalUrl}](${meta.externalUrl}).`;
  const acceptanceCriteria =
    closeUnclosedFences(sections.acceptanceCriteria.trim()) ||
    `- To be defined — imported from ${meta.provider} (${meta.externalId}).`;

  return { description, acceptanceCriteria, truncated };
}
