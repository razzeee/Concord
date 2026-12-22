import { useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { commentPolicySchema, type CommentDecision } from "@werkli/contracts";
import type { GetApiDiscussionsStoryId200 } from "@/api/generated/models";
import { Dialog, FormDialogContent } from "@/components/ui/dialog";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import * as werkli from "@/api/generated/werkli";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { ReplyWithdrawal } from "@/reply-withdrawal";
import {
  pagePad,
  pageTitle,
  sessionOptions,
  useDocumentTitle,
} from "@/lib/page-primitives";

const policies = {
  disabled: "Comments are disabled.",
  "first-post":
    "Your comments need review until a moderator approves your first comment.",
  "review-all": "A moderator reviews every comment before it appears.",
  immediate: "Comments appear immediately.",
};

const deliveryLabels = {
  review: "Public reply awaiting review",
  pending: "Public delivery pending",
  retrying: "Delivery failed. Retrying automatically.",
  sent: "Public reply sent",
  published: "Published here. No remote participants.",
  cancelled: "Public delivery stopped",
};

export default function DiscussionPage({ storyId }: { storyId: string }) {
  const session = werkli.useGetApiSession(sessionOptions);
  const query = werkli.useGetApiDiscussionsStoryId(storyId, {
    query: {
      enabled: !!session.data?.user && !session.data.impersonation,
      retry: false,
      refetchInterval: 2000,
      gcTime: 0,
    },
  });
  const post = werkli.usePostApiDiscussionsStoryId();
  const sendId = useRef<string | null>(null);
  const [text, setText] = useState("");
  const [replyTo, setReplyTo] = useState<string>();
  const input = useRef<HTMLTextAreaElement>(null);
  const discussion = query.data;
  const visible = new Map(
    discussion?.comments.map((comment) => [comment.id, comment]),
  );
  const parent = replyTo && visible.get(replyTo);
  const audience = discussion?.publicSend;
  const canSend = audience && (!replyTo || audience.parents.includes(replyTo));
  function submit(publicly: boolean) {
    const publish =
      publicly && audience
        ? {
            post: audience.post,
            identity: audience.identity,
            audience: audience.audience,
            id: (sendId.current ??= crypto.randomUUID()),
          }
        : undefined;
    post.mutate(
      {
        storyId,
        data: {
          text,
          ...(replyTo ? { replyTo } : {}),
          ...(publish ? { publish } : {}),
        },
      },
      {
        onSuccess: () => {
          setText("");
          setReplyTo(undefined);
          sendId.current = null;
        },
        onSettled: () => void query.refetch(),
      },
    );
  }
  const canReply =
    discussion &&
    !discussion.locked &&
    !discussion.blocked &&
    discussion.policy !== "disabled";
  function commentLinks(id: string) {
    const comment = visible.get(id);
    if (!comment) return null;
    return (
      <>
        <a
          className="text-sm underline"
          href={`/api/public/stories/${storyId}#comment-${id}`}
        >
          Public link
        </a>
        {comment.remoteRevision && (
          <a
            className="text-sm underline"
            href={`/report/${comment.remoteRevision}/${id}`}
          >
            Report reply
          </a>
        )}
        {comment.replyTo && (
          <a className="text-sm underline" href={`#comment-${comment.replyTo}`}>
            In reply to
          </a>
        )}
        {canReply && (
          <Button
            size="sm"
            variant="outline"
            disabled={post.isPending}
            onClick={() => {
              setReplyTo(id);
              sendId.current = null;
              post.reset();
              input.current?.focus();
            }}
          >
            Reply
          </Button>
        )}
      </>
    );
  }
  useDocumentTitle("Discussion");
  return (
    <main
      className={`mx-auto flex max-w-2xl flex-col gap-5 wrap-anywhere ${pagePad}`}
    >
      <a
        className="self-start underline"
        href={`/api/public/stories/${storyId}`}
      >
        View public Story
      </a>
      <h1 className={pageTitle}>{discussion?.title ?? "Story"} discussion</h1>
      {session.isPending ? null : !session.data?.user ? (
        <p>
          <Link className="underline" to="/login" target="_blank">
            Sign in
          </Link>{" "}
          in a new tab, then return to join the discussion.
        </p>
      ) : session.data.impersonation ? (
        <p>Stop impersonating this user to join the discussion.</p>
      ) : query.isError ? (
        <p role="alert">
          Could not load this discussion. Check that the Story is still public.
        </p>
      ) : discussion ? (
        <>
          {discussion.blocked ? (
            <p>You cannot comment in this workspace.</p>
          ) : discussion.locked ? (
            <p>This discussion is locked.</p>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                {policies[discussion.policy]}
              </p>
              {discussion.policy !== "disabled" && (
                <form
                  className="flex flex-col gap-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    submit(false);
                  }}
                >
                  {replyTo && (
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      {parent ? (
                        <a className="underline" href={`#comment-${replyTo}`}>
                          Replying to {parent.author}
                        </a>
                      ) : (
                        "This comment is no longer available."
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={post.isPending}
                        onClick={() => {
                          setReplyTo(undefined);
                          sendId.current = null;
                          post.reset();
                          input.current?.focus();
                        }}
                      >
                        Cancel reply
                      </Button>
                    </div>
                  )}
                  <Field>
                    <FieldLabel htmlFor="comment">Your comment</FieldLabel>
                    <Textarea
                      ref={input}
                      id="comment"
                      rows={3}
                      maxLength={4000}
                      value={text}
                      disabled={post.isPending}
                      onChange={(event) => {
                        setText(event.target.value);
                        sendId.current = null;
                        post.reset();
                      }}
                    />
                  </Field>
                  <div className="flex flex-wrap items-center gap-3">
                    <Button
                      type="submit"
                      disabled={
                        !text.trim() || post.isPending || (!!replyTo && !parent)
                      }
                    >
                      {canSend
                        ? "Post locally"
                        : replyTo
                          ? "Post reply"
                          : "Post comment"}
                    </Button>
                    {post.isSuccess && !post.variables?.data.publish && (
                      <span role="status">
                        {post.data.approved
                          ? "Comment posted"
                          : "Awaiting review"}
                      </span>
                    )}
                    {post.isError && (
                      <span role="alert">
                        Could not post. Check the discussion and try again.
                      </span>
                    )}
                  </div>
                  {canSend && (
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
                      <div className="flex-1 basis-64 text-sm">
                        <p>
                          Public reply as <strong>{audience.identity}</strong>
                        </p>
                        <p className="text-muted-foreground">
                          Anyone can read it. Other servers can keep a copy.
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={!text.trim() || post.isPending}
                        onClick={() => submit(true)}
                      >
                        Send publicly
                      </Button>
                    </div>
                  )}
                </form>
              )}
            </>
          )}
          {discussion.outgoing?.map((row) => (
            <div
              key={row.id}
              className="flex flex-wrap items-center gap-2 text-sm"
            >
              <p role="status">
                <span
                  key={row.status}
                  className="motion-safe:animate-in motion-safe:fade-in"
                >
                  {deliveryLabels[row.status]}
                </span>{" "}
                {visible.has(row.id) ? (
                  <a className="underline" href={`#comment-${row.id}`}>
                    View reply
                  </a>
                ) : (
                  row.text
                )}
              </p>
              <ReplyWithdrawal
                id={row.id}
                source="local"
                refresh={query.refetch}
              />
            </div>
          ))}
          {discussion.withdrawals?.map((row) => (
            <ReplyWithdrawal
              key={row.id}
              {...row}
              source="local"
              refresh={query.refetch}
            />
          ))}
          {discussion.moderation ? (
            <Moderation
              commentLinks={commentLinks}
              storyId={storyId}
              discussion={discussion}
              refresh={() => void query.refetch()}
            />
          ) : (
            discussion.comments.map((comment) => (
              <article
                key={comment.id}
                id={`comment-${comment.id}`}
                className="flex flex-col gap-2 border-t pt-4"
              >
                <header className="flex flex-wrap items-baseline gap-2">
                  <strong>{comment.author}</strong>
                  <time
                    className="text-sm text-muted-foreground"
                    dateTime={comment.createdAt}
                  >
                    {new Date(comment.createdAt).toLocaleString()}
                  </time>
                  {commentLinks(comment.id)}
                </header>
                <p className="whitespace-pre-wrap">{comment.text}</p>
              </article>
            ))
          )}
        </>
      ) : (
        <p>Loading discussion…</p>
      )}
    </main>
  );
}

const policyLabels = {
  disabled: "Disabled",
  "first-post": "Review first post",
  "review-all": "Review all comments",
  immediate: "Post immediately",
};

function Moderation({
  commentLinks,
  storyId,
  discussion,
  refresh,
}: {
  commentLinks: (id: string) => ReactNode;
  storyId: string;
  discussion: GetApiDiscussionsStoryId200;
  refresh: () => void;
}) {
  const moderate = werkli.usePostApiDiscussionsStoryIdModeration();
  const [pending, setPending] = useState<{
    title: string;
    change: CommentDecision;
    version: string | null;
  } | null>(null);
  const [reason, setReason] = useState("");
  const { moderation, locked, policy } = discussion;
  if (!moderation) return null;
  const { version, blockedAuthors, queue, history, remotePolicy } = moderation;
  function decide(title: string, change: CommentDecision) {
    moderate.reset();
    setReason("");
    setPending({ title, change, version });
  }
  const lock = locked ? "Unlock discussion" : "Lock discussion";
  return (
    <section className="flex flex-col gap-4 border-t pt-5">
      <h2 className="text-lg font-semibold">Moderation</h2>
      <div className="flex flex-wrap items-end gap-3">
        <Field className="w-auto">
          <FieldLabel htmlFor="policy">Workspace comment policy</FieldLabel>
          <NativeSelect
            id="policy"
            value={policy}
            onChange={(event) => {
              const next = commentPolicySchema.parse(event.target.value);
              decide(`Change workspace policy to "${policyLabels[next]}"?`, {
                action: "policy",
                policy: next,
              });
            }}
          >
            {commentPolicySchema.options.map((value) => (
              <NativeSelectOption key={value} value={value}>
                {policyLabels[value]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        {remotePolicy === "disabled" ? (
          <Button
            variant="outline"
            onClick={() =>
              decide(
                "Enable remote replies and review each author's first post?",
                { action: "remote-policy", policy: "first-post" },
              )
            }
          >
            Enable remote replies
          </Button>
        ) : (
          remotePolicy && (
            <Field className="w-auto">
              <FieldLabel htmlFor="remote-policy">
                Workspace remote replies
              </FieldLabel>
              <NativeSelect
                id="remote-policy"
                value={remotePolicy}
                onChange={(event) => {
                  const next = commentPolicySchema.parse(event.target.value);
                  decide(`Change remote replies to "${policyLabels[next]}"?`, {
                    action: "remote-policy",
                    policy: next,
                  });
                }}
              >
                {commentPolicySchema.options.map((value) => (
                  <NativeSelectOption key={value} value={value}>
                    {policyLabels[value]}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          )
        )}
        <Button
          variant="outline"
          onClick={() =>
            decide(`${lock}?`, { action: locked ? "unlock" : "lock" })
          }
        >
          {lock}
        </Button>
      </div>
      {remotePolicy && (
        <p className="text-sm text-muted-foreground">
          {(remotePolicy === "disabled" || remotePolicy === "first-post") &&
            "First-post review lets remote authors post immediately while a reply you approved stays public in this workspace. "}
          Hiding a reply here cannot remove copies on other servers.
        </p>
      )}
      {blockedAuthors.map((author) => (
        <Button
          className="self-start"
          key={author.id}
          variant="outline"
          onClick={() =>
            decide(`Unblock ${author.name} in this workspace?`, {
              action: "unblock",
              authorId: author.id,
            })
          }
        >
          Unblock {author.name}
        </Button>
      ))}
      {queue.map(({ authorId, ...comment }) => (
        <article
          className="flex flex-col gap-2 border-t pt-4"
          key={comment.id}
          id={`comment-${comment.id}`}
        >
          <header className="flex flex-wrap items-baseline gap-2">
            <strong>{comment.author}</strong>
            <time
              className="text-sm text-muted-foreground"
              dateTime={comment.createdAt}
            >
              {new Date(comment.createdAt).toLocaleString()}
            </time>
            <span className="text-sm">
              {comment.status === "approved"
                ? "Public"
                : comment.status === "pending"
                  ? "Awaiting review"
                  : "Hidden"}
            </span>
            {commentLinks(comment.id)}
          </header>
          <p className="whitespace-pre-wrap">{comment.text}</p>
          <div className="flex flex-wrap gap-2">
            {comment.status !== "approved" && (
              <Button
                size="sm"
                onClick={() =>
                  decide(`Publish this comment by ${comment.author}?`, {
                    action: "approve",
                    commentId: comment.id,
                  })
                }
              >
                {comment.status === "hidden" ? "Restore" : "Approve"}
              </Button>
            )}
            {comment.status !== "hidden" && (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  decide(`Hide this comment by ${comment.author}?`, {
                    action: "hide",
                    commentId: comment.id,
                  })
                }
              >
                Hide
              </Button>
            )}
            {authorId &&
              !blockedAuthors.some((person) => person.id === authorId) && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    decide(
                      `Block comments by ${comment.author} in this workspace?`,
                      { action: "block", authorId },
                    )
                  }
                >
                  Block participant
                </Button>
              )}
          </div>
        </article>
      ))}
      {history.length > 0 && (
        <details>
          <summary>Workspace moderation history</summary>
          {history.map(
            (
              { actor, actorId, reason, change, createdAt, storyId: target },
              i,
            ) => (
              <article key={i} className="py-2 text-sm">
                <strong>{actor}</strong> ·{" "}
                {new Date(createdAt).toLocaleString()}
                <p>
                  {change.action === "remote-policy"
                    ? `Remote replies: ${policyLabels[change.policy]}`
                    : change.action === "policy"
                      ? policyLabels[change.policy]
                      : `${change.action}: ${"commentId" in change ? change.commentId : "authorId" in change ? change.authorId : target}`}
                </p>
                <p className="whitespace-pre-wrap">{reason}</p>
                <p className="text-muted-foreground">Moderator ID: {actorId}</p>
              </article>
            ),
          )}
        </details>
      )}
      <Dialog
        open={!!pending}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
      >
        <FormDialogContent
          title={pending?.title}
          description="Only workspace moderators can see the reason."
          footer={
            <>
              <Button variant="outline" onClick={() => setPending(null)}>
                Cancel
              </Button>
              <Button
                disabled={
                  !reason.trim() ||
                  moderate.isPending ||
                  pending?.version !== version
                }
                onClick={() => {
                  if (pending)
                    moderate.mutate(
                      {
                        storyId,
                        data: {
                          reason,
                          version: pending.version,
                          change: pending.change,
                        },
                      },
                      { onSuccess: () => setPending(null), onSettled: refresh },
                    );
                }}
              >
                Confirm
              </Button>
            </>
          }
        >
          <Field>
            <FieldLabel htmlFor="reason">Reason</FieldLabel>
            <Textarea
              id="reason"
              maxLength={1000}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>
          {pending && (moderate.isError || pending.version !== version) && (
            <p role="alert">
              Close this dialog and check the latest discussion before trying
              again.
            </p>
          )}
        </FormDialogContent>
      </Dialog>
    </section>
  );
}
