import { useId, useState } from "react";
import type { GetApiWorkspacesWorkspaceIdSuggestions200Item as ReviewSuggestion } from "@/api/generated/models";
import * as concord from "@/api/generated/concord";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import {
  pagePad,
  pageTitle,
  sessionOptions,
  useDocumentTitle,
} from "@/lib/page-primitives";

export function SuggestedChangesPage({ workspaceId }: { workspaceId: string }) {
  useDocumentTitle("Suggested changes");
  return (
    <div
      className={`flex max-w-4xl flex-col items-start gap-4 wrap-anywhere ${pagePad}`}
    >
      <h1 className={pageTitle}>Suggested changes</h1>
      <p className="text-sm text-muted-foreground">
        Review contributions to public stories.
      </p>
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
  const session = concord.useGetApiSession(sessionOptions);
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
  const query = concord.useGetApiWorkspacesWorkspaceIdSuggestions(workspaceId, {
    query: {
      queryKey: [
        ...concord.getGetApiWorkspacesWorkspaceIdSuggestionsQueryKey(
          workspaceId,
        ),
        reviewerId,
      ],
      enabled: visible,
      gcTime: 0,
      staleTime: 0,
      retry: false,
      refetchInterval: visible ? 15000 : false,
    },
  });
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
          <Alert variant="destructive">
            <AlertDescription>
              Could not load suggestions. Check your access and the context
              repository.
            </AlertDescription>
          </Alert>
        ) : query.isFetchedAfterMount && query.data?.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No suggestions to review.</EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : null)}
      {visible &&
        query.data?.map((item) => (
          <Review
            key={[
              item.pin.id,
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
            unavailable={query.isError || !query.isFetchedAfterMount}
          />
        ))}
    </>
  );
}

function Review({
  workspaceId,
  item,
  refresh,
  unavailable,
}: {
  workspaceId: string;
  item: ReviewSuggestion;
  refresh: () => void;
  unavailable: boolean;
}) {
  const fieldId = useId();
  const [feedback, setFeedback] = useState("");
  const [markdown, setMarkdown] = useState(
    item.current === item.original ? item.text : (item.current ?? ""),
  );
  const options = { mutation: { onSettled: refresh, gcTime: 0 } };
  const decide = concord.usePostApiWorkspacesWorkspaceIdSuggestions(options);
  const preview = concord.usePostApiWorkspacesWorkspaceIdChangesPreview({
    mutation: { gcTime: 0 },
  });
  const submit = concord.usePostApiWorkspacesWorkspaceIdChangesSubmit(options);
  const { pin, change } = item;
  const check = preview.data;
  const busy = decide.isPending || submit.isPending || preview.isPending;
  if (unavailable) return null;
  return (
    <section className="flex w-full min-w-0 flex-col gap-3 border-t pt-4 motion-safe:animate-in motion-safe:fade-in">
      <h3 className="font-medium">
        {item.title} · Version {item.version} by {item.contributor}
      </h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          Original public revision
          <p className="whitespace-pre-wrap text-muted-foreground">
            {item.original}
          </p>
        </div>
        {item.latest !== item.original ? (
          <div>
            Latest public revision
            <p className="whitespace-pre-wrap text-muted-foreground">
              {item.latest}
            </p>
          </div>
        ) : null}
        <div>
          Suggested text<p className="whitespace-pre-wrap">{item.text}</p>
        </div>
      </div>
      {item.status === "changes_requested" ? (
        <p>
          Changes requested by {item.reviewer}: {item.feedback}
        </p>
      ) : null}
      {item.status === "declined" ? <p>Declined by {item.reviewer}</p> : null}
      {item.status === "accepted" ? <p>Accepted by {item.reviewer}</p> : null}
      {item.publisher ? <p>Publication requested by {item.publisher}</p> : null}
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
      {item.status === "submitted" || item.stale ? (
        <>
          {item.stale ? (
            <p>The story changed. Review the suggestion again.</p>
          ) : null}
          {item.disabled ? (
            <p>Suggested edits are disabled.</p>
          ) : item.current !== null ? (
            <>
              <details>
                <summary>Current source</summary>
                <pre className="whitespace-pre-wrap">{item.current}</pre>
              </details>
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor={`${fieldId}-markdown`}>
                    Reviewed Markdown
                  </FieldLabel>
                  <Textarea
                    id={`${fieldId}-markdown`}
                    rows={6}
                    value={markdown}
                    onChange={(e) => setMarkdown(e.target.value)}
                  />
                </Field>
              </FieldGroup>
              <p>
                Include the suggested text in the current source. Acceptance
                makes the suggestion public. Publish the story separately.
              </p>
              <Button
                className="self-start"
                disabled={
                  busy ||
                  markdown === item.current ||
                  !markdown.includes(item.text)
                }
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
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={`${fieldId}-feedback`}>
                Feedback for the contributor
              </FieldLabel>
              <Textarea
                id={`${fieldId}-feedback`}
                maxLength={1000}
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
              />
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
              <pre className="overflow-auto">{check.diff}</pre>
              {check.errors.length || !check.diff ? (
                <p role="alert">
                  This change cannot be published. Check the story and its
                  references.
                </p>
              ) : (
                <Button
                  className="self-start"
                  disabled={busy || submit.isSuccess}
                  onClick={() =>
                    submit.mutate({
                      workspaceId,
                      data: {
                        ...change,
                        contentHash: check.contentHash,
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
    </section>
  );
}
