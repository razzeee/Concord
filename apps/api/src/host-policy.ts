import { executionDisabled, storageGuard } from "@werkli/commands/host-policy";
import type { FastifyInstance } from "fastify";

const executionRoutes = [
  "/api/runner-devices",
  "/api/internal/command-policy-decisions",
  "/api/internal/schedules",
  "/api/internal/workbench",
  "/api/webhooks/schedules",
];
const workspace = "/api/workspaces/:workspaceId/";
const executionActions = [
  "agents",
  "analysis-sessions",
  "changes/ai-review-input",
  "changes/draft-document",
  "changes/draft-story",
  "changes/suggest",
  "code-reviews/run",
  "drafts/:draftId/ai-review",
  "mcp",
  "personal-runners",
  "schedules",
  "stories/implement",
  "stories/:storyArtifactId/browser-checks",
  "stories/:storyArtifactId/penpot-mockup",
  "workbench",
];

function matches(route: string, paths: string[]) {
  return paths.some((path) => route === path || route.startsWith(`${path}/`));
}

function requiresExecution(route: string, method: string) {
  if (matches(route, executionRoutes)) return true;
  if (route.startsWith("/api/account/runners")) return method === "POST";
  if (!route.startsWith(workspace)) return false;
  const action = route.slice(workspace.length);
  if (method === "DELETE" || action === "schedules/:scheduleId/pause")
    return false;
  if (method === "GET" || method === "HEAD")
    return action === "agents/models" || matches(action, ["workbench"]);
  return matches(action, executionActions);
}

function needsStorage(route: string, method: string) {
  if (
    method === "GET" ||
    method === "HEAD" ||
    method === "DELETE" ||
    method === "OPTIONS"
  )
    return false;
  return !matches(route, [
    "/api/auth/login",
    "/api/auth/logout",
    "/api/session",
    "/api/admin/invitations",
    "/api/admin/auth/signup",
    "/api/admin/auth/registration",
    "/api/admin/suspensions",
    "/api/admin/reports",
    "/api/reports",
    `${workspace}invitations/revoke`,
    `${workspace}imports/:importId/cancel`,
    "/api/system/workspaces/:workspaceId/worktrees/cleanup",
  ]);
}

function addsBulkData(route: string) {
  if (route.startsWith(workspace))
    return matches(route.slice(workspace.length), [
      "imports",
      "invitations",
      "repositories",
      "penpot",
      "workbench",
      "stories/bulk-edit",
    ]);
  return (
    route === "/api/workspaces" ||
    route === "/api/admin/users" ||
    route === "/api/organizations" ||
    matches(route, [
      "/api/auth/signup",
      "/api/webhooks/penpot",
      "/api/webhooks/git-forge",
    ])
  );
}

export function registerHostPolicy(app: FastifyInstance) {
  const disabled = executionDisabled();
  const storage = storageGuard();
  if (disabled || storage) {
    app.addHook("onRequest", async (request, reply) => {
      const route = request.routeOptions.url;
      if (!route) return;
      if (disabled && requiresExecution(route, request.method)) {
        if (route.startsWith("/api/internal/command-policy-decisions/"))
          return reply.code(403).send({ verified: false });
        if (route.startsWith("/api/internal/schedules/"))
          return reply.code(403).send({ executed: false });
        if (route === "/api/internal/workbench/watches/check")
          return reply.code(403).send({ checked: false });
        if (route === "/api/internal/workbench/commands/:commandId/notify")
          return reply.code(403).send({ notified: false, delivered: false });
        return reply.code(403).send({
          error: {
            code: "execution_disabled",
            message: "The operator has disabled AI and command execution.",
            requestId: request.id,
          },
        });
      }
      if (!storage || !needsStorage(route, request.method)) return;
      const pressure = await storage();
      if (
        pressure === "critical" ||
        (pressure === "low" && addsBulkData(route))
      ) {
        return reply.code(503).send({
          error: {
            code: "storage_unavailable",
            message: "The server needs more storage. Try again later.",
            requestId: request.id,
          },
        });
      }
    });
  }
  return { disabled, storage };
}
