import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import { errorSchema } from "@concord/contracts";
import { sessionCookieName } from "@concord/auth";
import type { FastifyInstance } from "fastify";
import {
  jsonSchemaTransform,
  jsonSchemaTransformObject,
  validatorCompiler,
} from "fastify-type-provider-zod";
import { z } from "zod";
import { publicContracts, workspaceContracts } from "./http-contracts.js";

const structuredError = errorSchema.meta({ id: "ApiError" });

function security(path: string, method?: string): Record<string, string[]>[] {
  if (
    path.startsWith("/api/public/stories/") ||
    path.startsWith("/api/public/projects/")
  )
    return [];
  if (path.startsWith("/api/runner-devices/")) return [];
  if (path.startsWith("/health/") || path.startsWith("/api/auth/")) return [];
  if (path.startsWith("/api/webhooks/git-forge/"))
    return [
      { forgejoSignature: [] },
      { gitlabToken: [] },
      { githubSignature: [] },
    ];
  if (path.startsWith("/api/webhooks/schedules/"))
    return [{ scheduleSignature: [] }];
  // Penpot's credential is the :secret path parameter, not a header.
  if (path.startsWith("/api/webhooks/penpot/")) return [];
  if (path.startsWith("/api/internal/")) return [{ runnerBearer: [] }];
  if (path.endsWith("/mcp")) return [{ session: [] }, { mcpBearer: [] }];
  if (path.includes("/workbench/milestones/"))
    return [{ workspaceAccessToken: [] }];
  if (
    (method === "GET" &&
      (path.includes("/workbench/threads") || path.endsWith("/agents"))) ||
    (method === "PATCH" && path.endsWith("/workbench/threads/:threadId")) ||
    (method === "POST" &&
      ((path.includes("/workbench/threads") &&
        (path.endsWith("/workbench/threads") ||
          path.endsWith("/messages") ||
          path.endsWith("/abort") ||
          path.endsWith("/respond"))) ||
        (path.includes("/commands/:commandId/") &&
          (path.endsWith("/approve") || path.endsWith("/deny"))))) ||
    (method === "DELETE" &&
      path.includes("/workbench/threads/:threadId/command-grants/"))
  ) {
    return [{ session: [] }, { workspaceAccessToken: [] }];
  }
  return [{ session: [] }];
}

export async function registerApiDocumentation(app: FastifyInstance) {
  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: { title: "Concord API", version: "1.0" },
      components: {
        securitySchemes: {
          session: { type: "apiKey", in: "cookie", name: sessionCookieName },
          scheduleSignature: {
            type: "apiKey",
            in: "header",
            name: "X-Concord-Signature",
          },
          forgejoSignature: {
            type: "apiKey",
            in: "header",
            name: "X-Forgejo-Signature",
          },
          gitlabToken: { type: "apiKey", in: "header", name: "X-Gitlab-Token" },
          githubSignature: {
            type: "apiKey",
            in: "header",
            name: "X-Hub-Signature-256",
          },
          runnerBearer: { type: "http", scheme: "bearer" },
          mcpBearer: { type: "http", scheme: "bearer" },
          workspaceAccessToken: { type: "http", scheme: "bearer" },
        },
      },
    },
    transform: jsonSchemaTransform,
    transformObject: jsonSchemaTransformObject,
  });
  await app.register(swaggerUi, {
    routePrefix: "/api/docs",
    staticCSP: true,
    uiConfig: { validatorUrl: null },
  });
  app.get("/api/openapi.json", { schema: { hide: true } }, async () =>
    app.swagger(),
  );

  app.addHook("onRoute", (route) => {
    if (route.schema?.hide) return;
    const path = route.url;
    const method = Array.isArray(route.method) ? route.method[0] : route.method;
    const prefix = "/api/workspaces/:workspaceId";
    const workspace = path.startsWith(prefix);
    const routes = workspace ? workspaceContracts : publicContracts;
    const suffix = workspace ? path.slice(prefix.length) || "/" : path;
    const contract = routes[`${method} ${suffix}`];
    // Fastify also synthesizes HEAD for GET. The GET schema is already attached.
    if (method === "HEAD" && !contract && routes[`GET ${suffix}`]) return;
    if (!contract)
      throw new Error(`Missing HTTP contract for ${method} ${path}`);
    const params = Object.fromEntries(
      [...path.matchAll(/:(\w+)/g)].map(([, name]) => [name!, z.string()]),
    );
    route.schema = {
      ...contract,
      security: security(path, method),
      ...(path.includes(":") && { params: z.object(params) }),
      response: {
        ...(contract.body ||
        contract.querystring ||
        contract.headers ||
        path.includes(":")
          ? { 400: structuredError }
          : {}),
        ...(security(path, method).some(
          (requirement) => "session" in requirement,
        ) ||
        path === "/api/auth/login" ||
        path.includes("/webhooks/")
          ? { 401: structuredError }
          : {}),
        403: structuredError,
        ...(workspace ? { 404: structuredError } : {}),
        429: structuredError,
        500: structuredError,
        "4xx": structuredError,
        "5xx": structuredError,
        ...contract.response,
      },
    };
    // These endpoints must authenticate the raw call before reporting malformed input.
    if (
      path.startsWith("/api/internal/") ||
      path.startsWith("/api/webhooks/") ||
      path.startsWith(`${prefix}/penpot`) ||
      path === `${prefix}/mcp`
    )
      route.attachValidation = true;
    route.validatorCompiler = (options) =>
      validatorCompiler({ ...options, schema: options.schema as z.ZodType });
    route.serializerCompiler =
      ({ schema }) =>
      (value) => {
        // URL contracts normalize in the forward direction; they have no inverse encoder.
        const result = (schema as z.ZodType).safeParse(value);
        if (!result.success)
          throw new Error(`Invalid ${method} ${path} response`);
        return JSON.stringify(result.data);
      };
  });
}
