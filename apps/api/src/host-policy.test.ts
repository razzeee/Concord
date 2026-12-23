import { afterEach, expect, test, vi } from "vitest";
import { createApp } from "./app.js";
import { tmpdir } from "node:os";
import { join } from "node:path";

const options = {
  databaseUrl: "postgres://127.0.0.1:1/unused",
  webOrigin: "https://werkli.example.org",
  cookieSecure: true,
  repositoryEncryptionKey: Buffer.alloc(32).toString("base64"),
  logger: false,
};
const workspace = `/api/workspaces/${crypto.randomUUID()}`;

afterEach(() => {
  vi.unstubAllEnvs();
});

test("disabled execution rejects direct, internal and scheduled work before handlers run", async () => {
  vi.stubEnv("WERKLI_EXECUTION_MODE", "off");
  const app = await createApp(options);
  try {
    await app.ready();
    expect(app.server.listenerCount("upgrade")).toBe(0);
    for (const url of [
      "/api/runner-devices/pair",
      "/api/runner-devices/connect",
      "/api/runner-devices/worktrees",
      "/api/account/runners",
      "/api/account/runners/device/workspaces",
      "/api/webhooks/schedules/workspace/schedule/deliver",
      ...[
        "workbench/threads",
        "workbench/threads/thread/messages",
        "workbench/threads/thread/questions/question/respond",
        "analysis-sessions",
        "analysis-sessions/session/retry",
        "analysis-sessions/session/commands/command/approve",
        "code-reviews/run",
        "agents/discover",
        "personal-runners/grants",
        "personal-runners/preference",
        "personal-runners/worktrees",
        "schedules/schedule/run-now",
        "changes/suggest",
        "changes/draft-story",
        "changes/draft-document",
        "drafts/draft/ai-review",
        "stories/implement",
        "stories/story/browser-checks",
        "stories/story/penpot-mockup",
        "mcp",
      ].map((path) => `${workspace}/${path}`),
    ]) {
      const response = await app.inject({ method: "POST", url, payload: {} });
      expect(response.statusCode, url).toBe(403);
      expect(response.json().error.code, url).toBe("execution_disabled");
    }
    for (const path of ["workbench/threads", "agents/models"]) {
      const response = await app.inject(`${workspace}/${path}`);
      expect(response.statusCode, path).toBe(403);
    }
    for (const [url, expected] of [
      [
        "/api/internal/command-policy-decisions/decision/verify",
        { verified: false },
      ],
      ["/api/internal/workbench/watches/check", { checked: false }],
      [
        "/api/internal/workbench/commands/command/notify",
        { notified: false, delivered: false },
      ],
      ["/api/internal/schedules/runs/run/execute", { executed: false }],
    ] as const) {
      const response = await app.inject({ method: "POST", url, payload: {} });
      expect(response.statusCode, url).toBe(403);
      expect(response.json()).toEqual(expected);
    }
    for (const path of [
      "drafts",
      "drafts/draft/publish",
      "repositories/context/synchronize",
    ]) {
      const response = await app.inject({
        method: "POST",
        url: `${workspace}/${path}`,
        payload: {},
      });
      expect([400, 401], path).toContain(response.statusCode);
    }
  } finally {
    await app.close();
  }
});

test("unreadable storage blocks writes but leaves reads, login and emergency controls available", async () => {
  vi.stubEnv("WERKLI_STORAGE_RESERVE_BYTES", "1");
  vi.stubEnv("WERKLI_ARTIFACT_DIR", join(tmpdir(), crypto.randomUUID()));
  const app = await createApp(options);
  try {
    for (const url of [
      "/api/workspaces",
      `${workspace}/imports/code`,
      `${workspace}/drafts`,
    ]) {
      const response = await app.inject({ method: "POST", url, payload: {} });
      expect(response.statusCode, url).toBe(503);
      expect(response.json().error.code).toBe("storage_unavailable");
    }
    expect((await app.inject("/health/live")).statusCode).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/login",
          payload: {},
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: "/api/admin/invitations/policy",
          payload: { paused: true, revision: 0 },
        })
      ).statusCode,
    ).toBe(401);
  } finally {
    await app.close();
  }
});

test("invalid execution and storage policies prevent startup", async () => {
  vi.stubEnv("WERKLI_EXECUTION_MODE", "of");
  await expect(createApp(options)).rejects.toThrow("WERKLI_EXECUTION_MODE");
  vi.stubEnv("WERKLI_EXECUTION_MODE", "off");
  vi.stubEnv("WERKLI_STORAGE_RESERVE_BYTES", "-1");
  await expect(createApp(options)).rejects.toThrow(
    "WERKLI_STORAGE_RESERVE_BYTES",
  );
});
