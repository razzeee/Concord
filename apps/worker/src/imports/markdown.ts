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
  // Convert {code:lang}...{code} and {noformat}...{noformat}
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
    // Headings h1. .. h6. -> demoted to ###+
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
    // Inline links [label|https://...] or [https://...]
    next = next.replace(/\[([^\]|]+)\|(https?:\/\/[^\]]+)\]/g, "[$1]($2)");
    next = next.replace(/\[(https?:\/\/[^\]]+)\]/g, "[$1]($1)");
    // Inline monospace {{code}}
    next = next.replace(/\{\{([^}]+)\}\}/g, "`$1`");
    // Inline bold *text*
    next = next.replace(
      /(^|[\s(])\*([^*\n]+)\*(?=[\s.,;:!?)']|$)/g,
      "$1**$2**",
    );
    out.push(next);
  }
  return out.join("\n").trim();
}

export function closeUnclosedFences(markdown: string): string {
  const lines = markdown.split("\n");
  let activeFence: { char: string; len: number } | null = null;
  for (const line of lines) {
    const match = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (!match) continue;
    const token = match[1]!;
    if (!activeFence) {
      activeFence = { char: token[0]!, len: token.length };
    } else if (
      token[0] === activeFence.char &&
      token.length >= activeFence.len &&
      new RegExp(`^ {0,3}${activeFence.char}{${activeFence.len},}\\s*$`).test(
        line,
      )
    ) {
      activeFence = null;
    }
  }
  if (activeFence) {
    return `${markdown}\n${activeFence.char.repeat(activeFence.len)}`;
  }
  return markdown;
}

export function demoteTopLevelHeadings(markdown: string): string {
  const lines = markdown.split("\n");
  let activeFence: { char: string; len: number } | null = null;
  const out: string[] = [];
  for (const line of lines) {
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const token = fence[1]!;
      if (!activeFence) activeFence = { char: token[0]!, len: token.length };
      else if (
        token[0] === activeFence.char &&
        token.length >= activeFence.len &&
        new RegExp(`^ {0,3}${activeFence.char}{${activeFence.len},}\\s*$`).test(
          line,
        )
      ) {
        activeFence = null;
      }
      out.push(line);
      continue;
    }
    if (!activeFence) {
      const heading = /^(#{1,2})(\s+.*)$/.exec(line);
      if (heading) {
        out.push(`###${heading[2]}`);
        continue;
      }
    }
    out.push(line);
  }
  return out.join("\n");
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
  // Drop any trailing incomplete UTF-8 replacement char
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

  // Look for an explicit Acceptance criteria heading (outside code fences)
  const lines = bounded.split("\n");
  let activeFence: { char: string; len: number } | null = null;
  let acHeadingIndex = -1;
  let acHeadingLevel = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const token = fence[1]!;
      if (!activeFence) activeFence = { char: token[0]!, len: token.length };
      else if (
        token[0] === activeFence.char &&
        token.length >= activeFence.len &&
        new RegExp(`^ {0,3}${activeFence.char}{${activeFence.len},}\\s*$`).test(
          line,
        )
      ) {
        activeFence = null;
      }
      continue;
    }
    if (activeFence) continue;
    const h = /^(#{1,6})\s+acceptance\s+criteria\s*$/i.exec(line.trim());
    if (h) {
      acHeadingIndex = i;
      acHeadingLevel = h[1]!.length;
      break;
    }
  }

  let rawDesc = bounded;
  let rawAc = "";

  if (acHeadingIndex >= 0) {
    // Collect until next heading of <= acHeadingLevel
    let endIdx = lines.length;
    let fenceState: { char: string; len: number } | null = null;
    for (let i = acHeadingIndex + 1; i < lines.length; i += 1) {
      const line = lines[i]!;
      const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (fence) {
        const token = fence[1]!;
        if (!fenceState) fenceState = { char: token[0]!, len: token.length };
        else if (token[0] === fenceState.char && token.length >= fenceState.len)
          fenceState = null;
        continue;
      }
      if (fenceState) continue;
      const h = /^(#{1,6})\s+/.exec(line.trim());
      if (h && h[1]!.length <= acHeadingLevel) {
        endIdx = i;
        break;
      }
    }
    rawAc = lines
      .slice(acHeadingIndex + 1, endIdx)
      .join("\n")
      .trim();
    rawDesc = [...lines.slice(0, acHeadingIndex), ...lines.slice(endIdx)]
      .join("\n")
      .trim();
  }

  const description =
    closeUnclosedFences(demoteTopLevelHeadings(rawDesc)).trim() ||
    `Imported from ${meta.provider} (${meta.externalId}): [${meta.externalUrl}](${meta.externalUrl}).`;
  const acceptanceCriteria =
    closeUnclosedFences(demoteTopLevelHeadings(rawAc)).trim() ||
    `- To be defined — imported from ${meta.provider} (${meta.externalId}).`;

  return { description, acceptanceCriteria, truncated };
}
