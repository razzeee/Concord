import {
  idSchema,
  type BulkStoryEdit,
  type ContextArtifact,
  type DraftArtifactInput,
} from "@concord/contracts";
import { fromMarkdown } from "mdast-util-from-markdown";

export function editableSections(markdown: string) {
  const headings = fromMarkdown(markdown)
    .children.filter((node) => node.type === "heading" && node.depth <= 2)
    .map(({ position }) => ({
      start: position!.start.offset!,
      label: markdown
        .slice(position!.start.offset, position!.end.offset)
        .replace(/^ {0,3}#+\s*/, ""),
    }));
  if (!headings.length || headings[0]!.start > 0)
    headings.unshift({ start: 0, label: "Document text" });
  return headings.map(({ start, label }, index) => ({
    start,
    label,
    text: markdown.slice(start, headings[index + 1]?.start).trimEnd(),
  }));
}

export function applyStoryEdit(
  original: DraftArtifactInput,
  { status, owners, feature }: BulkStoryEdit["changes"],
) {
  let artifact = original;
  if (status && status !== original.status) artifact = { ...artifact, status };
  if (
    owners &&
    (owners.length !== original.owners.length ||
      owners.some((owner, index) => owner !== original.owners[index]))
  )
    artifact = { ...artifact, owners };
  if (feature !== undefined) {
    const parent = original.relationships.find((r) => r.type === "part-of");
    if ((parent?.target ?? null) !== feature) {
      const relationships = original.relationships.filter(
        (r) => r.type !== "part-of",
      );
      if (feature !== null)
        relationships.push({ type: "part-of", target: feature });
      artifact = { ...artifact, relationships };
    }
  }
  return artifact;
}

export function editableArtifactFields(
  parsed: ContextArtifact | undefined,
): DraftArtifactInput | null {
  if (!parsed?.id || !parsed.type || !parsed.title || !parsed.status)
    return null;
  return {
    id: parsed.id,
    type: parsed.type,
    title: parsed.title,
    status: parsed.status,
    owners: parsed.owners,
    capabilities: parsed.capabilities,
    markdown: parsed.markdown,
    ...(parsed.type === "story"
      ? {
          targetRepositoryId:
            idSchema.safeParse(parsed.properties.target_repository_id).data ??
            null,
        }
      : {}),
    relationships: parsed.relationships.map(({ type, target }) => ({
      type,
      target,
    })),
  };
}
