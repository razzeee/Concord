import { ChevronDown, History, ListChecks, Send } from "lucide-react";
import { useId, useState } from "react";
import { useReviewSuggestions } from "@/lib/use-review-suggestions";
import type { GetApiWorkspacesWorkspaceIdSuggestions200Item as ReviewSuggestion } from "@/api/generated/models";
import * as werkli from "@/api/generated/werkli";
import { Button } from "@/components/ui/button";
import { useDeliveryDecision } from "@/components/delivery-decision";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import {
  pagePad,
  pageTitle,
  sectionTitle,
  sessionOptions,
  useDocumentTitle,
} from "@/lib/page-primitives";

export function SuggestedChangesPage({ workspaceId }: { workspaceId: string }) {
  useDocumentTitle("Suggested changes");
  return (
    <div
      className={`flex max-w-4xl flex-col items-start gap-4 wrap-anywhere ${pagePad}`}
    >
      <header className="flex flex-col gap-2">
        <h1 className={pageTitle}>Suggested changes</h1>
        <p className="text-sm text-muted-foreground">
          Review suggestions for public stories. Publish accepted edits
          separately.
        </p>
      </header>
      <SuggestionReviews workspaceId={workspaceId} expanded />
    </div>
  );
}

export function SuggestionReviews({
  workspaceId,
  expanded = false,
}: {
  workspaceId: string;
  expanded?: boolean;
}) {
  const session = werkli.useGetApiSession(sessionOptions);
  const reviewerId = session.data?.user.id;
  if (!reviewerId || session.isError || session.data?.impersonation)
    return null;
  return (
    <ReviewList
      key={`${workspaceId}:${reviewerId}`}
      workspaceId={workspaceId}
      reviewerId={reviewerId}
      expanded={expanded}
    />
  );
}

function needsReview(item: ReviewSuggestion) {
  return item.status === "submitted" || item.stale;
}

const groups = [
  { key: "review", title: "Needs review", icon: ListChecks },
  { key: "publication", title: "Pending publication", icon: Send },
  { key: "history", title: "Review history", icon: History },
] as const;

function ReviewList({
  workspaceId,
  reviewerId,
  expanded,
}: {
  workspaceId: string;
  reviewerId: string;
  expanded: boolean;
}) {
  const [open, setOpen] = useState(false);
  const visible = expanded || open;
  const query = useReviewSuggestions(workspaceId, reviewerId, visible);
  const grouped: Record<(typeof groups)[number]["key"], ReviewSuggestion[]> = {
    review: [],
    publication: [],
    history: [],
  };
  for (const item of query.data ?? []) {
    const group = needsReview(item)
      ? "review"
      : item.change
        ? "publication"
        : "history";
    grouped[group].push(item);
  }
  const unavailable = !visible || query.isError || !query.isFetchedAfterMount;
  return (
    <>
      {!expanded ? (
        <Button
          variant="outline"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Hide suggestions" : "Review suggestions"}
        </Button>
      ) : null}
      {visible &&
        (query.isError ? (
          <p role="alert" className="text-sm text-destructive">
            Could not load suggestions. Check your access and the context
            repository.
          </p>
        ) : !query.isFetchedAfterMount ? (
          <p role="status">Loading suggestions…</p>
        ) : query.data?.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No suggestions to review.</EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : null)}
      <div
        hidden={unavailable || !query.data?.length}
        className="flex w-full min-w-0 flex-col gap-6"
      >
        {groups.map(({ key, title, icon: Icon }) => {
          const items = grouped[key];
          if (!items.length) return null;
          return (
            <section key={key} className="flex flex-col gap-2">
              <h2 className={`flex items-center gap-2 ${sectionTitle}`}>
                <Icon aria-hidden className="size-4 text-primary" />
                {title}
                <span className="text-sm font-medium text-muted-foreground">
                  {items.length}
                </span>
              </h2>
              {items.map((item) => (
                <Review
                  key={[
                    item.pin.id,
                    item.version,
                    item.pin.baseRevision,
                    item.pin.latest,
                    item.pin.source.connectionId,
                    item.pin.source.generation,
                    item.status,
                    item.publication,
                    item.publicationMode,
                    item.change?.requestId,
                  ].join(":")}
                  item={item}
                  workspaceId={workspaceId}
                  refresh={() => query.refetch()}
                  unavailable={unavailable}
                  single={query.data?.length === 1}
                />
              ))}
            </section>
          );
        })}
      </div>
    </>
  );
}

const decisionLabels = {
  submitted: "Submitted",
  draft: "Draft",
  withdrawn: "Withdrawn",
  changes_requested: "Changes requested",
  declined: "Declined",
  accepted: "Accepted",
};

function summaryStatus(item: ReviewSuggestion) {
  if (item.stale) return "Story changed";
  if (needsReview(item)) return decisionLabels[item.status];
  if (item.change) return item.publication ? "Retry publication" : "Accepted";
  if (!item.publication) return decisionLabels[item.status];
  return {
    draft: "Publication draft",
    publishing: "Publishing",
    reviewing: "In review",
    published: "Published",
    stale: "Publication stale",
    conflicted: "Publication conflict",
    abandoned: "Publication abandoned",
  }[item.publication];
}

function Review({
  workspaceId,
  item,
  refresh,
  unavailable,
  single,
}: {
  workspaceId: string;
  item: ReviewSuggestion;
  refresh: () => void;
  unavailable: boolean;
  single: boolean;
}) {
  const fieldId = useId();
  const [expanded, setExpanded] = useState(single);
  const [feedback, setFeedback] = useState("");
  const [markdown, setMarkdown] = useState(
    item.current === item.original ? item.text : (item.current ?? ""),
  );
  const options = { mutation: { onSettled: refresh, gcTime: 0 } };
  const decide = werkli.usePostApiWorkspacesWorkspaceIdSuggestions(options);
  const preview = werkli.usePostApiWorkspacesWorkspaceIdChangesPreview({
    mutation: { gcTime: 0 },
  });
  const submit = werkli.usePostApiWorkspacesWorkspaceIdChangesSubmit(options);
  const { pin, change } = item;
  const check = preview.data;
  const delivery = useDeliveryDecision(check);
  const busy = decide.isPending || submit.isPending || preview.isPending;
  const review = needsReview(item);
  const markdownHint = !markdown.includes(item.text)
    ? "Include the full suggested text in the reviewed Markdown."
    : markdown === item.current
      ? "The reviewed Markdown matches the current source. Make a change before accepting."
      : null;
  if (unavailable) return null;
  return (
    <article className="@container rounded-xl bg-card text-sm text-card-foreground">
      <h3>
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="group/review flex w-full cursor-pointer items-start gap-3 rounded-xl px-4 py-3 text-start hover:bg-accent focus-visible:bg-accent focus-visible:outline-hidden @xl:items-center"
        >
          <span className="grid min-w-0 flex-1 items-center gap-x-4 gap-y-1 @xl:grid-cols-[1fr_auto]">
            <span className="flex flex-wrap items-baseline gap-x-3">
              <span className="font-semibold underline-offset-4 group-focus-visible/review:underline">
                {item.title}
              </span>
              <span className="text-compact text-muted-foreground">
                Version {item.version} by {item.contributor}
              </span>
            </span>
            <span
              className={`text-compact font-medium @xl:row-span-2 ${item.stale ? "text-warning" : review || change ? "text-primary" : "text-muted-foreground"}`}
            >
              {summaryStatus(item)}
            </span>
            {expanded ? (
              <span className="text-compact text-muted-foreground">
                {item.posted ? "Public suggestion" : "Not public"}
              </span>
            ) : (
              <span aria-hidden className="line-clamp-1 text-muted-foreground">
                {item.text}
              </span>
            )}
          </span>
          <ChevronDown
            aria-hidden
            className={`size-4 shrink-0 text-muted-foreground motion-safe:transition-transform ${expanded ? "rotate-180" : ""}`}
          />
        </button>
      </h3>
      {expanded && (
        <div className="flex flex-col gap-4 px-4 pt-1 pb-4 motion-safe:animate-in motion-safe:fade-in">
          <div className="grid gap-2 @xl:grid-cols-2">
            <div className="min-w-0 rounded-lg bg-muted p-4">
              <h4 className="font-semibold">
                {item.latest !== item.original
                  ? "Latest public revision"
                  : "Original public revision"}
              </h4>
              <p className="mt-2 leading-6 whitespace-pre-wrap">
                {item.latest}
              </p>
              {item.latest !== item.original ? (
                <details open className="mt-3 text-muted-foreground">
                  <summary className="cursor-pointer">
                    Original public revision
                  </summary>
                  <p className="mt-1 whitespace-pre-wrap">{item.original}</p>
                </details>
              ) : null}
            </div>
            <div className="min-w-0 rounded-lg bg-accent p-4">
              <h4 className="font-semibold text-primary">Suggested text</h4>
              <p className="mt-2 leading-6 whitespace-pre-wrap">{item.text}</p>
            </div>
          </div>
          {item.status === "changes_requested" ? (
            <p>
              Changes requested by {item.reviewer}: {item.feedback}
            </p>
          ) : null}
          {item.status === "declined" ? (
            <p>Declined by {item.reviewer}</p>
          ) : null}
          {item.status === "accepted" ? (
            <p>Accepted by {item.reviewer}</p>
          ) : null}
          {item.publisher ? (
            <p>Publication requested by {item.publisher}</p>
          ) : null}
          {item.publication ? (
            <p role="status">
              {item.publication === "publishing"
                ? "Publication in progress"
                : item.publication === "published"
                  ? "Published"
                  : change
                    ? "Publication stopped before writing to Git. Check the change to try again."
                    : `Publication status: ${item.publication}`}
            </p>
          ) : null}
          {review ? (
            <>
              {item.stale ? (
                <p>The story changed. Review the suggestion again.</p>
              ) : null}
              {item.disabled ? (
                <p>Suggested edits are disabled.</p>
              ) : item.current !== null ? (
                <>
                  <details>
                    <summary className="cursor-pointer font-medium">
                      Current source
                    </summary>
                    <pre className="mt-2 rounded-md bg-muted p-3 whitespace-pre-wrap">
                      {item.current}
                    </pre>
                  </details>
                  <FieldGroup>
                    <Field>
                      <FieldLabel htmlFor={`${fieldId}-markdown`}>
                        Reviewed Markdown
                      </FieldLabel>
                      <Textarea
                        id={`${fieldId}-markdown`}
                        rows={6}
                        className="font-mono"
                        aria-describedby={`${fieldId}-hint`}
                        disabled={busy}
                        value={markdown}
                        onChange={(e) => setMarkdown(e.target.value)}
                      />
                      <p
                        id={`${fieldId}-hint`}
                        role="status"
                        className="text-muted-foreground"
                      >
                        {markdownHint ??
                          (item.posted
                            ? "This suggestion is already public. Publish the story separately after acceptance."
                            : "Accepting makes the suggestion public. Publish the story separately.")}
                      </p>
                    </Field>
                  </FieldGroup>
                  <Button
                    className="self-start"
                    disabled={busy || !!markdownHint}
                    onClick={() =>
                      decide.mutate({
                        workspaceId,
                        data: { ...pin, decision: "accepted", markdown },
                      })
                    }
                  >
                    Accept suggestion
                  </Button>
                </>
              ) : (
                <p>The story is no longer available.</p>
              )}
              <FieldGroup className="pt-2">
                <Field>
                  <FieldLabel htmlFor={`${fieldId}-feedback`}>
                    Feedback for the contributor
                  </FieldLabel>
                  <Textarea
                    id={`${fieldId}-feedback`}
                    maxLength={1000}
                    disabled={busy}
                    aria-describedby={`${fieldId}-feedback-hint`}
                    value={feedback}
                    onChange={(e) => setFeedback(e.target.value)}
                  />
                  <p
                    id={`${fieldId}-feedback-hint`}
                    className="text-muted-foreground"
                  >
                    Request changes to send feedback. If you decline, the
                    contributor gets no message.
                    {item.posted &&
                      " Both actions hide the suggestion from public view."}
                  </p>
                </Field>
              </FieldGroup>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  disabled={busy || !feedback.trim()}
                  onClick={() =>
                    decide.mutate({
                      workspaceId,
                      data: { ...pin, decision: "changes_requested", feedback },
                    })
                  }
                >
                  Request changes
                </Button>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    decide.mutate({
                      workspaceId,
                      data: { ...pin, decision: "declined" },
                    })
                  }
                >
                  Decline
                </Button>
              </div>
            </>
          ) : change ? (
            <>
              <Button
                className="self-start"
                disabled={busy}
                onClick={() => preview.mutate({ workspaceId, data: change })}
              >
                Check publication
              </Button>
              {check ? (
                <>
                  {delivery.field}
                  <pre className="overflow-auto">{delivery.diff}</pre>
                  {check.errors.length || !check.diff ? (
                    <p role="alert">
                      This change cannot be published. Check the story and its
                      references.
                    </p>
                  ) : (
                    <Button
                      className="self-start"
                      disabled={busy || submit.isSuccess || delivery.missing}
                      onClick={() =>
                        submit.mutate({
                          workspaceId,
                          data: {
                            ...change,
                            contentHash: check.contentHash,
                            ...delivery.data,
                            suggestionId: pin.id,
                            publicationMode: item.publicationMode,
                          },
                        })
                      }
                    >
                      {item.publicationMode === "direct"
                        ? "Publish story"
                        : "Request review"}
                    </Button>
                  )}
                </>
              ) : null}
            </>
          ) : null}
          {decide.error || preview.error || submit.error ? (
            <p role="alert">
              {decide.error?.code === "validation_failed"
                ? decide.error.message
                : "Could not confirm the change. Reload to check its status."}
            </p>
          ) : null}
        </div>
      )}
    </article>
  );
}
