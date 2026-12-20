import { renderProjectPage } from "./public-pages.js";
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
import { protect } from "./public-stories.js";

type Project = typeof projects.$inferSelect;
type Database = ReturnType<typeof createDatabase>["db"];

export function projectSummary(row: Project) {
  return { url: `/api/public/projects/${row.projectId}`, revision: row.id };
}

export async function visibleProject(
  db: Pick<Database, "select" | "update" | "execute">,
  filter: ReturnType<typeof eq>,
  purpose: "read" | "discovery" = "read",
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
  if (purpose === "discovery" && visibility === null) return;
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
    return reply
      .type("text/html; charset=utf-8")
      .send(renderProjectPage(current));
  });
}
