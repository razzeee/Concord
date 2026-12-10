import type { ArtifactStatus } from "@concord/contracts";

export type ProductNavigationContext = {
  product?: true;
  q?: string;
  owner?: string;
  status?: ArtifactStatus;
  feature?: string;
  tab?: "drafts" | "reviews";
};

export function artifactNavigationSearch(
  revision?: string,
  context: ProductNavigationContext = {},
) {
  return { ...context, ...(revision ? { rev: revision } : {}) };
}
