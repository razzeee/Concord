import { useState } from "react";
import type { GetApiWorkspacesWorkspaceIdSuggestions200Item as ReviewSuggestion } from "@/api/generated/models";
import * as concord from "@/api/generated/concord";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

export function SuggestionReviews({ workspaceId }: { workspaceId: string }) {
  const [open, setOpen] = useState(false);
  const query = concord.useGetApiWorkspacesWorkspaceIdSuggestions(workspaceId, {
    query: {
      enabled: open,
      gcTime: 0,
      staleTime: 0,
      retry: false,
      refetchInterval: open ? 15000 : false,
    },
  });
  return (
    <>
      <Button
        variant="outline"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? "Hide suggestions" : "Review suggestions"}
      </Button>
      {open &&
        (query.isError ? (
          <p role="alert">
            Could not load suggestions. Check your access and the context
            repository.
          </p>
        ) : query.data?.length === 0 ? (
          <p>No suggestions to review.</p>
        ) : (
          query.data?.map((item) => (
            <Review
              key={[
                item.pin.id,
                item.pin.baseRevision,
                item.pin.latest,
                item.status,
                item.publication,
                item.publicationMode,
              ].join(":")}
              item={item}
              workspaceId={workspaceId}
              refresh={() => query.refetch()}
            />
          ))
        ))}
    </>
  );
}

function Review({
  workspaceId,
  item,
  refresh,
}: {
  workspaceId: string;
  item: ReviewSuggestion;
  refresh: () => void;
}) {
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
              : `Publication status: ${item.publication}`}
        </p>
      ) : item.status === "submitted" || item.stale ? (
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
              <label>
                Reviewed Markdown
                <Textarea
                  rows={6}
                  value={markdown}
                  onChange={(e) => setMarkdown(e.target.value)}
                />
              </label>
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
          <label>
            Feedback for the contributor
            <Textarea
              maxLength={1000}
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
            />
          </label>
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
          Could not confirm the change. Reload to check its status.
        </p>
      ) : null}
    </section>
  );
}
