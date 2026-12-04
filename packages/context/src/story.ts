import { fromMarkdown } from "mdast-util-from-markdown";
import type { ArtifactValidationError } from "@concord/contracts";
export { createContextTargetResolver } from "./targets.js";

const headings = {
  description: "Description",
  acceptanceCriteria: "Acceptance criteria",
} as const;
type StoryField = keyof typeof headings;

/** Offsets refer to the original Markdown, including its original line endings. */
export function projectStoryMarkdown(markdown: string) {
  const nodes = fromMarkdown(markdown).children;
  const sections: Partial<
    Record<StoryField, { start: number; end: number; value: string }>
  > = {};
  const errors: ArtifactValidationError[] = [];
  for (const node of nodes) {
    if (node.type !== "code") continue;
    const source = markdown.slice(
      node.position!.start.offset!,
      node.position!.end.offset!,
    );
    const lines = source.split(/\r?\n/);
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(lines[0]!);
    if (
      fence &&
      (lines.length < 2 ||
        !new RegExp(`^ {0,3}${fence[1]![0]}{${fence[1]!.length},}\\s*$`).test(
          lines.at(-1)!,
        ))
    )
      errors.push({
        code: "ambiguous_story_section",
        field: "markdown",
        message:
          "Close the fenced example before editing story sections. Repair the Markdown body explicitly; the original source has been preserved.",
      });
  }
  for (const field of Object.keys(headings) as StoryField[]) {
    const matches = nodes.filter(
      (node) =>
        node.type === "heading" &&
        node.children
          .map((child) => ("value" in child ? child.value : ""))
          .join("") === headings[field],
    );
    if (
      matches.length > 1 ||
      matches.some((node) => node.type === "heading" && node.depth !== 2)
    ) {
      errors.push({
        code: "ambiguous_story_section",
        field,
        message: `Use exactly one ## ${headings[field]} section. Repair the Markdown body explicitly; the original source has been preserved.`,
      });
      continue;
    }
    const node = matches[0];
    if (!node) continue;
    const start = node.position!.end.offset!;
    const next = nodes
      .slice(nodes.indexOf(node) + 1)
      .find((item) => item.type === "heading" && item.depth <= 2);
    const end = next?.position!.start.offset ?? markdown.length;
    sections[field] = { start, end, value: markdown.slice(start, end).trim() };
  }
  return {
    description: sections.description?.value ?? "",
    acceptanceCriteria: sections.acceptanceCriteria?.value ?? "",
    sections,
    errors,
  };
}

export function updateStoryMarkdown(
  markdown: string,
  values: { description: string; acceptanceCriteria: string },
  options: { allowSectionBreaks?: boolean } = {},
) {
  const projection = projectStoryMarkdown(markdown);
  if (projection.errors.length)
    throw new Error(projection.errors.map((item) => item.message).join(" "));
  const newline = markdown.includes("\r\n") ? "\r\n" : "\n";
  const replacements: { start: number; end: number; text: string }[] = [];
  let appended = "";
  for (const field of Object.keys(headings) as StoryField[]) {
    const section = projection.sections[field];
    if (values[field] === projection[field]) continue;
    const body = values[field].replace(/\r?\n/g, newline);
    if (
      !options.allowSectionBreaks &&
      fromMarkdown(body).children.some(
        (node) => node.type === "heading" && node.depth <= 2,
      )
    )
      throw new Error(
        "A level-one or level-two heading starts a separate section. Your input is preserved. Use Edit full Markdown to place it explicitly, or use a level-three heading within this field.",
      );
    if (section)
      replacements.push({
        start: section.start,
        end: section.end,
        text: `${newline}${newline}${body}${newline}${newline}`,
      });
    else if (body.trim())
      appended += `${newline}${newline}## ${headings[field]}${newline}${newline}${body}${newline}`;
  }
  for (const replacement of replacements.sort((a, b) => b.start - a.start))
    markdown =
      markdown.slice(0, replacement.start) +
      replacement.text +
      markdown.slice(replacement.end);
  return markdown + appended;
}
