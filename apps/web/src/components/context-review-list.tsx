import { Link } from "@tanstack/react-router";
import type { ContextDraft } from "@werkli/contracts";
import {
  ChevronRightIcon,
  ExternalLinkIcon,
  GitPullRequestIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { draftDisplayTitle, draftTypeLabel } from "@/story-guidance";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
} from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { ErrorAlert } from "@/lib/page-primitives";
import { browserForgeUrl } from "@/lib/git-forge";
import { formatExactTime, formatRelativeTime } from "@/lib/time";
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

function submission(draft: ContextDraft) {
  const updatedAt = draft.review?.updatedAt ?? draft.updatedAt;
  const item = (group: "attention" | "active" | "history", label: string) => ({
    draft,
    updatedAt,
    group,
    label,
  });
  if (draft.status === "published") return item("history", "Published");
  if (draft.status === "abandoned" || draft.review?.state === "closed")
    return item("history", "Closed without publishing");
  switch (draft.review?.state) {
    case "stale":
      return item("attention", "Source changed. Review the changes.");
    case "unavailable":
      return item("attention", "Review unavailable. Check Git host access.");
    case "approved":
      return item("active", "Approved, waiting for merge");
    case "merged":
      return item("active", "Merged, confirming publication");
    case "open":
      return item(
        "active",
        draft.review.pullRequest
          ? "Waiting for review"
          : "Opening pull request",
      );
  }
  if (draft.status === "publishing") return item("active", "Submitting");
  if (draft.status === "conflicted")
    return item("attention", "Resolve conflicting edits");
  if (draft.status === "stale") return item("attention", "Update the draft");
  return item("attention", "Check submission status");
}

export function ContextReviewList({
  children,
  drafts,
  query,
  workspaceSlug,
  search,
}: {
  children?: React.ReactNode;
  drafts: ContextDraft[];
  query: { isPending: boolean; error: Error | null; refetch: () => unknown };
  workspaceSlug: string;
  search: ProductNavigationContext;
}) {
  const reviews = drafts
    .filter(
      (draft) =>
        !draft.updatedReviewNumber &&
        (draft.review ||
          ["publishing", "published", "reviewing"].includes(draft.status) ||
          draft.submitted),
    )
    .map(submission)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const attention = reviews.filter((review) => review.group === "attention");
  const active = reviews.filter((review) => review.group === "active");
  const history = reviews.filter((review) => review.group === "history");
  function rows(items: typeof reviews) {
    return (
      <ul className="divide-y rounded-xl border bg-card">
        {items.map(({ draft, label, updatedAt }) => {
          const pr = draft.review?.pullRequest;
          return (
            <li
              key={draft.id}
              className="grid min-w-0 items-center gap-2 px-4 py-3 text-sm lg:grid-cols-[minmax(0,1fr)_minmax(12rem,32%)_10rem] lg:gap-4"
            >
              <div className="flex min-w-0 flex-col items-start gap-1">
                <Link
                  className="max-w-full font-semibold underline-offset-4 hover:underline [overflow-wrap:anywhere]"
                  to="/$workspaceSlug/drafts/$draftNumber"
                  params={{ workspaceSlug, draftNumber: String(draft.number) }}
                  search={search}
                >
                  {draftDisplayTitle(draft)}
                </Link>
                <div className="flex max-w-full flex-wrap gap-x-3 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                  <span className="first-letter:uppercase">
                    {draftTypeLabel(draft)} draft #{draft.number}
                  </span>
                  {draft.savedBy && <span>Saved by {draft.savedBy}</span>}
                  <time dateTime={updatedAt} title={formatExactTime(updatedAt)}>
                    Updated {formatRelativeTime(updatedAt)}
                  </time>
                </div>
              </div>
              <span>{label}</span>
              {pr && (
                <a
                  className={buttonVariants({
                    variant: "outline",
                    size: "sm",
                    className: "justify-self-start lg:justify-self-end",
                  })}
                  target="_blank"
                  rel="noreferrer"
                  href={browserForgeUrl(pr.url)}
                >
                  Pull request #{pr.number}
                  <ExternalLinkIcon data-icon="inline-end" />
                </a>
              )}
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <div className="flex min-w-0 flex-col items-start gap-6">
      {children}
      {query.isPending ? (
        <Spinner aria-label="Loading submissions" />
      ) : query.error ? (
        <ErrorAlert
          title="Could not load submissions"
          message={query.error.message}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <>
          {attention.length > 0 && (
            <section
              aria-label="Needs attention"
              className="flex w-full flex-col gap-2"
            >
              <h2 className="flex items-center gap-2 font-semibold">
                <TriangleAlertIcon className="size-4 text-warning" />
                Needs attention
                <Badge variant="secondary">{attention.length}</Badge>
              </h2>
              {rows(attention)}
            </section>
          )}
          {active.length > 0 && (
            <section
              aria-label="Active submissions"
              className="flex w-full flex-col gap-2"
            >
              <h2 className="flex items-center gap-2 font-semibold">
                <GitPullRequestIcon className="size-4 text-primary" />
                Active submissions
                <Badge variant="secondary">{active.length}</Badge>
              </h2>
              {rows(active)}
            </section>
          )}
          {!attention.length && !active.length && !children && (
            <Empty className="w-full">
              <EmptyHeader>
                <EmptyTitle>
                  {history.length
                    ? "No active submissions"
                    : "No submissions yet."}
                </EmptyTitle>
                <EmptyDescription>
                  Open a draft to request review or publish your changes.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
          {history.length > 0 && (
            <details className="group w-full">
              <summary className="flex cursor-pointer items-center gap-2 py-2 font-medium">
                <ChevronRightIcon className="size-4 group-open:rotate-90 motion-safe:transition-transform" />
                <span>Submission history</span>
                <Badge variant="secondary">{history.length}</Badge>
              </summary>
              {rows(history)}
            </details>
          )}
        </>
      )}
    </div>
  );
}
