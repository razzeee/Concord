import { useState } from "react";
import { usePostApiAccountFederationReplies } from "@/api/generated/werkli";
import type { GetApiAccountFederationFollowing200ItemStoriesItem as Story } from "@/api/generated/models";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { ReplyWithdrawal } from "./reply-withdrawal";

type Reply = Story["replies"][number];

export function RemoteDiscussion({
  story,
  followId,
  handle,
  active,
  refresh,
}: {
  story: Story;
  followId: string;
  handle: string;
  active: boolean;
  refresh: () => Promise<unknown>;
}) {
  const [draft, setDraft] = useState<{
    id: string;
    parent: string;
    text: string;
  }>();
  const send = usePostApiAccountFederationReplies({
    mutation: {
      gcTime: 0,
      onSuccess: (_, variables) => {
        if (!variables.data.retry) setDraft(undefined);
      },
      onSettled: async () => {
        await refresh();
      },
    },
  });
  const children = new Map<string, Reply[]>();
  for (const reply of story.replies) {
    const parent = reply.parent ?? story.objectUri;
    const siblings = children.get(parent) ?? [];
    siblings.push(reply);
    children.set(parent, siblings);
  }
  const composing =
    draft &&
    (draft.parent === story.objectUri ||
      story.replies.some((item) => item.objectUri === draft.parent));
  function branch(
    parent: string,
    depth: number,
    canReply = true,
  ): React.ReactNode {
    const replies = children.get(parent);
    const current = draft?.parent === parent ? draft : undefined;
    return (
      <>
        {active &&
          canReply &&
          (current ? (
            <form
              className="my-2 flex flex-col gap-2 motion-safe:animate-in motion-safe:fade-in"
              onSubmit={(event) => {
                event.preventDefault();
                if (current.text.trim() && !send.isPending)
                  send.mutate({
                    data: {
                      ...current,
                      identity: handle,
                      followId,
                      audience: "public",
                    },
                  });
              }}
            >
              <Field>
                <FieldLabel htmlFor={current.id}>Public reply</FieldLabel>
                <Textarea
                  id={current.id}
                  required
                  maxLength={4000}
                  value={current.text}
                  disabled={send.isPending}
                  onChange={(event) =>
                    setDraft({
                      ...current,
                      id:
                        send.variables?.data.id === current.id
                          ? crypto.randomUUID()
                          : current.id,
                      text: event.target.value,
                    })
                  }
                />
              </Field>
              <p>
                Anyone can read your reply as <strong>{handle}</strong>. Other
                servers may keep a copy.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="submit"
                  size="sm"
                  disabled={send.isPending || !current.text.trim()}
                >
                  Send publicly
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={send.isPending}
                  onClick={() => {
                    send.reset();
                    setDraft(undefined);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            !composing && (
              <Button
                size="sm"
                variant="outline"
                disabled={send.isPending}
                onClick={() =>
                  setDraft({ parent, id: crypto.randomUUID(), text: "" })
                }
              >
                Reply
              </Button>
            )
          ))}
        {replies && (
          <ul className={depth < 3 ? "border-s-2 ps-3" : undefined}>
            {replies.map((reply) => (
              <li
                key={reply.id}
                className="mt-3 flex flex-col items-start gap-1 motion-safe:animate-in motion-safe:fade-in"
              >
                <strong>
                  <bdi>{reply.delivery ? handle : reply.author}</bdi>
                </strong>
                {reply.mentioned && (
                  <span className="text-muted-foreground">Mentioned you</span>
                )}
                <p dir="auto" className="whitespace-pre-wrap">
                  {reply.text}
                </p>
                {reply.delivery && (
                  <p className="text-muted-foreground">
                    {
                      {
                        queued: "Pending delivery",
                        failed: "Delivery failed",
                        sent: "Delivered",
                      }[reply.delivery]
                    }
                  </p>
                )}
                {reply.delivery && (
                  <ReplyWithdrawal
                    id={reply.id}
                    source="home"
                    refresh={refresh}
                  />
                )}
                {active && reply.parent && reply.delivery === "failed" && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={send.isPending}
                    onClick={() =>
                      reply.parent &&
                      send.mutate({
                        data: {
                          followId,
                          identity: handle,
                          audience: "public",
                          id: reply.id,
                          text: reply.text,
                          parent: reply.parent,
                          retry: true,
                        },
                      })
                    }
                  >
                    Retry public reply
                  </Button>
                )}
                {branch(
                  reply.objectUri,
                  depth + 1,
                  !reply.delivery || reply.delivery === "sent",
                )}
              </li>
            ))}
          </ul>
        )}
      </>
    );
  }
  return (
    <div className="mt-2">
      {branch(story.objectUri, 0)}
      {story.withdrawals?.map((row) => (
        <ReplyWithdrawal
          key={row.id}
          {...row}
          source="home"
          refresh={refresh}
        />
      ))}
      {send.isPending && <p role="status">Sending reply...</p>}
      {send.error && <p role="alert">{send.error.message}</p>}
    </div>
  );
}
