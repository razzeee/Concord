import type { ArtifactStatus } from "@concord/contracts";

export type ProductNavigationContext = { product?: true; q?: string; owner?: string; status?: ArtifactStatus; feature?: string };

export function artifactNavigationSearch(path: string, revision: string, context: ProductNavigationContext = {}) {
  return { ...context, path, revision };
}
