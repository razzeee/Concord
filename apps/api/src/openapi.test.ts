import { Validator } from "@seriousme/openapi-schema-validator";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createGitForgeProvider } from "@concord/git";
import { createApp } from "./app.js";
import { publicContracts, workspaceContracts } from "./http-contracts.js";

let app: Awaited<ReturnType<typeof createApp>>;
beforeAll(async () => {
  app = await createApp({
    databaseUrl: "postgres://unused@localhost/unused",
    cookieSecure: false,
    webOrigin: "http://localhost",
    repositoryEncryptionKey: "not-in-the-document",
    gitForgeProviderFactory: createGitForgeProvider,
    logger: false,
  });
});
afterAll(async () => {
  await app.close();
});

test("publishes a valid public OpenAPI contract for every registered operation", async () => {
  const response = await app.inject("/api/openapi.json");
  expect(response.statusCode).toBe(200);
  const document = response.json();
  const validation = await new Validator().validate(document);
  expect(validation.valid, JSON.stringify(validation.errors)).toBe(true);
  for (const [prefix, contracts] of [
    ["", publicContracts],
    ["/api/workspaces/:workspaceId", workspaceContracts],
  ] as const) {
    for (const operation of Object.keys(contracts)) {
      const [method, path] = operation.split(" ") as [string, string];
      const key = (prefix + (path === "/" ? "" : path)).replace(
        /:(\w+)/g,
        "{$1}",
      );
      expect(
        document.paths[key]?.[method.toLowerCase()],
        operation,
      ).toBeDefined();
    }
  }
  expect(document.paths["/api/session"].get.security).toEqual([
    { session: [] },
  ]);
  expect(
    document.paths["/api/webhooks/git-forge/{webhookId}"].post.security,
  ).toEqual([
    { forgejoSignature: [] },
    { gitlabToken: [] },
    { githubSignature: [] },
  ]);
  expect(
    document.paths["/api/workspaces/{workspaceId}/events"].get.responses["200"]
      .content,
  ).toHaveProperty("text/event-stream");
  for (const operation of [
    document.paths["/api/public/projects/{projectId}"].get,
    document.paths["/api/public/stories/{storyId}"].get,
    document.paths[
      "/api/public/stories/{storyId}/{revision}/attachments/{index}"
    ].get,
    document.paths["/api/account/story-notifications/{storyId}"].put,
  ]) {
    const missing = operation.responses["404"];
    expect(missing).toBeDefined();
    expect(Object.keys(missing.content ?? {})).toEqual([]);
  }
  expect(response.body).not.toContain("not-in-the-document");
  expect(
    document.paths["/api/workspaces/{workspaceId}/workbench/threads"].get
      .responses["200"].headers,
  ).toMatchObject({ "x-concord-next-cursor": { schema: { type: "string" } } });
  expect(
    document.paths[
      "/api/workspaces/{workspaceId}/workbench/threads/{threadId}/attachments"
    ].post.requestBody,
  ).toMatchObject({
    required: true,
    content: {
      "application/octet-stream": {
        schema: { type: "string", format: "binary" },
      },
    },
  });
  expect(document.paths["/api/openapi.json"]).toBeUndefined();
  const retired =
    document.paths["/api/workspaces/{workspaceId}/stories/implement"].post;
  expect(retired.deprecated).toBe(true);
  expect(retired.responses["410"]).toBeDefined();
  expect(retired.responses["201"]).toBeUndefined();
  const docs = await app.inject("/api/docs");
  expect(docs.statusCode).toBe(200);
  expect(docs.body).toContain("Swagger UI");
  expect(
    (await app.inject("/api/docs/static/swagger-ui-bundle.js")).statusCode,
  ).toBe(200);
});

test("AI submissions have a tighter budget than reads and return retry headers", async () => {
  const path =
    "/api/workspaces/00000000-0000-4000-8000-000000000001/workbench/threads";
  for (let i = 0; i < 20; i++)
    await app.inject({ method: "POST", url: path, payload: {} });
  const limited = await app.inject({ method: "POST", url: path, payload: {} });
  expect(limited.statusCode).toBe(429);
  expect(limited.json()).toMatchObject({
    error: { code: expect.any(String), requestId: expect.any(String) },
  });
  expect(limited.headers["retry-after"]).toBeDefined();
  expect(limited.headers["x-ratelimit-limit"]).toBe("20");
  const live = await app.inject("/health/live");
  expect(live.statusCode).toBe(200);
  expect(live.headers["x-content-type-options"]).toBe("nosniff");
});
