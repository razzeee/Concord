import type { AnalysisSession } from "@concord/contracts";

export function matchesStoryValidation(
  session: Pick<AnalysisSession, "origin" | "sources">,
  artifactId: string | null | undefined,
  revision: string | undefined,
) {
  return (
    session.origin.kind === "artifact" &&
    session.origin.artifactId === artifactId &&
    session.sources.some(
      (source) =>
        source.kind === "context" &&
        source.availability === "available" &&
        source.revision === revision,
    )
  );
}
