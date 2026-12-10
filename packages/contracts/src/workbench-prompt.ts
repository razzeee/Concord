import { fromMarkdown } from "mdast-util-from-markdown";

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
  end: number,
  tag: string,
  attributes: string,
): boolean {
  if (
    !text.slice(0, start).endsWith("\n\n") ||
    !/^(?:\s*$|\s*<(?:mentioned_file|mentioned_symbol|skill_content)\s)/.test(
      text.slice(end),
    )
  ) {
    return false;
  }
  const prompt = text.slice(0, start);
  const name = readWorkbenchPromptAttribute(attributes, "name");
  if (tag === "skill_content") {
    const invocation = prompt.toLowerCase();
    return Boolean(
      name &&
      /\bsource="[^"]+"/.test(attributes) &&
      (invocation.includes(`$${name}`) ||
        invocation.includes(`/skill:${name}`)),
    );
  }
  const path = readWorkbenchPromptAttribute(attributes, "path");
  return Boolean(
    path &&
    /\blines="\d+-\d+"/.test(attributes) &&
    (prompt.includes(`@${path}`) ||
      prompt.includes(`@./${path}`) ||
      (name && prompt.includes(`@${name}`))),
  );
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
  const starts = [
    ...text.matchAll(
      /<(mentioned_file|mentioned_symbol|skill_content)\s+([^>]+)>/g,
    ),
  ];
  if (!starts.length) return text;
  const quoted = codeRanges(fromMarkdown(text));
  let end = 0;
  let result = "";
  let rangeIndex = 0;
  for (const { 0: opening, 1: tag = "", 2: attributes = "", index } of starts) {
    if (index < end) continue;
    while (quoted[rangeIndex] && quoted[rangeIndex]!.end <= index) rangeIndex++;
    const closing = `</${tag}>`;
    const close = text.indexOf(closing, index + opening.length);
    if (close === -1) continue;
    const blockEnd = close + closing.length;
    const range = quoted[rangeIndex];
    if (
      range &&
      range.start <= index &&
      !isAppendedLegacyContext(text, index, blockEnd, tag, attributes)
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
