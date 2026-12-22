import { z } from "zod";
import { loadWorkspaceMembership } from "@werkli/auth";
import { availableComment } from "@werkli/auth/federation";
import { decideWorkspaceAction } from "@werkli/policy";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { parseFragment } from "parse5";
import {
  type createDatabase,
  storyComments as comments,
  skippedStoryReplies as skipped,
  commentDecisions as decisions,
  replyChanges,
  federatedStories as posts,
  federationHandles as handles,
  publicStoryRevisions as revisions,
  publicStoryVisible,
  workspaceAvailable,
  workspaces,
  users,
} from "@werkli/database";
import { peerBlocked } from "./federation-blocks.js";
import { pauseStatus } from "./federation-pause.js";
import { replyDeleted } from "./reply-tombstones.js";

const audience = z.union([z.string(), z.array(z.string())]);
const isPublic = (to: z.infer<typeof audience>) =>
  [to].flat().includes("https://www.w3.org/ns/activitystreams#Public");

export function replyActivity(uri: z.ZodString) {
  return z.discriminatedUnion("type", [
    z.object({
      type: z.enum(["Create", "Update"]),
      id: uri,
      actor: uri,
      to: audience,
      object: z.object({
        type: z.literal("Note"),
        id: uri,
        attributedTo: uri,
        inReplyTo: uri,
        to: audience,
        content: z.string().max(16000),
        updated: z.iso.datetime({ offset: true }).optional(),
      }),
    }),
    z.object({
      type: z.literal("Delete"),
      id: uri,
      actor: uri,
      object: z.union([
        uri,
        z.object({
          type: z.literal("Tombstone"),
          id: uri,
          attributedTo: uri.optional(),
        }),
      ]),
    }),
  ]);
}

type Database = ReturnType<typeof createDatabase>["db"];

function replyText(content: string) {
  const nodes = parseFragment(content).childNodes.reverse();
  const parts: string[] = [];
  while (nodes.length) {
    const node = nodes.pop()!;
    if ("value" in node) parts.push(node.value);
    if (!("tagName" in node)) continue;
    if (node.tagName === "p" || node.tagName === "br") parts.push("\n");
    if (["p", "span", "a", "strong", "em", "i", "b"].includes(node.tagName))
      nodes.push(...node.childNodes.reverse());
  }
  return parts.join("").trim();
}

export async function receiveReply(
  db: Database,
  workspaceId: string,
  origin: string,
  activity: z.infer<ReturnType<typeof replyActivity>>,
  remoteInbox: string,
) {
  const { actor, object } = activity;
  const objectUri = typeof object === "string" ? object : object.id;
  if (
    (typeof object !== "string" &&
      object.attributedTo &&
      object.attributedTo !== actor) ||
    new URL(objectUri).origin !== new URL(actor).origin ||
    new URL(actor).origin === origin
  )
    return 403;
  return db.transaction(async (tx) => {
    const [workspace] = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(
        and(eq(workspaces.id, workspaceId), workspaceAvailable(workspaces.id)),
      )
      .for("update");
    if (!workspace) return 404;
    await tx.execute(
      sql`select pg_advisory_xact_lock_shared(hashtext('federation_blocks'))`,
    );
    if (await peerBlocked(tx, workspaceId, actor)) return 403;
    const [current] =
      activity.type === "Create"
        ? []
        : await tx
            .select()
            .from(comments)
            .where(
              and(
                eq(comments.workspaceId, workspaceId),
                eq(comments.objectUri, objectUri),
              ),
            );
    if (current && current.remoteActor !== actor) return 403;
    if (
      !current &&
      activity.type !== "Update" &&
      (await replyDeleted(
        tx,
        "workspace",
        workspaceId,
        actor,
        objectUri,
        activity.type,
      ))
    )
      return 202;
    if (current?.remoteDeletedAt || (!current && activity.type !== "Create"))
      return 202;
    if (!current) {
      const [duplicate] = await tx
        .select({ id: replyChanges.sequence })
        .from(replyChanges)
        .where(eq(replyChanges.activityUri, activity.id));
      if (duplicate) return 202;
    } else {
      const [original] = await tx
        .select({ id: comments.id })
        .from(comments)
        .where(eq(comments.activityUri, activity.id));
      if (original) return 202;
    }
    async function recordChange(commentId: string, paused = false) {
      const [decision] = paused
        ? []
        : await tx
            .select({ id: decisions.id })
            .from(decisions)
            .where(eq(decisions.workspaceId, workspaceId))
            .orderBy(desc(decisions.sequence))
            .limit(1);
      const [receipt] = await tx
        .insert(replyChanges)
        .values({
          activityUri: activity.id,
          commentId,
          decisionId: decision?.id,
        })
        .onConflictDoNothing()
        .returning({ id: replyChanges.sequence });
      return receipt;
    }
    if (activity.type === "Delete") {
      if (current && (await recordChange(current.id)))
        await tx
          .update(comments)
          .set({
            text: "",
            status: "hidden",
            reviewed: false,
            remoteDeletedAt: new Date(),
          })
          .where(eq(comments.id, current.id));
      return 202;
    }
    const note = activity.object;
    if (!isPublic(activity.to) || !isPublic(note.to)) return 202;
    const text = replyText(note.content);
    if (!text || text.length > 4000 || text.includes("\0")) return 400;
    const [parent] = await tx
      .select({ id: comments.id, postId: comments.postId })
      .from(comments)
      .innerJoin(revisions, eq(revisions.id, comments.revision))
      .where(
        and(
          eq(comments.workspaceId, workspaceId),
          eq(comments.objectUri, note.inReplyTo),
          current
            ? undefined
            : and(
                eq(comments.status, "approved"),
                publicStoryVisible(),
                availableComment(),
              ),
        ),
      );
    const postId = current?.postId ?? parent?.postId;
    const [post] = await tx
      .select({
        id: posts.id,
        objectUri: posts.objectUri,
        storyId: posts.storyId,
        revision: posts.revision,
        approvedBy: posts.approvedBy,
      })
      .from(posts)
      .innerJoin(revisions, eq(revisions.id, posts.revision))
      .innerJoin(handles, eq(handles.workspaceId, revisions.workspaceId))
      .innerJoin(users, eq(users.id, posts.approvedBy))
      .where(
        and(
          postId ? eq(posts.id, postId) : eq(posts.objectUri, note.inReplyTo),
          eq(revisions.workspaceId, workspaceId),
          isNull(posts.retiredAt),
          isNull(users.deactivatedAt),
          isNull(users.deletedAt),
          eq(users.suspended, false),
          publicStoryVisible(),
          eq(handles.origin, origin),
          eq(handles.enabled, true),
        ),
      )
      .for("share");
    if (!post) return 202;
    if ((await pauseStatus(tx, workspaceId)).paused) {
      if (current) {
        await recordChange(current.id, true);
        return 403;
      }
      await tx
        .insert(skipped)
        .values({
          workspaceId,
          activityUri: activity.id,
          objectUri: note.id,
        })
        .onConflictDoNothing();
      return 403;
    }
    const [replay] = await tx
      .select({ id: skipped.activityUri })
      .from(skipped)
      .where(
        and(
          eq(skipped.workspaceId, workspaceId),
          or(
            eq(skipped.activityUri, activity.id),
            current ? undefined : eq(skipped.objectUri, note.id),
          ),
        ),
      )
      .limit(1);
    if (replay) return 202;
    const access = await loadWorkspaceMembership(
      tx,
      post.approvedBy,
      workspaceId,
      { forShare: true, includeOrganization: true },
    );
    if (
      !access ||
      decideWorkspaceAction(
        access.roles,
        access.capabilities,
        "workspace.setup",
        access.archived,
        access.organizationRole,
      ).outcome !== "allow"
    )
      return 202;
    const [rule] = await tx
      .select({ change: decisions.change })
      .from(decisions)
      .where(
        and(
          eq(decisions.workspaceId, workspaceId),
          sql`${decisions.change}->>'action' = 'remote-policy'`,
        ),
      )
      .orderBy(desc(decisions.sequence))
      .limit(1);
    if (
      rule?.change.action !== "remote-policy" ||
      rule.change.policy === "disabled"
    )
      return 202;
    const [lock] = await tx
      .select({ change: decisions.change })
      .from(decisions)
      .where(
        and(
          eq(decisions.storyId, post.storyId),
          sql`${decisions.change}->>'action' in ('lock','unlock')`,
        ),
      )
      .orderBy(desc(decisions.sequence))
      .limit(1);
    if (lock?.change.action === "lock") return 202;
    if (current) {
      if (
        current.postId !== post.id ||
        (!current.replyTo && note.inReplyTo !== post.objectUri) ||
        current.replyTo !== (parent?.id ?? null)
      )
        return 403;
      if (current.status === "hidden") return 202;
      const updated = note.updated ? new Date(note.updated) : null;
      if (
        current.remoteUpdatedAt &&
        (!updated || updated <= current.remoteUpdatedAt)
      )
        return 202;
      if (!(await recordChange(current.id))) return 202;
      await tx
        .update(comments)
        .set({
          text,
          remoteUpdatedAt: updated,
          reviewed: false,
          status: rule.change.policy === "immediate" ? "approved" : "pending",
        })
        .where(eq(comments.id, current.id));
      return 202;
    }
    const [trusted] =
      rule.change.policy === "first-post"
        ? await tx
            .select({ id: comments.id })
            .from(comments)
            .innerJoin(revisions, eq(revisions.id, comments.revision))
            .where(
              and(
                eq(comments.workspaceId, workspaceId),
                eq(comments.remoteActor, actor),
                eq(comments.status, "approved"),
                eq(comments.reviewed, true),
                publicStoryVisible(),
                availableComment(),
              ),
            )
            .limit(1)
        : [];
    await tx
      .insert(comments)
      .values({
        workspaceId,
        storyId: post.storyId,
        revision: post.revision,
        postId: post.id,
        replyTo: parent?.id,
        activityUri: activity.id,
        objectUri: note.id,
        remoteActor: actor,
        remoteInbox,
        text,
        status:
          rule.change.policy === "immediate" || trusted
            ? "approved"
            : "pending",
      })
      .onConflictDoNothing();
    return 202;
  });
}
