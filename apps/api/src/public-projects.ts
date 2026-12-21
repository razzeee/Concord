import { renderProjectPage } from "./public-pages.js";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { idSchema } from "@werkli/contracts";
import { visibleProject } from "@werkli/auth/federation";
import {
  type createDatabase,
  publicProjectRevisions as projects,
} from "@werkli/database";
import { protect } from "./public-stories.js";

type Project = typeof projects.$inferSelect;
type Database = ReturnType<typeof createDatabase>["db"];

export function projectSummary(row: Project) {
  return { url: `/api/public/projects/${row.projectId}`, revision: row.id };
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
