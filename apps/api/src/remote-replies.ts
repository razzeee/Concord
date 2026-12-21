import { z } from "zod";
import { loadWorkspaceMembership } from "@werkli/auth";
import { decideWorkspaceAction } from "@werkli/policy";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { parseFragment } from "parse5";
import {
  type createDatabase,
  storyComments as comments,
  skippedStoryReplies as skipped,
  commentDecisions as decisions,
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

const audience = z.union([z.string(), z.array(z.string())]);
const isPublic = (to: z.infer<typeof audience>) =>
  [to].flat().includes("https://www.w3.org/ns/activitystreams#Public");

export function replyActivity(uri: z.ZodString) {
  return z.object({
    type: z.literal("Create"),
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
    }),
  });
}

export function availableComment() {
  return sql`(${comments.postId} is null or (
    exists (select from federated_stories p where p.id = ${comments.postId} and p.retired_at is null)
    and not exists (
      select from federation_blocks b
      where (b.workspace_id is null or b.workspace_id = ${comments.workspaceId})
        and ((b.kind = 'actor' and b.target = ${comments.remoteActor})
          or (b.kind = 'domain' and b.target = split_part(${comments.remoteActor}, '/', 3)))
    )
  ))`;
}

type Database = ReturnType<typeof createDatabase>["db"];

export async function receiveReply(
  db: Database,
  workspaceId: string,
  origin: string,
  activity: z.infer<ReturnType<typeof replyActivity>>,
) {
  const { actor, object: note } = activity;
  if (
    note.attributedTo !== actor ||
    new URL(note.id).origin !== new URL(actor).origin ||
    new URL(actor).origin === origin
  )
    return 403;
  if (!isPublic(activity.to) || !isPublic(note.to)) return 202;
  const nodes = parseFragment(note.content).childNodes.reverse();
  const parts: string[] = [];
  while (nodes.length) {
    const node = nodes.pop()!;
    if ("value" in node) parts.push(node.value);
    if (!("tagName" in node)) continue;
    if (node.tagName === "p" || node.tagName === "br") parts.push("\n");
    if (["p", "span", "a", "strong", "em", "i", "b"].includes(node.tagName))
      nodes.push(...node.childNodes.reverse());
  }
  const text = parts.join("").trim();
  if (!text || text.length > 4000 || text.includes("\0")) return 400;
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
    const [parent] = await tx
      .select({ id: comments.id, postId: comments.postId })
      .from(comments)
      .innerJoin(revisions, eq(revisions.id, comments.revision))
      .where(
        and(
          eq(comments.workspaceId, workspaceId),
          eq(comments.objectUri, note.inReplyTo),
          eq(comments.status, "approved"),
          publicStoryVisible(),
          availableComment(),
        ),
      );
    const [post] = await tx
      .select({
        id: posts.id,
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
          parent?.postId
            ? eq(posts.id, parent.postId)
            : eq(posts.objectUri, note.inReplyTo),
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
            eq(skipped.objectUri, note.id),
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
