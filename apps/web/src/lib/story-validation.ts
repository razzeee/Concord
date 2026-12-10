import type { AnalysisSession } from "@concord/contracts";
import { ApiError } from "./api-client";

export function validationRefreshInterval(
  sessions: readonly Pick<AnalysisSession, "status">[],
  error: unknown,
) {
  if (error instanceof ApiError && [401, 403, 404].includes(error.status))
    return false;
  return !error &&
    sessions.some(({ status }) =>
      ["queued", "running", "waiting_for_approval"].includes(status),
    )
    ? 2_000
    : 15_000;
}

export function storyValidationRevision(
  session: Pick<AnalysisSession, "origin" | "sources">,
  artifactId: string | null | undefined,
) {
  if (
    session.origin.kind !== "artifact" ||
    session.origin.artifactId !== artifactId
  )
    return undefined;
  const context = session.sources.find((source) => source.kind === "context");
  return context?.availability === "available" ? context.revision : undefined;
}
