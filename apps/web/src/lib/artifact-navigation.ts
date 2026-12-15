import type { ArtifactStatus } from "@concord/contracts";
import type { StoryOrder } from "@/story-order";

export type ProductNavigationContext = {
  sort?: StoryOrder;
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
