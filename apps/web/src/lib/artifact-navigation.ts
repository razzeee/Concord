import type { ArtifactStatus } from "@concord/contracts";

export type ProductNavigationContext = {
  product?: true;
  q?: string;
  owner?: string;
  status?: ArtifactStatus;
  feature?: string;
  tab?: "drafts";
};

export function artifactNavigationSearch(
  revision?: string,
  context: ProductNavigationContext = {},
) {
  return { ...context, ...(revision ? { rev: revision } : {}) };
}
