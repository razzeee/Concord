import {
  idSchema,
  type ContextArtifact,
  type DraftArtifactInput,
} from "@concord/contracts";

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
