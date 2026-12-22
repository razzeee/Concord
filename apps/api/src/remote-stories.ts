import { idSchema } from "@werkli/contracts";
import {
  type createDatabase,
  remoteWorkspaceFollows as follows,
  remoteStories,
  remoteStoryActivities,
} from "@werkli/database";
import { and, eq, isNotNull, lt } from "drizzle-orm";
import { type DefaultTreeAdapterMap, parseFragment } from "parse5";
import { z } from "zod";
import { publicStoryRevisionPath } from "./public-pages.js";
import { pauseStatus } from "./federation-pause.js";

const uri = z.string().max(2048).url();
const publicAddress = z.literal("https://www.w3.org/ns/activitystreams#Public");
const audience = z.union([
  publicAddress,
  z.array(z.string()).refine((to) => to.includes(publicAddress.value)),
]);
const note = z.object({
  id: uri,
  type: z.literal("Note"),
  attributedTo: uri,
  to: audience,
  inReplyTo: z.null().optional(),
  name: z.string().trim().min(1).max(1024),
  content: z.string().max(16384),
  url: uri,
  published: z.iso.datetime(),
});

const create = z.object({
  id: uri,
  actor: uri,
  type: z.literal("Create"),
  to: audience,
  object: note,
});
export const storyActivity = z.discriminatedUnion("type", [
  create,
  create.extend({
    type: z.literal("Update"),
    object: note.extend({ updated: z.iso.datetime() }),
  }),
  create.extend({
    type: z.literal("Delete"),
    to: audience.optional(),
    object: z.union([uri, z.object({ id: uri, type: z.literal("Tombstone") })]),
  }),
]);

function summary(content: string) {
  const paragraphs = parseFragment(content).childNodes.filter(
    (node) => "tagName" in node && node.tagName === "p",
  );
  const paragraph = paragraphs[1];
  if (!paragraph || !("childNodes" in paragraph)) return null;
  return Array.from(plainText(paragraph.childNodes)).slice(0, 280).join("");
}

export function plainText(children: DefaultTreeAdapterMap["childNode"][]) {
  const nodes = [...children].reverse();
  let text = "";
  while (nodes.length) {
    const node = nodes.pop()!;
    if ("value" in node) text += node.value;
    if (!("tagName" in node)) continue;
    if (node.tagName === "br" || node.tagName === "p") text += "\n";
    if (["p", "strong", "em", "b", "i", "a", "span"].includes(node.tagName))
      nodes.push(...[...node.childNodes].reverse());
  }
  return text.trim();
}

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

function representation(actor: string, object: z.infer<typeof note>) {
  const url = new URL(object.url);
  const storyId = url.pathname.split("/").at(-1);
  const revision = url.searchParams.get("revision");
  if (
    object.attributedTo !== actor ||
    !storyId ||
    !revision ||
    !idSchema.safeParse(storyId).success ||
    !idSchema.safeParse(revision).success ||
    object.url !==
      new URL(actor).origin + publicStoryRevisionPath(storyId, revision)
  )
    return null;
  const text = summary(object.content);
  if (text === null) return null;
  return {
    objectUri: object.id,
    title: object.name,
    summary: text,
    permalink: object.url,
  };
}

export async function receiveStory(
  tx: Transaction,
  userId: string,
  activity: z.infer<typeof storyActivity>,
) {
  const { actor, object, type } = activity;
  const objectUri = typeof object === "string" ? object : object.id;
  const prefix = `${actor}/stories/`;
  if (
    !objectUri.startsWith(prefix) ||
    !idSchema.safeParse(objectUri.slice(prefix.length)).success
  )
    return 400;
  const story = type === "Delete" ? null : representation(actor, object);
  if (type !== "Delete" && !story) return 400;
  const paused = type !== "Delete" && (await pauseStatus(tx, null)).paused;
  const [follow] = await tx
    .select()
    .from(follows)
    .where(
      and(
        eq(follows.userId, userId),
        eq(follows.actor, actor),
        eq(follows.current, true),
      ),
    )
    .for("update");
  if (
    !follow ||
    (follow.status !== "accepted" &&
      !(type === "Delete" && follow.status === "unfollowed"))
  )
    return 403;
  const [receipt] = await tx
    .insert(remoteStoryActivities)
    .values({
      followId: follow.id,
      activity: activity.id,
      objectUri,
      kind: type,
    })
    .onConflictDoNothing()
    .returning();
  if (paused) return 403;
  if (!receipt) return 202;
  const target = [remoteStories.userId, remoteStories.objectUri];
  if (type === "Delete") {
    await tx
      .insert(remoteStories)
      .values({
        userId,
        followId: follow.id,
        objectUri,
        version: receipt.receivedAt,
        story: null,
      })
      .onConflictDoUpdate({ target, set: { story: null } });
    return 202;
  }
  const published = new Date(object.published);
  if (published < follow.changedAt) return 202;
  const version = type === "Create" ? published : new Date(object.updated);
  if (version < published) return 202;
  const insert = tx.insert(remoteStories).values({
    userId,
    followId: follow.id,
    objectUri,
    version,
    story,
  });
  if (type === "Create") await insert.onConflictDoNothing();
  else
    await insert.onConflictDoUpdate({
      target,
      set: { story, version },
      setWhere: and(
        eq(remoteStories.followId, follow.id),
        isNotNull(remoteStories.story),
        lt(remoteStories.version, version),
      )!,
    });
  return 202;
}
