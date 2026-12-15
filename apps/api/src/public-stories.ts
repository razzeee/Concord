import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  idSchema,
  publicStoryQuerySchema,
  submitReportSchema,
} from "@concord/contracts";
import {
  type createDatabase,
  abuseReports,
  publicStoryRevisions as revisions,
  users,
  publicStoryVisible,
  publicStoryFollows as follows,
  publicStoryNotifications as notifications,
} from "@concord/database";

type Revision = typeof revisions.$inferSelect;
type Database = ReturnType<typeof createDatabase>["db"];

function path(id: string) {
  return `/api/public/stories/${id}`;
}

export function summary(
  row: Revision | { storyId: string; id: string; title: string },
) {
  return {
    id: row.storyId,
    url: path(row.storyId),
    revision: row.id,
    title: "title" in row ? row.title : row.document.title,
  };
}

export function escape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function article(row: Revision) {
  const doc = row.document;
  const files = doc.attachments.map((file, index) => {
    const url = `${path(row.storyId)}/${row.id}/attachments/${index}`;
    return `<section><a href="${url}">${escape(file.label)}</a>${file.png ? `<img src="${url}" alt="${escape(file.label)}">` : `<p>${escape(file.text)}</p>`}</section>`;
  });
  const people = doc.contributors.map(
    (person) =>
      `<span>${person.avatarUrl ? `<img width="32" height="32" alt="" src="${escape(person.avatarUrl)}">` : ""}${escape(person.name)}</span>`,
  );
  const report = `/report/${row.id}`;
  const accounts = doc.contributors.map((person, index) =>
    doc.contributorIds[index]
      ? `<li><a href="${report}/${index}">Report account: ${escape(person.name)}</a></li>`
      : "",
  );
  return `<article>Story · ${escape(doc.status)}<h1>${escape(doc.title)}</h1>${people.join(" ")}<p>${escape(doc.text)}</p>${files.join("")}
  <details><summary>Report abuse</summary><ul><li><a href="${report}/contribution">Report this revision</a></li><li><a href="${report}/workspace">Report this workspace</a></li>${accounts.join("")}</ul></details></article>`;
}

function page(
  row: Revision,
  comparison: Revision | undefined,
  history: Pick<Revision, "id" | "publishedAt">[],
) {
  const url = path(row.storyId);
  const entries = history.map(({ id, publishedAt }, i) => {
    const label = `Revision ${history.length - i} · ${publishedAt.toISOString().slice(0, 10)}`;
    return `<li>${id === row.id ? `<strong>${label}</strong>` : `<a href="${url}?revision=${id}">${label}</a> · <a href="${url}?revision=${row.id}&amp;compare=${id}">Compare</a>`}</li>`;
  });
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(row.document.title)}</title>
  <style>html{color-scheme:light dark}body{font:1.1rem/1.6 system-ui;max-inline-size:44rem;margin:3rem auto;padding-inline:1rem;overflow-wrap:anywhere}h1{line-height:1.2}p{white-space:pre-wrap}img{display:block;max-inline-size:100%}span{display:inline-flex;align-items:center;gap:.5rem}section{border-block-start:1px solid GrayText;padding-block:1rem}</style>
  <main>${comparison ? `<h2>Compared with</h2>${article(comparison)}<hr><h2>Selected revision</h2>` : ""}${article(row)}
  <nav><h2>Public revisions</h2><a href="${url}">Latest revision</a><ul>${entries.join("")}</ul></nav></main></html>`;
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
  app.post("/api/reports", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const { revision, target, reason, contributor } = submitReportSchema.parse(
      request.body,
    );
    const [row] = await db
      .select({
        workspaceId: revisions.workspaceId,
        document: revisions.document,
      })
      .from(revisions)
      .where(and(eq(revisions.id, revision), publicStoryVisible()));
    if (!row) return reply.code(404).send();
    let targetId = target === "workspace" ? row.workspaceId : revision;
    if (target === "account") {
      const id = row.document.contributorIds[contributor ?? -1];
      if (!id) return reply.code(404).send();
      const [person] = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.id, id), isNull(users.deletedAt)));
      if (!person) return reply.code(404).send();
      targetId = id;
    }
    await db
      .insert(abuseReports)
      .values({ reporterId: user.id, revision, target, targetId, reason });
    return reply.code(204).send();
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
      url: `${path(row.storyId)}?revision=${row.id}`,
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
      const [row] = await db
        .select({ workspaceId: revisions.workspaceId })
        .from(revisions)
        .where(visible(storyId))
        .limit(1);
      if (!row) return reply.code(404).send();
      await db
        .insert(follows)
        .values({ storyId, userId: user.id, workspaceId: row.workspaceId })
        .onConflictDoNothing();
      return reply.code(204).send();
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
    const history = await db
      .select({ id: revisions.id, publishedAt: revisions.publishedAt })
      .from(revisions)
      .where(visible(storyId))
      .orderBy(desc(revisions.sequence));
    const current = query.revision ?? history[0]?.id;
    if (
      !current ||
      !history.some((r) => r.id === current) ||
      (query.compare !== undefined &&
        !history.some((r) => r.id === query.compare))
    )
      return reply.code(404).send();
    const rows = await db
      .select()
      .from(revisions)
      .where(
        and(
          visible(storyId),
          sql`${revisions.id} in (${current},${query.compare ?? current})`,
        ),
      );
    const row = rows.find((item) => item.id === current);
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
    return reply
      .type("text/html; charset=utf-8")
      .send(page(row, comparison, history));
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
