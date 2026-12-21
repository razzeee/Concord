import {
  renderStoryPage,
  publicStoryPath,
  publicStoryRevisionPath,
} from "./public-pages.js";
import {
  and,
  desc,
  eq,
  inArray,
  isNull,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { containsSecret } from "./publication-preview.js";
import { reviewedSuggestionDraft } from "./suggestion-publication.js";
import { visibleComments } from "./discussions.js";
import { availableComment } from "@werkli/auth/federation";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  idSchema,
  editSuggestionSchema,
  publicStoryQuerySchema,
  submitReportSchema,
} from "@werkli/contracts";
import {
  type createDatabase,
  abuseReports,
  storyComments as comments,
  documentSuggestions as suggestions,
  contextDrafts,
  suggestionPolicies,
  workspaces,
  publicStoryRevisions as revisions,
  users,
  publicStoryVisible,
  publicStoryFollows as follows,
  publicStoryNotifications as notifications,
} from "@werkli/database";

type Revision = typeof revisions.$inferSelect;
type Database = ReturnType<typeof createDatabase>["db"];

export function summary(
  row: Revision | { storyId: string; id: string; title: string },
) {
  return {
    id: row.storyId,
    url: publicStoryPath(row.storyId),
    revision: row.id,
    title: "title" in row ? row.title : row.document.title,
  };
}

export function protect(reply: FastifyReply) {
  reply
    .header("Cache-Control", "private, no-store")
    .header(
      "Content-Security-Policy",
      "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    )
    .header("X-Content-Type-Options", "nosniff")
    .header("Referrer-Policy", "no-referrer");
}

export function registerPublicStories(
  app: FastifyInstance,
  db: Database,
  requireUser: (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => Promise<{ id: string } | null>,
) {
  function visible(storyId: string) {
    return and(eq(revisions.storyId, storyId), publicStoryVisible());
  }
  async function lockPublicationWorkspace(
    tx: Pick<Database, "select">,
    filter: SQL,
  ) {
    const [workspace] = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .innerJoin(revisions, eq(workspaces.id, revisions.workspaceId))
      .where(filter)
      .limit(1)
      .for("share", { of: workspaces });
    return workspace;
  }
  async function suggestion(request: FastifyRequest, reply: FastifyReply) {
    protect(reply);
    const user = await requireUser(request, reply);
    if (!user) return;
    const revision = idSchema.parse(
      (request.params as { revision: string }).revision,
    );
    const change =
      request.method === "POST"
        ? editSuggestionSchema.parse(request.body)
        : null;
    const result = await db.transaction(async (tx) => {
      if (change) {
        await tx
          .select({ id: workspaces.id })
          .from(workspaces)
          .innerJoin(revisions, eq(workspaces.id, revisions.workspaceId))
          .where(eq(revisions.id, revision))
          .for("update", { of: workspaces });
      }
      const visibleRevision = and(
        eq(revisions.id, revision),
        publicStoryVisible(),
      );
      const [base] = await tx
        .select({
          workspaceId: revisions.workspaceId,
          storyId: revisions.storyId,
          document: revisions.document,
          mode: suggestionPolicies.mode,
        })
        .from(revisions)
        .leftJoin(
          suggestionPolicies,
          eq(suggestionPolicies.workspaceId, revisions.workspaceId),
        )
        .where(visibleRevision);
      if (!base) return 404;
      const mode = base.mode ?? "disabled";
      const [approved] =
        mode === "first-post" && change?.action === "submit"
          ? await tx
              .select({ version: suggestions.version })
              .from(suggestions)
              .innerJoin(revisions, eq(revisions.id, suggestions.revision))
              .where(
                and(
                  eq(revisions.workspaceId, base.workspaceId),
                  eq(suggestions.contributorId, user.id),
                  sql`${suggestions.status} = 'accepted'`,
                ),
              )
              .limit(1)
          : [];
      const own = and(
        eq(suggestions.revision, revision),
        eq(suggestions.contributorId, user.id),
      );
      const fields = {
        text: suggestions.text,
        status: suggestions.status,
        version: suggestions.version,
        posted: suggestions.posted,
        feedback: suggestions.feedback,
      };
      const latest = (submitted = false) =>
        tx
          .select({
            ...fields,
            publication: sql<"pending" | "published" | null>`(
            select case when ${contextDrafts.status}='published' then 'published'
              when ${contextDrafts.status} in ('publishing','reviewing') then 'pending' end
            from ${contextDrafts} where ${reviewedSuggestionDraft}
          )`,
          })
          .from(suggestions)
          .where(
            and(
              own,
              submitted
                ? inArray(suggestions.status, [
                    "submitted",
                    "changes_requested",
                    "declined",
                    "accepted",
                  ])
                : undefined,
            ),
          )
          .orderBy(desc(suggestions.version))
          .limit(1);
      let [proposal] = await latest();
      if (change) {
        if (change.action !== "withdraw" && mode === "disabled") return 403;
        if (change.action !== "withdraw" && containsSecret(change.text))
          return 400;
        if (change.version !== (proposal?.version ?? 0)) return 409;
        if (
          change.action === "withdraw" &&
          (!proposal || proposal.status === "withdrawn")
        )
          return 409;
        if (
          change.action === "submit" &&
          (mode !== change.mode || change.text === base.document.text.trim())
        )
          return 409;
        const status =
          change.action === "withdraw"
            ? "withdrawn"
            : change.action === "save"
              ? "draft"
              : "submitted";
        await tx.insert(suggestions).values({
          contributorId: user.id,
          revision,
          version: change.version + 1,
          status,
          text: change.action === "withdraw" ? proposal!.text : change.text,
          posted:
            status === "submitted" && (mode === "immediate" || !!approved),
        });
        [proposal] = await latest();
      }
      const [lastSubmission] = await latest(true);
      if (lastSubmission?.posted && proposal?.status !== "submitted") {
        const [withdrawal] = await tx
          .select({ version: suggestions.version })
          .from(suggestions)
          .where(and(own, eq(suggestions.status, "withdrawn")))
          .orderBy(desc(suggestions.version))
          .limit(1);
        if (withdrawal && withdrawal.version > lastSubmission.version)
          lastSubmission.posted = false;
      }
      if (!change) {
        const [visible] = await tx
          .select({ id: revisions.id })
          .from(revisions)
          .where(visibleRevision);
        if (!visible) return 404;
      }
      return {
        revision,
        url: publicStoryRevisionPath(base.storyId, revision),
        title: base.document.title,
        original: base.document.text,
        mode,
        proposal: proposal ?? null,
        lastSubmission: lastSubmission ?? null,
      };
    });
    if (typeof result === "number") return reply.code(result).send();
    return result;
  }
  app.get("/api/account/suggestions/:revision", suggestion);
  app.post("/api/account/suggestions/:revision", suggestion);
  app.post("/api/reports", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const { revision, target, reason, contributor, commentId } =
      submitReportSchema.parse(request.body);
    const reported = await db.transaction(async (tx) => {
      const match = eq(revisions.id, revision);
      if (!(await lockPublicationWorkspace(tx, match))) return false;
      const [row] = await tx
        .select({
          workspaceId: revisions.workspaceId,
          document: revisions.document,
        })
        .from(revisions)
        .where(and(match, publicStoryVisible()));
      if (!row) return false;
      let targetId = target === "workspace" ? row.workspaceId : revision;
      if (target === "reply") {
        if (!commentId) return false;
        const [comment] = await tx
          .select({ id: comments.id })
          .from(comments)
          .where(
            and(
              eq(comments.id, commentId),
              eq(comments.revision, revision),
              isNull(comments.authorId),
              eq(comments.status, "approved"),
              availableComment(),
            ),
          );
        if (!comment) return false;
        targetId = comment.id;
      }
      if (target === "account") {
        const id = row.document.contributorIds[contributor ?? -1];
        if (!id) return false;
        const [person] = await tx
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.id, id), isNull(users.deletedAt)))
          .for("share");
        if (!person) return false;
        targetId = id;
      }
      await tx
        .insert(abuseReports)
        .values({ reporterId: user.id, revision, target, targetId, reason });
      return true;
    });
    return reply.code(reported ? 204 : 404).send();
  });
  app.get("/api/account/story-notifications", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    protect(reply);
    const rows = await db
      .select({
        storyId: revisions.storyId,
        id: revisions.id,
        title: sql<string>`${revisions.document}->>'title'`,
      })
      .from(notifications)
      .innerJoin(follows, eq(follows.id, notifications.followId))
      .innerJoin(revisions, eq(revisions.id, notifications.revision))
      .where(and(eq(follows.userId, user.id), publicStoryVisible()))
      .orderBy(desc(revisions.sequence));
    return rows.map((row) => ({
      ...summary(row),
      url: publicStoryRevisionPath(row.storyId, row.id),
    }));
  });
  app.put(
    "/api/account/story-notifications/:storyId",
    async (request, reply) => {
      const user = await requireUser(request, reply);
      if (!user) return;
      const storyId = idSchema.parse(
        (request.params as { storyId: string }).storyId,
      );
      const followed = await db.transaction(async (tx) => {
        const workspace = await lockPublicationWorkspace(
          tx,
          eq(revisions.storyId, storyId),
        );
        if (!workspace) return false;
        const [revision] = await tx
          .select({ id: revisions.id })
          .from(revisions)
          .where(and(visible(storyId), eq(revisions.workspaceId, workspace.id)))
          .limit(1);
        if (!revision) return false;
        await tx
          .insert(follows)
          .values({ storyId, userId: user.id, workspaceId: workspace.id })
          .onConflictDoNothing();
        return true;
      });
      return reply.code(followed ? 204 : 404).send();
    },
  );
  app.delete(
    "/api/account/story-notifications/:storyId",
    async (request, reply) => {
      const user = await requireUser(request, reply);
      if (!user) return;
      const storyId = idSchema.parse(
        (request.params as { storyId: string }).storyId,
      );
      await db
        .delete(follows)
        .where(and(eq(follows.userId, user.id), eq(follows.storyId, storyId)));
      return reply.code(204).send();
    },
  );
  app.get("/api/public/stories/:storyId", async (request, reply) => {
    protect(reply);
    const { storyId } = request.params as { storyId: string };
    if (!idSchema.safeParse(storyId).success) return reply.code(404).send();
    const query = publicStoryQuerySchema.parse(request.query);
    if (
      (query.revision !== undefined &&
        !idSchema.safeParse(query.revision).success) ||
      (query.compare !== undefined &&
        !idSchema.safeParse(query.compare).success)
    )
      return reply.code(404).send();
    const current =
      query.revision ??
      db
        .select({ id: revisions.id })
        .from(revisions)
        .where(visible(storyId))
        .orderBy(desc(revisions.sequence))
        .limit(1);
    const rows = await db
      .select()
      .from(revisions)
      .where(
        and(
          visible(storyId),
          or(
            eq(revisions.id, current),
            query.compare ? eq(revisions.id, query.compare) : undefined,
          ),
        ),
      )
      .orderBy(desc(revisions.sequence));
    const row = query.revision
      ? rows.find((item) => item.id === query.revision)
      : rows[0];
    const comparison = rows.find((item) => item.id === query.compare);
    if (!row || (query.compare && !comparison)) return reply.code(404).send();
    const ids = rows.flatMap((item) => item.document.contributorIds);
    if (ids.length) {
      const people = await db
        .select({ id: users.id })
        .from(users)
        .where(and(inArray(users.id, ids), isNull(users.deletedAt)));
      const active = new Set(people.map((person) => person.id));
      for (const { document } of rows) {
        document.contributors = document.contributors.map((person, index) => {
          if (active.has(document.contributorIds[index]!)) return person;
          document.contributorIds[index] = "";
          return { name: "Ghost", avatarUrl: null };
        });
      }
    }
    const latest = db
      .selectDistinctOn([suggestions.contributorId], {
        id: suggestions.id,
        contributorId: suggestions.contributorId,
        text: suggestions.text,
        posted: suggestions.posted,
        createdAt: suggestions.createdAt,
      })
      .from(suggestions)
      .where(
        and(eq(suggestions.revision, row.id), ne(suggestions.status, "draft")),
      )
      .orderBy(suggestions.contributorId, desc(suggestions.version))
      .as("latest");
    const proposals = await db
      .select({
        id: latest.id,
        name: users.name,
        deletedAt: users.deletedAt,
        text: latest.text,
      })
      .from(latest)
      .innerJoin(users, eq(users.id, latest.contributorId))
      .where(eq(latest.posted, true))
      .orderBy(desc(latest.createdAt), latest.id);
    const comments = await visibleComments(db, storyId);
    const history = await db
      .select({ id: revisions.id, publishedAt: revisions.publishedAt })
      .from(revisions)
      .where(visible(storyId))
      .orderBy(desc(revisions.sequence));
    if (!rows.every((item) => history.some((entry) => entry.id === item.id)))
      return reply.code(404).send();
    return reply.type("text/html; charset=utf-8").send(
      renderStoryPage(
        row,
        comparison,
        history,
        proposals.map(({ id, name, deletedAt, text }) => ({
          id,
          name: deletedAt
            ? "Ghost"
            : name.includes("@") || containsSecret(name)
              ? "Contributor"
              : name,
          text,
        })),
        comments,
      ),
    );
  });
  app.get(
    "/api/public/stories/:storyId/:revision/attachments/:index",
    async (request, reply) => {
      protect(reply);
      const { storyId, revision, index } = request.params as {
        storyId: string;
        revision: string;
        index: string;
      };
      if (!idSchema.safeParse(storyId).success || !/^(0|[1-9]\d*)$/.test(index))
        return reply.code(404).send();
      if (!idSchema.safeParse(revision).success) return reply.code(404).send();
      const [row] = await db
        .select()
        .from(revisions)
        .where(and(visible(storyId), eq(revisions.id, revision)));
      const file = row?.document.attachments[Number(index)];
      if (!file) return reply.code(404).send();
      return file.png
        ? reply.type("image/png").send(Buffer.from(file.png, "base64"))
        : reply.type("text/plain; charset=utf-8").send(file.text);
    },
  );
}
