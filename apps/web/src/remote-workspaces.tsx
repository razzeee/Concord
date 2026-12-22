import { useState } from "react";
import * as werkli from "@/api/generated/werkli";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { RemoteDiscussion } from "./remote-discussion";

export function RemoteWorkspaces({
  enabled,
  userId,
  handle,
}: {
  enabled: boolean;
  userId: string;
  handle: string;
}) {
  const [address, setAddress] = useState("");
  const list = werkli.useGetApiAccountFederationFollowing({
    query: {
      queryKey: [
        ...werkli.getGetApiAccountFederationFollowingQueryKey(),
        userId,
      ],
      gcTime: 0,
      refetchInterval: 4000,
    },
  });
  const lookup = werkli.usePostApiAccountFederationFollowing({
    mutation: { gcTime: 0 },
  });
  const change = werkli.usePutApiAccountFederationFollowing({
    mutation: {
      gcTime: 0,
      onSuccess: () => {
        lookup.reset();
        setAddress("");
      },
      onSettled: () => list.refetch(),
    },
  });
  const verified = lookup.data;
  const rows = list.data ?? [];
  const known = rows.find((row) => row.workspace.actor === verified?.actor);
  const busy = lookup.isPending || change.isPending;
  if (!enabled && !rows.length && !list.isError) return null;
  return (
    <section
      aria-labelledby="remote-workspaces"
      className="flex min-w-0 flex-col gap-3"
    >
      <Separator />
      <h3 id="remote-workspaces" className="text-lg font-semibold">
        Remote workspaces
      </h3>
      {enabled && (
        <>
          <p>
            Follow as <strong>{handle}</strong>. The remote server can keep a
            record of your request.
          </p>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy) lookup.mutate({ data: { address } });
            }}
          >
            <Field className="min-w-0 flex-1 basis-56">
              <FieldLabel htmlFor="remote-address">
                Workspace handle or actor URL
              </FieldLabel>
              <Input
                id="remote-address"
                required
                maxLength={2048}
                autoCapitalize="none"
                spellCheck={false}
                placeholder="@roads@example.org"
                disabled={busy}
                value={address}
                onChange={(event) => {
                  lookup.reset();
                  change.reset();
                  setAddress(event.target.value);
                }}
              />
            </Field>
            <Button
              type="submit"
              variant="outline"
              disabled={busy || !address.trim()}
            >
              Look up
            </Button>
          </form>
        </>
      )}
      {lookup.isPending && <p role="status">Looking up workspace...</p>}
      {list.isPending && <p role="status">Loading workspaces...</p>}
      {list.isError && (
        <p role="alert">
          Could not load your workspaces.{" "}
          <Button
            variant="outline"
            size="sm"
            onClick={() => void list.refetch()}
          >
            Retry
          </Button>
        </p>
      )}
      {(lookup.error || change.error) && (
        <p role="alert" className="text-destructive">
          {(lookup.error ?? change.error)?.message}
        </p>
      )}
      {verified && list.isSuccess && (
        <div className="flex flex-col items-start gap-1 motion-safe:animate-in motion-safe:fade-in">
          <strong>
            <bdi>{verified.name}</bdi> {verified.handle}
          </strong>
          <p className="text-muted-foreground">{verified.actor}</p>
          {known &&
          known.status !== "rejected" &&
          !(known.status === "unfollowed" && known.delivery === "sent") ? (
            <p>
              {known.status === "unfollowed"
                ? known.delivery === "failed"
                  ? "Select Retry below to unfollow this workspace."
                  : "Your unfollow request is pending."
                : "This workspace is in your list."}
            </p>
          ) : (
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                change.mutate({
                  data: {
                    action: "follow",
                    previous: known?.id ?? null,
                    workspace: verified,
                  },
                })
              }
            >
              Follow
            </Button>
          )}
        </div>
      )}
      {change.isPending && <p role="status">Saving...</p>}
      <ul className="divide-y" aria-live="polite">
        {rows.map(({ id, workspace, status, delivery, stories }) => {
          const stopped = status === "unfollowed";
          const failed = delivery === "failed";
          const label = failed
            ? stopped
              ? "Unfollow failed"
              : "Follow failed"
            : stopped && delivery === "queued"
              ? "Unfollowing..."
              : {
                  pending: "Pending",
                  accepted: "Accepted",
                  rejected: "Rejected",
                  unfollowed: "Unfollowed",
                }[status];
          const save = (action: "retry" | "unfollow" | "follow") =>
            change.mutate({ data: { action, previous: id, workspace } });
          return (
            <li key={id} className="flex flex-wrap items-center gap-2 py-3">
              <div className="min-w-0 flex-1 basis-52">
                <strong>
                  <bdi>{workspace.name}</bdi>
                </strong>
                <p className="text-muted-foreground">{workspace.handle}</p>
                <p
                  key={label}
                  className="motion-safe:animate-in motion-safe:fade-in"
                >
                  {label}
                </p>
              </div>
              {enabled && failed && (
                <Button size="sm" disabled={busy} onClick={() => save("retry")}>
                  Retry
                </Button>
              )}
              {enabled &&
                (status === "rejected" || (stopped && delivery === "sent") ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => save("follow")}
                  >
                    Follow again
                  </Button>
                ) : (
                  !stopped && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => save("unfollow")}
                    >
                      Unfollow
                    </Button>
                  )
                ))}
              {stories.length > 0 && (
                <ul className="flex w-full min-w-0 flex-col gap-3">
                  {stories.map((story) => (
                    <li
                      key={story.objectUri}
                      className="border-s-2 ps-3 wrap-anywhere"
                    >
                      <a
                        href={story.permalink}
                        rel="noreferrer"
                        className="font-semibold underline underline-offset-4"
                      >
                        <bdi>{story.title}</bdi>
                      </a>
                      <p dir="auto" className="mt-1 text-muted-foreground">
                        {story.summary}
                      </p>
                      <RemoteDiscussion
                        story={story}
                        followId={id}
                        handle={handle}
                        active={enabled && status === "accepted"}
                        refresh={list.refetch}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
