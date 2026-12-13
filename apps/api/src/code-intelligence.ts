import type { CatalogOperation } from "@concord/contracts";
import { z } from "zod";

const text = z.object({ type: z.literal("string") });
const integer = z.object({ type: z.literal("integer") });
const pin = { repositoryId: text, revision: text };
const location = { path: text, line: integer, column: integer };
const service = z.object({
  inputSchema: z.object({
    properties: z.object({ ...pin, ...location, kind: text }),
  }),
  outputSchema: z.object({
    properties: z.object({
      ...pin,
      results: z.object({
        type: z.literal("array"),
        items: z.object({ properties: z.object(location) }),
      }),
    }),
  }),
});

export function supportsCodeIntelligence(operation: CatalogOperation) {
  return (
    operation.name !== "code_intelligence" ||
    service.safeParse(operation).success
  );
}

export type Repository = {
  applicationConnectionId: string | null;
  baseRevision: string | null;
};
const revision = z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/);
const path = z
  .string()
  .min(1)
  .max(512)
  .regex(/^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[^\\:\p{Cc}]+$/u);
const position = z.int().positive();
export const codeQuery = z.strictObject({
  kind: z.enum(["definition", "references", "diagnostics"]),
  path,
  line: position.optional(),
  column: position.optional(),
});
export const codeIndex = z.object({
  repositoryId: z.uuid(),
  revision,
  results: z.array(
    z.object({
      path,
      line: position,
      column: position,
      message: z.string().optional(),
      severity: z.string().optional(),
    }),
  ),
});

export function codeRequest(
  args: Record<string, unknown>,
  repository: Repository,
) {
  const parsed = codeQuery.safeParse(args);
  const sha = revision.safeParse(repository.baseRevision);
  if (!parsed.success || !repository.applicationConnectionId || !sha.success)
    return null;
  const { kind, line, column } = parsed.data;
  if (kind !== "diagnostics" && (!line || !column)) return null;
  return {
    ...parsed.data,
    repositoryId: repository.applicationConnectionId,
    revision: sha.data,
  };
}
