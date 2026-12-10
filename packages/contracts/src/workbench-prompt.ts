import { fromMarkdown } from "mdast-util-from-markdown";

export function slugifySkillName(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "skill";
}

export function extractInvokedSkillIds(text: string): string[] {
  const found = new Set<string>();
  const tokenRegex =
    /(?:^|[\s(])(\$([a-zA-Z0-9][a-zA-Z0-9._-]*)|\/(?:skill:)?([a-zA-Z0-9][a-zA-Z0-9._-]*))(?![/\w-])/g;
  for (const match of text.matchAll(tokenRegex)) {
    const rawId = (match[2] ?? match[3] ?? "").replace(/[.,;:!?)]+$/, "");
    if (rawId) found.add(slugifySkillName(rawId));
  }
  return [...found];
}

type MarkdownNode = {
  type: string;
  position?:
    | {
        start: { offset?: number | undefined };
        end: { offset?: number | undefined };
      }
    | undefined;
  children?: readonly MarkdownNode[] | undefined;
};

function codeRanges(node: MarkdownNode): { start: number; end: number }[] {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (
    (node.type === "code" || node.type === "inlineCode") &&
    start !== undefined &&
    end !== undefined
  ) {
    return [{ start, end }];
  }
  return node.children?.flatMap(codeRanges) ?? [];
}

function isAppendedLegacyContext(
  text: string,
  start: number,
  tag: string,
  attributes: string,
): boolean {
  const prompt = text.slice(0, start);
  if (!prompt.endsWith("\n\n")) return false;
  const name = readWorkbenchPromptAttribute(attributes, "name");
  if (tag === "skill_content") {
    const source = readWorkbenchPromptAttribute(attributes, "source");
    return Boolean(
      name &&
      (source === "repo" || source === "workspace") &&
      extractInvokedSkillIds(prompt).length > 0,
    );
  }
  const path = readWorkbenchPromptAttribute(attributes, "path");
  return Boolean(
    path &&
    /\blines="\d+-\d+"/.test(attributes) &&
    (prompt.replace(/(^|[\s(])@(?:\.\/)+/g, "$1@").includes(`@${path}`) ||
      (name && prompt.includes(`@${name}`))),
  );
}

function promptBlockKey(tag: string, attributes: string) {
  const keys =
    tag === "skill_content" ? ["name"] : ["path", "name", "line", "lines"];
  return JSON.stringify([
    tag,
    ...keys.map((key) => readWorkbenchPromptAttribute(attributes, key)),
  ]);
}

export function readWorkbenchPromptAttribute(attributes: string, name: string) {
  const value = new RegExp(`\\b${name}="([^"]+)"`).exec(attributes)?.[1];
  return value
    ?.replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
}

export function replaceWorkbenchPromptBlocks(
  text: string,
  replace: (block: string, tag: string, attributes: string) => string,
): string {
  const candidates = [
    ...text.matchAll(
      /<(mentioned_file|mentioned_symbol|skill_content)\s+([^>]+)>/g,
    ),
  ].flatMap(({ 0: opening, 1: tag = "", 2: attributes = "", index }) => {
    const closing = `</${tag}>`;
    const close = text.indexOf(closing, index + opening.length);
    return close === -1
      ? []
      : [{ tag, attributes, index, blockEnd: close + closing.length }];
  });
  const quoted = codeRanges(fromMarkdown(text));
  const byEnd = new Map<number, (typeof candidates)[number]>();
  const remainingOpeners = new Map<number, number>();
  for (const { blockEnd } of candidates) {
    remainingOpeners.set(blockEnd, (remainingOpeners.get(blockEnd) ?? 0) + 1);
  }
  for (const candidate of candidates) {
    const laterOpeners = remainingOpeners.get(candidate.blockEnd)! - 1;
    remainingOpeners.set(candidate.blockEnd, laterOpeners);
    const earlier = byEnd.get(candidate.blockEnd);
    const earlierQuote =
      earlier &&
      quoted.find(
        ({ start, end }) => start <= earlier.index && earlier.index < end,
      );
    if (
      !earlier ||
      (earlierQuote &&
        earlierQuote.end <= candidate.index &&
        text
          .slice(candidate.index, candidate.blockEnd)
          .split(`&lt;/${candidate.tag}&gt;`).length -
          1 <=
          laterOpeners)
    ) {
      byEnd.set(candidate.blockEnd, candidate);
    }
  }
  const blocks = [...byEnd.values()].sort(
    (left, right) => left.index - right.index,
  );
  if (!blocks.length) return text;
  const lastBlockByKey = new Map(
    blocks.map(({ tag, attributes, index }) => [
      promptBlockKey(tag, attributes),
      index,
    ]),
  );
  let suffixStart = text.length;
  for (const { index, blockEnd } of blocks.toReversed()) {
    if (blockEnd <= suffixStart && !text.slice(blockEnd, suffixStart).trim()) {
      suffixStart = index;
    }
  }
  const invokedSkills = extractInvokedSkillIds(text.slice(0, suffixStart));
  const suffixSkills = blocks.filter(
    ({ index, tag }) => index >= suffixStart && tag === "skill_content",
  );
  const generatedSkillStarts = new Set(
    suffixSkills
      .slice(Math.max(0, suffixSkills.length - invokedSkills.length))
      .map(({ index }) => index),
  );
  let end = 0;
  let result = "";
  let rangeIndex = 0;
  for (const { tag, attributes, index, blockEnd } of blocks) {
    if (index < end) continue;
    while (quoted[rangeIndex] && quoted[rangeIndex]!.end <= index) rangeIndex++;
    const range = quoted[rangeIndex];
    if (
      range &&
      range.start <= index &&
      (index < suffixStart ||
        lastBlockByKey.get(promptBlockKey(tag, attributes)) !== index ||
        (tag === "skill_content" && !generatedSkillStarts.has(index)) ||
        !isAppendedLegacyContext(text, index, tag, attributes))
    ) {
      continue;
    }
    result +=
      text.slice(end, index) +
      replace(text.slice(index, blockEnd), tag, attributes);
    end = blockEnd;
  }
  return result + text.slice(end);
}
