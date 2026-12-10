import {
  fileSearchResultSchema,
  idSchema,
  omitUndefined,
} from "@concord/contracts";

export function positiveIntegerSearch(value: unknown) {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value)
        ? Number(value)
        : 0;
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

export function codeRevisionSearch(search: Record<string, unknown>) {
  const revision = fileSearchResultSchema.shape.revision;
  const rev =
    revision.safeParse(search.rev).data ??
    revision.safeParse(search.revision).data;
  const connectionId = idSchema.safeParse(search.connectionId).data;
  const sourceGeneration = positiveIntegerSearch(search.sourceGeneration);
  return {
    ...(rev ? { rev } : {}),
    ...(connectionId ? { connectionId } : {}),
    ...(sourceGeneration > 0 ? { sourceGeneration } : {}),
  };
}

export function codeSearch(search: Record<string, unknown>) {
  return {
    ...codeRevisionSearch(search),
    ...(typeof search.directory === "string" && search.directory
      ? { directory: search.directory }
      : {}),
    q:
      typeof search.q === "string" && search.q.length <= 200
        ? search.q.trim()
        : "",
  };
}

export type CodeRevision = ReturnType<typeof codeRevisionSearch>;
export type CodeSearchParams = ReturnType<typeof codeSearch>;

export function codeQueryParams(search: CodeSearchParams) {
  return omitUndefined({
    q: search.q || undefined,
    directory: search.q ? undefined : (search.directory ?? ""),
    connectionId: search.connectionId,
    sourceGeneration: search.sourceGeneration?.toString(),
    revision: search.rev,
  });
}
