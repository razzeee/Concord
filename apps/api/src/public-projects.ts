import { and, eq, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { idSchema } from "@concord/contracts";
import { contextVisibility } from "@concord/auth";
import {
  type createDatabase,
  publicProjectRevisions as projects,
  repositoryConnections as connections,
  workspaces,
} from "@concord/database";
import { escape, protect } from "./public-stories.js";

type Project = typeof projects.$inferSelect;
type Database = ReturnType<typeof createDatabase>["db"];

export function projectSummary(row: Project) {
  return { url: `/api/public/projects/${row.projectId}`, revision: row.id };
}

function page(row: Project) {
  const sections = [
    ["initiative", "Roadmap"],
    ["feature", "Features"],
    ["requirement", "Requirements"],
    ["decision", "Decisions"],
  ].map(([type, heading]) => {
    const articles = row.documents
      .filter((doc) => doc.type === type)
      .map(
        (doc) =>
          `<article><h3>${escape(doc.title)}</h3><span>${escape(doc.status)}</span><p>${escape(doc.text)}</p>${doc.relationships.map((edge) => `<p>${escape(edge.type.replaceAll("-", " "))}: ${escape(edge.title)}</p>`).join("")}</article>`,
      );
    return articles.length
      ? `<section><h2>${heading}</h2>${articles.join("")}</section>`
      : "";
  });
  const date = row.publishedAt.toISOString().slice(0, 10);
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Project progress</title>
  <style>html{color-scheme:light dark}body{font:1.05rem/1.6 system-ui;max-inline-size:44rem;margin:3rem auto;padding-inline:1rem;overflow-wrap:anywhere}h1,h2,h3{line-height:1.2}h3{margin-block-end:.25rem}span{font-size:.9rem;text-transform:capitalize}p{white-space:pre-wrap}section{border-block-start:1px solid GrayText;margin-block-start:2rem}</style>
  <main><h1>Project progress</h1>${row.delivery ? `<p>Delivery: <strong>${escape(row.delivery)}</strong></p>` : ""}
  ${sections.join("")}<section><h2>Public activity</h2><p><time>${date}</time> · Project progress published</p></section></main></html>`;
}

export async function visibleProject(
  db: Database,
  filter: ReturnType<typeof eq>,
) {
  const active = and(filter, isNull(projects.withdrawnAt));
  const [current] = await db
    .select({
      id: projects.id,
      workspaceId: projects.workspaceId,
      publicContext: projects.publicContext,
      url: connections.url,
    })
    .from(projects)
    .leftJoin(
      connections,
      and(
        eq(connections.id, projects.connectionId),
        eq(connections.workspaceId, projects.workspaceId),
        eq(connections.kind, "context"),
        eq(connections.sourceGeneration, projects.sourceGeneration),
        isNull(connections.deletedAt),
        isNull(connections.pendingUrl),
      ),
    )
    .where(active);
  if (!current) return;
  const visibility = current.url
    ? await contextVisibility(db, current.workspaceId, current.url)
    : null;
  if (visibility !== current.publicContext) {
    await db
      .update(projects)
      .set({ withdrawnAt: new Date() })
      .where(and(active, eq(projects.id, current.id)));
    return;
  }
  const [verified] = await db
    .select({ row: projects, capabilities: workspaces.capabilities })
    .from(projects)
    .innerJoin(workspaces, eq(workspaces.id, projects.workspaceId))
    .innerJoin(
      connections,
      and(
        eq(connections.id, projects.connectionId),
        eq(connections.sourceGeneration, projects.sourceGeneration),
        isNull(connections.deletedAt),
        isNull(connections.pendingUrl),
      ),
    )
    .where(
      and(active, eq(projects.id, current.id), isNull(workspaces.archivedAt)),
    );
  return verified?.capabilities.includes("product") ? verified.row : undefined;
}

export function registerPublicProjects(app: FastifyInstance, db: Database) {
  app.get("/api/public/projects/:projectId", async (request, reply) => {
    protect(reply);
    const { projectId } = request.params as { projectId: string };
    if (!idSchema.safeParse(projectId).success) return reply.code(404).send();
    const current = await visibleProject(db, eq(projects.projectId, projectId));
    if (!current) return reply.code(404).send();
    return reply.type("text/html; charset=utf-8").send(page(current));
  });
}
