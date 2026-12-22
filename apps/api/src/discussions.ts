import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { loadWorkspaceMembership } from "@werkli/auth";
import { decideWorkspaceAction } from "@werkli/policy";
import { availableComment, answerContext } from "@werkli/auth/federation";
import type { federationSettings } from "./federation.js";
import { removalStatus } from "./withdraw-reply.js";
import {
  idSchema,
  moderateDiscussionSchema,
  postCommentSchema,
} from "@werkli/contracts";
import {
  type createDatabase,
  publicStoryRevisions as revisions,
  publicStoryVisible,
  storyComments as comments,
  storyReplyDeliveries as deliveries,
  commentDecisions as decisions,
  replyChanges,
  federationHandles as handles,
  users,
  workspaces,
} from "@werkli/database";

type Database = ReturnType<typeof createDatabase>["db"];
type Reader = Pick<Database, "select">;

const commentAuthor = sql<string>`coalesce(${comments.remoteActor},
  case when ${comments.personalActor} is not null and ${users.deletedAt} is null then
    (select '@'||handle||'@'||split_part(origin,'/',3) from federation_handles where user_id=${comments.authorId})
  end,${users.name})`;

export async function visibleComments(db: Reader, storyId: string) {
  const rows = await db
    .select({
      id: comments.id,
      replyTo: comments.replyTo,
      author: commentAuthor,
      personal: sql<boolean>`${comments.personalActor} is not null`,
      remoteRevision: sql<
        string | null
      >`case when ${comments.remoteActor} is not null then ${comments.revision} end`,
      text: comments.text,
      createdAt: comments.createdAt,
    })
    .from(comments)
    .leftJoin(users, eq(users.id, comments.authorId))
    .innerJoin(revisions, eq(revisions.id, comments.revision))
    .where(
      and(
        eq(comments.storyId, storyId),
        eq(comments.status, "approved"),
        availableComment(),
        publicStoryVisible(),
      ),
    )
    .orderBy(comments.createdAt, comments.id);
  const visible = new Set(rows.map((row) => row.id));
  return rows.map(({ personal, ...row }) => ({
    ...row,
    replyTo: row.replyTo && visible.has(row.replyTo) ? row.replyTo : undefined,
    remoteRevision: row.remoteRevision ?? undefined,
    author:
      !personal && !row.remoteRevision && row.author.includes("@")
        ? "Participant"
        : row.author,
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
  settings: ReturnType<typeof federationSettings>,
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
        const latest = history[0]?.id;
        const [edit] =
          moderator && latest && operation !== "post"
            ? await tx
                .select({ version: replyChanges.version })
                .from(replyChanges)
                .where(eq(replyChanges.decisionId, latest))
                .orderBy(desc(replyChanges.sequence))
                .limit(1)
            : [];
        const version = edit?.version ?? latest ?? null;
        const rule = history.find(
          (row) => row.change.action === "policy",
        )?.change;
        const policy = rule?.action === "policy" ? rule.policy : "disabled";
        const [identity] =
          moderator &&
          operation !== "post" &&
          settings.operatorEnabled &&
          settings.originReady
            ? await tx
                .select({ id: handles.workspaceId })
                .from(handles)
                .where(
                  and(
                    eq(handles.workspaceId, workspaceId),
                    eq(handles.origin, settings.origin),
                    eq(handles.enabled, true),
                  ),
                )
                .for("share")
            : [];
        const remoteRule = history.find(
          (row) => row.change.action === "remote-policy",
        )?.change;
        const remotePolicy =
          remoteRule?.action === "remote-policy"
            ? remoteRule.policy
            : "disabled";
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
          availableComment(),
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
          if (
            change.action === "remote-policy" &&
            !identity &&
            change.policy !== "disabled"
          )
            return { status: 403 };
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
            change.action === "remote-policy"
              ? change.policy === remotePolicy
              : change.action === "policy"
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
        const input =
          operation === "post"
            ? postCommentSchema.parse(request.body)
            : undefined;
        const context =
          (!input || input.publish) &&
          !blocked &&
          !locked &&
          policy !== "disabled" &&
          settings.operatorEnabled &&
          settings.originReady &&
          settings.trusted(request)
            ? await answerContext(
                tx,
                settings.origin,
                workspaceId,
                storyId,
                user.id,
                decideWorkspaceAction,
              )
            : undefined;
        if (input) {
          if (policy === "disabled" || locked || blocked)
            return { status: 403 };
          const { text, replyTo, publish } = input;
          if (
            publish &&
            (!context ||
              context.identity !== publish.identity ||
              context.post.uri !== publish.post ||
              (replyTo && !context.thread.some((row) => row.id === replyTo)))
          )
            return { status: 409 };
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
                      availableComment(),
                    ),
                  )
                  .limit(1)
              : [];
          const approved = policy === "immediate" || !!trusted;
          const objectUri =
            publish && context
              ? `${context.actor}/replies/${publish.id}`
              : undefined;
          const [inserted] = await tx
            .insert(comments)
            .values({
              ...(publish && context
                ? {
                    id: publish.id,
                    objectUri,
                    activityUri: `${objectUri}/create`,
                    postId: context.post.id,
                    personalActor: context.actor,
                    grantId: context.person.grant,
                  }
                : {}),
              replyTo,
              workspaceId,
              storyId,
              revision: story.revision,
              authorId: user.id,
              text,
              status: approved ? "approved" : "pending",
            })
            .onConflictDoNothing()
            .returning({ id: comments.id });
          if (publish && context) {
            if (!inserted) {
              const [existing] = await tx
                .select()
                .from(comments)
                .where(eq(comments.id, publish.id));
              if (
                !existing ||
                existing.authorId !== user.id ||
                existing.postId !== context.post.id ||
                existing.text !== text ||
                existing.replyTo !== (replyTo ?? null) ||
                existing.grantId !== context.person.grant
              )
                return { status: 409 };
              return {
                status: 201,
                body: { approved: existing.status === "approved" },
              };
            }
            if (!context.recipients.size)
              context.recipients.set(context.post.actor, null);
            await tx.insert(deliveries).values(
              [...context.recipients].map(([actor, inbox]) => ({
                commentId: inserted.id,
                actor,
                inbox,
              })),
            );
          }
          return { status: 201, body: { approved } };
        }
        const withdrawals = await tx
          .select({
            id: comments.id,
            status: removalStatus(comments.objectUri),
          })
          .from(comments)
          .where(
            and(
              eq(comments.storyId, storyId),
              eq(comments.authorId, user.id),
              sql`${comments.personalActor} is not null and ${comments.remoteDeletedAt} is not null`,
            ),
          )
          .orderBy(desc(comments.remoteDeletedAt));
        const outgoing = await tx
          .select({
            id: comments.id,
            text: comments.text,
            status: sql<string>`case
            when ${comments.status}='hidden' or bool_or(${deliveries.status}='cancelled') then 'cancelled'
            when ${comments.status}='pending' then 'review'
            when bool_or(${deliveries.status}='retrying') then 'retrying'
            when bool_or(${deliveries.status}='pending') then 'pending'
            when bool_and(${deliveries.inbox} is null) then 'published'
            else 'sent' end`,
          })
          .from(comments)
          .innerJoin(deliveries, eq(deliveries.commentId, comments.id))
          .where(and(thread, eq(comments.authorId, user.id)))
          .groupBy(comments.id)
          .orderBy(desc(comments.createdAt));
        const queue = moderator
          ? await tx
              .select({
                id: comments.id,
                author: commentAuthor,
                authorId: comments.authorId,
                text: comments.text,
                status: comments.status,
                createdAt: comments.createdAt,
              })
              .from(comments)
              .leftJoin(users, eq(users.id, comments.authorId))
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
            publicSend: context
              ? {
                  post: context.post.uri,
                  identity: context.identity,
                  audience: "Public",
                  parents: context.thread.map((row) => row.id),
                }
              : undefined,
            outgoing: outgoing.length ? outgoing : undefined,
            withdrawals: withdrawals.length ? withdrawals : undefined,
            policy,
            locked,
            blocked,
            comments: await visibleComments(tx, storyId),
            moderation: moderator
              ? {
                  version,
                  remotePolicy:
                    identity || remoteRule ? remotePolicy : undefined,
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
