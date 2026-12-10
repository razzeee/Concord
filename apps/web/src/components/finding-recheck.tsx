import { Button } from "@/components/ui/button";
import type { CodeReview, ConnectedRepositoryKind } from "@concord/contracts";
import type { PostApiWorkspacesWorkspaceIdCodeReviewsRunBody } from "@/api/generated/models";

export type FindingRecheckTarget = Required<
  Pick<
    PostApiWorkspacesWorkspaceIdCodeReviewsRunBody,
    "recheckReviewId" | "recheckFindingId" | "expectedHeadRevision"
  >
>;

export function FindingRecheck({
  review,
  repositoryKind,
  head,
  disabled,
  onRecheck,
}: {
  review: CodeReview;
  repositoryKind: ConnectedRepositoryKind;
  head: string | null | undefined;
  disabled: boolean;
  onRecheck: (head: string) => void;
}) {
  if (
    review.repositoryKind !== repositoryKind ||
    !head ||
    head === review.headRevision
  )
    return (
      <span className="text-xs text-muted-foreground">
        {review.repositoryKind !== repositoryKind
          ? "Repository not verified. Run a full review."
          : !head
            ? "Pushed commit unavailable."
            : "Push a new commit to recheck."}
      </span>
    );
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={disabled}
      title={head}
      onClick={() => onRecheck(head)}
    >
      Recheck at {head.slice(0, 8)}
    </Button>
  );
}
