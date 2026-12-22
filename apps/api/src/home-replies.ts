import type { sendRemoteReplySchema } from "@werkli/contracts";
import {
  type createDatabase,
  federationHandles as handles,
  remoteWorkspaceFollows as follows,
  remoteStories as stories,
  remoteReplies as replies,
  remoteStoryActivities as receipts,
} from "@werkli/database";
import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { parseFragment } from "parse5";
import { plainText } from "./remote-stories.js";
import { peerBlocked } from "./federation-blocks.js";
import { pauseStatus } from "./federation-pause.js";
import { removalStatus } from "./withdraw-reply.js";
import { replyDeleted } from "./reply-tombstones.js";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const uri = z.string().url().max(2048);
const addresses = z.union([uri, z.array(uri)]);
const audience = { to: addresses, cc: addresses.optional() };
export const answerActivity = z.object({
  type: z.literal("Create"),
  actor: uri,
  id: uri,
  ...audience,
  object: z.object({
    type: z.literal("Note"),
    id: uri,
    attributedTo: uri,
    inReplyTo: uri,
    ...audience,
    tag: z
      .array(z.object({ type: z.string(), href: uri.optional() }))
      .optional(),
    content: z.string().max(16000),
  }),
});

export async function deleteAnswer(
  tx: Transaction,
  userId: string,
  actor: string,
  objectUri: string,
) {
  if (!objectUri.startsWith(`${actor}/`)) return 403;
  await replyDeleted(tx, "personal", userId, actor, objectUri, "Delete");
  const [target] = await tx
    .select({ followId: follows.id })
    .from(follows)
    .innerJoin(replies, eq(replies.followId, follows.id))
    .where(
      and(
        eq(follows.userId, userId),
        eq(replies.objectUri, objectUri),
        eq(replies.author, actor),
        isNull(replies.delivery),
        isNull(replies.deletedAt),
      ),
    )
    .for("update");
  if (!target) return 202;
  await tx
    .update(replies)
    .set({ content: "", deletedAt: new Date() })
    .where(
      and(
        eq(replies.followId, target.followId),
        eq(replies.objectUri, objectUri),
      ),
    );
  await tx
    .update(replies)
    .set({ delivery: "failed" })
    .where(
      and(
        eq(replies.followId, target.followId),
        eq(replies.parent, objectUri),
        eq(replies.delivery, "queued"),
      ),
    );
  return 202;
}

export async function receiveAnswer(
  tx: Transaction,
  userId: string,
  person: string,
  activity: z.infer<typeof answerActivity>,
) {
  const { actor, object } = activity;
  for (const message of [activity, object]) {
    if (
      ![message.to]
        .flat()
        .includes("https://www.w3.org/ns/activitystreams#Public") ||
      ![message.to, message.cc].flat().includes(person)
    )
      return 403;
  }
  if (
    object.attributedTo !== actor ||
    !object.id.startsWith(`${actor}/`) ||
    new URL(object.id).href !== object.id
  )
    return 403;
  const content = plainText(parseFragment(object.content).childNodes);
  if (!content || content.length > 4000 || content.includes("\0")) return 400;
  if (await replyDeleted(tx, "personal", userId, actor, object.id, "Create"))
    return 202;
  const mentioned =
    object.tag?.some((tag) => tag.type === "Mention" && tag.href === person) ??
    false;
  const { paused } = await pauseStatus(tx, null);
  const [row] = await tx
    .select({ parent: replies, workspace: follows.actor })
    .from(replies)
    .innerJoin(follows, eq(follows.id, replies.followId))
    .innerJoin(
      stories,
      and(
        eq(stories.followId, follows.id),
        eq(stories.objectUri, replies.storyUri),
      ),
    )
    .where(
      and(
        eq(replies.objectUri, object.inReplyTo),
        isNull(replies.deletedAt),
        eq(follows.userId, userId),
        eq(follows.current, true),
        eq(follows.status, "accepted"),
        isNotNull(stories.story),
      ),
    )
    .for("share");
  if (
    !row ||
    new URL(row.workspace).origin !== new URL(actor).origin ||
    (await peerBlocked(tx, null, row.workspace))
  )
    return 403;
  const { parent } = row;
  if (parent.author === person && !parent.attempt) return 403;
  if (
    parent.author !== person &&
    (!mentioned || (await peerBlocked(tx, null, parent.author)))
  )
    return 403;
  if (paused) {
    await tx
      .insert(receipts)
      .values({
        followId: parent.followId,
        activity: activity.id,
        objectUri: object.id,
        kind: "SkippedReply",
      })
      .onConflictDoNothing();
    return 403;
  }
  const [skipped] = await tx
    .select({ id: receipts.activity })
    .from(receipts)
    .where(
      and(
        eq(receipts.followId, parent.followId),
        eq(receipts.kind, "SkippedReply"),
        or(
          eq(receipts.activity, activity.id),
          eq(receipts.objectUri, object.id),
        ),
      ),
    )
    .limit(1);
  if (skipped) return 202;
  await tx
    .insert(replies)
    .values({
      followId: parent.followId,
      storyUri: parent.storyUri,
      parent: parent.objectUri,
      content,
      mentioned,
      author: actor,
      objectUri: object.id,
      activity: activity.id,
    })
    .onConflictDoNothing();
  return 202;
}

export async function queueReply(
  tx: Transaction,
  userId: string,
  origin: string,
  input: z.infer<typeof sendRemoteReplySchema>,
) {
  const [identity] = await tx
    .select({
      personalActorId: handles.personalActorId,
      handle: handles.handle,
    })
    .from(handles)
    .where(
      and(
        eq(handles.userId, userId),
        eq(handles.origin, origin),
        eq(handles.enabled, true),
      ),
    )
    .for("share");
  if (
    !identity?.personalActorId ||
    input.identity !== `@${identity.handle}@${new URL(origin).host}`
  )
    return 403;
  const author = `${origin}/api/federation/actors/person-${identity.personalActorId}`;
  await tx.execute(
    sql`select pg_advisory_xact_lock_shared(hashtext('federation_blocks'))`,
  );
  const { id, parent, followId, text: content } = input;
  const [follow] = await tx
    .select()
    .from(follows)
    .where(
      and(
        eq(follows.id, followId),
        eq(follows.userId, userId),
        eq(follows.current, true),
        eq(follows.status, "accepted"),
      ),
    )
    .for("update");
  if (
    !follow ||
    (await peerBlocked(tx, null, follow.actor)) ||
    (await peerBlocked(tx, null, follow.inbox))
  )
    return 409;
  const [previous] = await tx
    .select()
    .from(replies)
    .where(and(eq(replies.followId, followId), eq(replies.objectUri, parent)));
  if (
    previous &&
    (previous.deletedAt ||
      (previous.delivery && previous.delivery !== "sent") ||
      (previous.author !== author &&
        (await peerBlocked(tx, null, previous.author))))
  )
    return 409;
  const storyUri = previous?.storyUri ?? parent;
  const [story] = await tx
    .select()
    .from(stories)
    .where(
      and(
        eq(stories.followId, followId),
        eq(stories.objectUri, storyUri),
        isNotNull(stories.story),
      ),
    );
  if (!story) return 409;
  const objectUri = `${author}/replies/${id}`;
  if (!input.retry)
    await tx
      .insert(replies)
      .values({
        id,
        followId,
        storyUri,
        objectUri,
        activity: `${objectUri}/create`,
        author,
        parent,
        content,
        delivery: "queued",
      })
      .onConflictDoNothing();
  const [saved] = await tx
    .select()
    .from(replies)
    .where(
      and(
        eq(replies.id, id),
        isNull(replies.deletedAt),
        eq(replies.followId, followId),
        eq(replies.author, author),
        eq(replies.parent, parent),
        eq(replies.content, content),
      ),
    )
    .for("update");
  if (!saved || (input.retry && saved.delivery !== "failed")) return 409;
  if (input.retry)
    await tx
      .update(replies)
      .set({ delivery: "queued", attempt: null, availableAt: new Date() })
      .where(eq(replies.id, id));
  return 200;
}

export const thread = sql`jsonb_build_object('replies', coalesce((
  with visible as (
    select * from ${replies} r
    where r.follow_id = ${stories.followId} and r.story_uri = ${stories.objectUri}
      and r.deleted_at is null and not exists (
        select from federation_blocks b where b.workspace_id is null and
          ((b.kind='actor' and b.target=r.author) or (b.kind='domain' and b.target=split_part(r.author,'/',3)))
      )
  )
  select jsonb_agg(jsonb_build_object(
    'id', r.id, 'objectUri', r.object_uri, 'author', r.author,
    'parent', case when r.parent = r.story_uri or p.id is not null then r.parent end,
    'text', r.content, 'delivery', r.delivery, 'mentioned', r.mentioned
  ) order by r.created_at, r.id)
  from visible r left join visible p on p.object_uri = r.parent
), '[]'::jsonb)) || jsonb_strip_nulls(jsonb_build_object('withdrawals', (
  select jsonb_agg(jsonb_build_object('id', r.id, 'status', ${removalStatus(sql`r.object_uri`)}) order by r.deleted_at desc)
  from ${replies} r where r.follow_id=${stories.followId} and r.story_uri=${stories.objectUri}
    and r.deleted_at is not null and r.delivery is not null
)))`;
