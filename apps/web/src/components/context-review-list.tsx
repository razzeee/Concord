import { Link } from "@tanstack/react-router";
import type { ContextDraft } from "@concord/contracts";
import { draftDisplayTitle } from "@/story-guidance";
import type { ProductNavigationContext } from "@/lib/artifact-navigation";

export function isUnfinishedDraft(draft: ContextDraft) {
  return (
    !draft.submitted &&
    !draft.review &&
    ["draft", "stale", "conflicted"].includes(draft.status)
  );
}

export function isSharedStoryEdit(draft: ContextDraft) {
  return (
    draft.artifact.type === "story" &&
    !draft.reviewUpdate &&
    isUnfinishedDraft(draft)
  );
}

export function ContextReviewList({
  children,
  drafts,
  workspaceSlug,
  search,
}: {
  children?: React.ReactNode;
  drafts: ContextDraft[];
  workspaceSlug: string;
  search: ProductNavigationContext;
}) {
  const reviews = drafts.filter(
    (draft) =>
      !draft.updatedReviewNumber &&
      (draft.review ||
        ["publishing", "published", "reviewing"].includes(draft.status) ||
        draft.submitted),
  );
  if (!reviews.length && !children) return <p>No submissions yet.</p>;
  return (
    <ul className="flex flex-col gap-3">
      {children && <li>{children}</li>}
      {reviews.map((draft) => (
        <li key={draft.id}>
          <Link
            to="/$workspaceSlug/drafts/$draftNumber"
            params={{ workspaceSlug, draftNumber: String(draft.number) }}
            search={search}
          >
            {draftDisplayTitle(draft)}
          </Link>
          <span className="ms-3 text-sm text-muted-foreground">
            {draft.status === "published"
              ? "Published"
              : draft.review?.state === "closed"
                ? "Closed without publishing"
                : (draft.review?.state ??
                  (draft.status === "publishing"
                    ? "Submitting"
                    : "Needs attention"))}
          </span>
        </li>
      ))}
    </ul>
  );
}
