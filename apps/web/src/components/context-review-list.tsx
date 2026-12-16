import { Link } from "@tanstack/react-router";
import type { ContextDraft } from "@concord/contracts";
import { draftDisplayTitle } from "@/story-guidance";
import type { productSearch } from "@/story-order";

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
  drafts,
  workspaceSlug,
  storySearch,
}: {
  drafts: ContextDraft[];
  workspaceSlug: string;
  storySearch?: ReturnType<typeof productSearch>;
}) {
  const reviews = drafts.filter(
    (draft) =>
      !draft.updatedReviewNumber &&
      (draft.review ||
        ["publishing", "published", "reviewing"].includes(draft.status) ||
        draft.submitted),
  );
  if (!reviews.length) return <p>No submissions yet.</p>;
  return (
    <ul className="flex flex-col gap-3">
      {reviews.map((draft) => (
        <li key={draft.id}>
          <Link
            to="/$workspaceSlug/drafts/$draftNumber"
            params={{ workspaceSlug, draftNumber: String(draft.number) }}
            search={storySearch ?? {}}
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
