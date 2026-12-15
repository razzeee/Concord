import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { loadWorkspaceMembership } from "@concord/auth";
import { decideWorkspaceAction } from "@concord/policy";
import {
  idSchema,
  moderateDiscussionSchema,
  postCommentSchema,
} from "@concord/contracts";
import {
  type createDatabase,
  publicStoryRevisions as revisions,
  publicStoryVisible,
  storyComments as comments,
  commentDecisions as decisions,
  users,
  workspaces,
} from "@concord/database";

type Database = ReturnType<typeof createDatabase>["db"];
type Reader = Pick<Database, "select">;

export async function visibleComments(db: Reader, storyId: string) {
  const rows = await db
    .select({
      id: comments.id,
      replyTo: comments.replyTo,
      author: users.name,
      text: comments.text,
      createdAt: comments.createdAt,
    })
    .from(comments)
    .innerJoin(users, eq(users.id, comments.authorId))
    .innerJoin(revisions, eq(revisions.id, comments.revision))
    .where(
      and(
        eq(comments.storyId, storyId),
        eq(comments.status, "approved"),
        publicStoryVisible(),
      ),
    )
    .orderBy(comments.createdAt, comments.id);
  const visible = new Set(rows.map((row) => row.id));
  return rows.map((row) => ({
    ...row,
    replyTo: row.replyTo && visible.has(row.replyTo) ? row.replyTo : undefined,
    author: row.author.includes("@") ? "Participant" : row.author,
    createdAt: row.createdAt.toISOString(),
  }));
}

export function registerDiscussions(
  app: FastifyInstance,
  db: Database,
  requireUser: (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => Promise<{ id: string } | null>,
) {
  const path = "/api/discussions/:storyId";
  function handle(operation: "read" | "post" | "moderate") {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header("Cache-Control", "private, no-store");
      const user = await requireUser(request, reply);
      if (!user) return;
      const storyId = idSchema.parse(
        (request.params as { storyId: string }).storyId,
      );
      const result = await db.transaction(async (tx) => {
        const [workspace] = await tx
          .select({ id: workspaces.id })
          .from(workspaces)
          .innerJoin(revisions, eq(workspaces.id, revisions.workspaceId))
          .where(eq(revisions.storyId, storyId))
          .limit(1)
          .for(operation === "read" ? "share" : "update", { of: workspaces });
        if (!workspace) return { status: 404 };
        const workspaceId = workspace.id;
        const [story] = await tx
          .select({
            revision: revisions.id,
            title: sql<string>`${revisions.document}->>'title'`,
          })
          .from(revisions)
          .where(
            and(
              eq(revisions.storyId, storyId),
              eq(revisions.workspaceId, workspaceId),
              publicStoryVisible(),
            ),
          )
          .orderBy(desc(revisions.sequence))
          .limit(1);
        if (!story) return { status: 404 };
        const [active] = await tx
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.id, user.id), isNull(users.deactivatedAt)))
          .for("share");
        if (!active) return { status: 403 };
        const access = await loadWorkspaceMembership(tx, user.id, workspaceId, {
          includeOrganization: true,
          forShare: true,
        });
        const moderator =
          access &&
          decideWorkspaceAction(
            access.roles,
            access.capabilities,
            "workspace.setup",
            access.archived,
            access.organizationRole,
          ).outcome === "allow";
        if (operation === "moderate" && !moderator) return { status: 403 };
        const history = await tx
          .select({
            id: decisions.id,
            storyId: decisions.storyId,
            actorId: decisions.actorId,
            actor: users.name,
            reason: decisions.reason,
            change: decisions.change,
            createdAt: decisions.createdAt,
          })
          .from(decisions)
          .innerJoin(users, eq(users.id, decisions.actorId))
          .where(
            and(
              eq(decisions.workspaceId, workspaceId),
              moderator && operation !== "post"
                ? undefined
                : sql`(
            ${decisions.change}->>'action' = 'policy'
            or (${decisions.storyId} = ${storyId} and ${decisions.change}->>'action' in ('lock','unlock'))
            or ${decisions.change}->>'authorId' = ${user.id}
          )`,
            ),
          )
          .orderBy(desc(decisions.sequence));
        const version = history[0]?.id ?? null;
        const rule = history.find(
          (row) => row.change.action === "policy",
        )?.change;
        const policy = rule?.action === "policy" ? rule.policy : "disabled";
        const locked =
          history.find(
            (row) =>
              row.storyId === storyId &&
              (row.change.action === "lock" || row.change.action === "unlock"),
          )?.change.action === "lock";
        const blocks = new Map<string, boolean>();
        for (const { change } of history) {
          if ("authorId" in change && !blocks.has(change.authorId))
            blocks.set(change.authorId, change.action === "block");
        }
        const blocked = blocks.get(user.id) ?? false;
        const thread = and(
          eq(comments.storyId, storyId),
          inArray(
            comments.revision,
            tx
              .select({ id: revisions.id })
              .from(revisions)
              .where(and(eq(revisions.storyId, storyId), publicStoryVisible())),
          ),
        );
        if (operation === "moderate") {
          const input = moderateDiscussionSchema.parse(request.body);
          if (input.version !== version) return { status: 409 };
          const change = input.change;
          if ("commentId" in change) {
            const status = change.action === "approve" ? "approved" : "hidden";
            const [updated] = await tx
              .update(comments)
              .set({ status, reviewed: true })
              .where(
                and(
                  eq(comments.id, change.commentId),
                  thread,
                  ne(comments.status, status),
                ),
              )
              .returning({ id: comments.id });
            if (!updated) return { status: 409 };
          } else if ("authorId" in change) {
            if (change.action === "block") {
              const [participant] = await tx
                .select({ id: comments.id })
                .from(comments)
                .where(and(thread, eq(comments.authorId, change.authorId)))
                .limit(1);
              if (!participant || blocks.get(change.authorId))
                return { status: 409 };
            } else if (!blocks.get(change.authorId)) return { status: 409 };
          } else if (
            change.action === "policy"
              ? change.policy === policy
              : (change.action === "lock") === locked
          ) {
            return { status: 409 };
          }
          await tx.insert(decisions).values({
            workspaceId,
            storyId,
            actorId: user.id,
            reason: input.reason,
            change: input.change,
          });
          return { status: 204 };
        }
        if (operation === "post") {
          if (policy === "disabled" || locked || blocked)
            return { status: 403 };
          const { text, replyTo } = postCommentSchema.parse(request.body);
          if (replyTo) {
            const [parent] = await tx
              .select({ id: comments.id })
              .from(comments)
              .where(
                and(
                  thread,
                  eq(comments.id, replyTo),
                  eq(comments.status, "approved"),
                ),
              );
            if (!parent) return { status: 404 };
          }
          const [trusted] =
            policy === "first-post"
              ? await tx
                  .select({ id: comments.id })
                  .from(comments)
                  .innerJoin(revisions, eq(revisions.id, comments.revision))
                  .where(
                    and(
                      publicStoryVisible(),
                      eq(comments.workspaceId, workspaceId),
                      eq(comments.authorId, user.id),
                      eq(comments.reviewed, true),
                      eq(comments.status, "approved"),
                    ),
                  )
                  .limit(1)
              : [];
          const approved = policy === "immediate" || !!trusted;
          await tx.insert(comments).values({
            replyTo,
            workspaceId,
            storyId,
            revision: story.revision,
            authorId: user.id,
            text,
            status: approved ? "approved" : "pending",
          });
          return { status: 201, body: { approved } };
        }
        const queue = moderator
          ? await tx
              .select({
                id: comments.id,
                author: users.name,
                authorId: comments.authorId,
                text: comments.text,
                status: comments.status,
                createdAt: comments.createdAt,
              })
              .from(comments)
              .innerJoin(users, eq(users.id, comments.authorId))
              .where(thread)
              .orderBy(comments.createdAt, comments.id)
          : [];
        const blockedAuthors = moderator
          ? await tx
              .select({ id: users.id, name: users.name })
              .from(users)
              .where(
                inArray(
                  users.id,
                  [...blocks.keys()].filter((id) => blocks.get(id)),
                ),
              )
          : [];
        return {
          status: 200,
          body: {
            title: story.title,
            policy,
            locked,
            blocked,
            comments: await visibleComments(tx, storyId),
            moderation: moderator
              ? {
                  version,
                  blockedAuthors,
                  queue: queue.map((row) => ({
                    ...row,
                    createdAt: row.createdAt.toISOString(),
                  })),
                  history: history.map((row) => ({
                    ...row,
                    createdAt: row.createdAt.toISOString(),
                  })),
                }
              : null,
          },
        };
      });
      return reply.code(result.status).send(result.body);
    };
  }
  app.get(path, handle("read"));
  app.post(path, handle("post"));
  app.post(`${path}/moderation`, handle("moderate"));
}
