import { Link, useLocation } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";
import type { ConnectedRepositoryKind } from "@concord/contracts";
import {
  gapDestination,
  type GapReturn,
  type ProductNavigationContext,
} from "@/lib/artifact-navigation";
import type { deliveryPullRequestSearch } from "@/lib/story-pull-requests";
import { useWorkspaceRoute } from "@/lib/workspace-route";

declare module "@tanstack/react-router" {
  interface HistoryState {
    returnToGap?: GapReturn | undefined;
    gapListScroll?: number | undefined;
    fromGapList?: boolean;
    returnToThread?: number;
    returnToReview?: ReturnType<typeof deliveryPullRequestSearch> & {
      repositoryKind?: ConnectedRepositoryKind;
      finding?: string;
    };
    storyFilters?: ProductNavigationContext | undefined;
  }
}

export function ArtifactReturnLink() {
  const { workspaceSlug } = useWorkspaceRoute();
  const { returnToGap, returnToThread, returnToReview, storyFilters } =
    useLocation({
      select: (location) => location.state,
    });
  const style =
    "inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline";
  const arrow = (
    <ArrowLeftIcon aria-hidden="true" className="size-4 rtl:rotate-180" />
  );
  const destination = returnToGap && gapDestination(workspaceSlug, returnToGap);
  if (destination) {
    return (
      <Link {...destination} className={style}>
        {arrow} Back to gap
      </Link>
    );
  }
  if (returnToThread)
    return (
      <Link
        to="/$workspaceSlug/workbench/$threadNumber"
        params={{ workspaceSlug, threadNumber: String(returnToThread) }}
        state={{ storyFilters }}
        className={style}
      >
        {arrow} Back to thread #{returnToThread}
      </Link>
    );
  if (returnToReview)
    return (
      <Link
        to="/$workspaceSlug/delivery"
        params={{ workspaceSlug }}
        search={returnToReview}
        state={{ storyFilters }}
        className={style}
      >
        {arrow} Back to PR #{returnToReview.pr}
      </Link>
    );
  return null;
}
