import { expect, test } from "@playwright/test";

test("shows saved photos for other Workbench participants and falls back to initials", async ({
  page,
}) => {
  const workspaceId = "7a2be443-babb-4f19-ad45-8d2d18713034";
  const base = `/api/workspaces/${workspaceId}`;
  const threadId = "04fbd4a1-9fd9-46e1-a763-9199692081d7";
  const me = { id: "engineer", name: "Engineer", email: "eng@example.com" };
  const creator = { id: "ada", name: "Ada Lovelace", email: "ada@example.com" };
  const viewer = {
    id: "grace",
    name: "Grace Hopper",
    email: "grace@example.com",
  };
  const author = { id: "alan", name: "Alan Turing", email: "alan@example.com" };
  const updatedAt = new Date().toISOString();
  const thread = {
    id: threadId,
    number: 1,
    title: "Review the transcript",
    status: "active",
    branch: "avatar-check",
    baseBranch: "main",
    createdBy: creator,
    updatedAt,
  };
  const view = {
    busy: false,
    queuedInputs: 0,
    streamingText: "",
    pendingQuestions: [],
    activeTools: [],
    items: [
      {
        id: "u1",
        kind: "user",
        text: "Check the saved photos",
        author: creator,
      },
      { id: "u2", kind: "user", text: "Check the fallback too", author },
    ],
  };
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (
      path === `${base}/avatars/${creator.id}` ||
      path === `${base}/avatars/${viewer.id}`
    ) {
      return route.fulfill({
        contentType: "image/png",
        body: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS+kAAAAASUVORK5CYII=",
          "base64",
        ),
      });
    }
    if (path === `${base}/avatars/${author.id}`)
      return route.fulfill({ status: 404 });
    if (path === `${base}/workbench/threads/${threadId}/stream`) {
      const presence = {
        threadId,
        viewers: [me, viewer].map((user) => ({
          ...user,
          connectedAt: updatedAt,
        })),
      };
      return route.fulfill({
        contentType: "text/event-stream",
        body: `event: presence\ndata: ${JSON.stringify(presence)}\n\n`,
      });
    }
    const responses: Record<string, unknown> = {
      "/api/session": { user: me },
      "/api/account/theme": { themePreference: "system" },
      "/api/workspaces": [
        {
          id: workspaceId,
          slug: "billing",
          name: "Billing",
          roles: ["engineer"],
          actions: ["workspace.view", "engineering.use"],
          capabilities: ["core"],
        },
      ],
      [`${base}/artifacts`]: { artifacts: [] },
      [`${base}/workbench/threads`]: [thread],
      [`${base}/workbench/threads/${threadId}`]: {
        thread,
        view,
        viewers: [],
        commands: [],
        diff: { changedFiles: [], diff: "" },
      },
    };
    return route.fulfill({ json: responses[path] ?? [] });
  });

  await page.goto("/billing/workbench/1");
  await expect(
    page.locator(
      `[data-slot="avatar"][data-loading-status="loaded"] img[src$="/avatars/${creator.id}"]`,
    ),
  ).toHaveCount(2);
  const presence = page.getByRole("button", {
    name: "Grace Hopper is also viewing this thread",
  });
  await expect(
    presence.locator('[data-slot="avatar"][data-loading-status="loaded"] img'),
  ).toBeVisible();
  await presence.click();
  await expect(
    page
      .getByRole("dialog")
      .locator('[data-slot="avatar"][data-loading-status="loaded"] img'),
  ).toBeVisible();
  await expect(
    page
      .locator('[data-slot="avatar-fallback"]')
      .getByText("AT", { exact: true }),
  ).toBeVisible();
});

test("renders grouped nested tools and generation retry backoff cleanly on desktop and narrow viewports", async ({
  page,
}) => {
  const workspaceId = "7a2be443-babb-4f19-ad45-8d2d18713034";
  const thread = {
    id: "04fbd4a1-9fd9-46e1-a763-9199692081d7",
    number: 1,
    title: "Investigate nested tools",
    status: "active",
    branch: "live-activity",
    baseBranch: "main",
    updatedAt: new Date().toISOString(),
  };
  const root = `/api/workspaces/${workspaceId}/workbench/threads`;
  const retryAt = Date.now() + 25_000;
  let streamRequests = 0;

  const liveView = {
    busy: true,
    items: [
      {
        id: "u1",
        kind: "user",
        text: "Run codemode inspection across packages",
        timestamp: thread.updatedAt,
      },
    ],
    activeTools: [
      {
        id: "call_codemode_1",
        name: "codemode",
        status: "running",
      },
    ],
    nestedTools: [
      {
        id: "call_codemode_1/0",
        parentCallId: "call_codemode_1",
        name: "read",
        status: "done",
        summary: { isError: false, durationMs: 38 },
      },
      {
        id: "call_codemode_1/1",
        parentCallId: "call_codemode_1",
        name: "grep",
        status: "running",
        output: "src/interactive.ts:825: activeTools.push",
      },
      {
        id: "call_codemode_1/2",
        parentCallId: "call_codemode_1",
        name: "bash",
        status: "done",
        summary: {
          isError: true,
          durationMs: 1200,
          error: "command exited with status 1",
        },
      },
    ],
    retry: {
      at: retryAt,
      error: "429 Too Many Requests: transient provider rate limit",
    },
    streamingText: "",
    queuedInputs: 0,
    pendingQuestions: [],
  };

  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/stream")) {
      streamRequests++;
      if (streamRequests === 1) return route.fulfill({ status: 503 });
      return route.fulfill({
        contentType: "text/event-stream",
        body: `event: update\ndata: ${JSON.stringify(liveView)}\n\n`,
      });
    }
    const fixtures: Record<string, unknown> = {
      "/api/account/theme": { themePreference: "system" },
      "/api/session": {
        user: {
          id: "engineer",
          name: "Engineer",
          email: "eng@example.com",
          themePreference: "system",
        },
      },
      "/api/workspaces": [
        {
          id: workspaceId,
          slug: "billing",
          name: "Billing",
          roles: ["engineer"],
          actions: ["engineering.use"],
          capabilities: ["core"],
        },
      ],
      [`/api/workspaces/${workspaceId}/artifacts`]: { artifacts: [] },
      [`/api/workspaces/${workspaceId}/repositories`]: [],
      [`/api/workspaces/${workspaceId}/agents/models`]: [],
      [`/api/workspaces/${workspaceId}/code-reviews`]: [],
      [root]: [thread],
      [`${root}/${thread.id}`]: {
        thread,
        diff: { changedFiles: [], diff: "" },
        commands: [],
        view: liveView,
      },
    };
    return route.fulfill({ json: fixtures[path] ?? { sessions: [] } });
  });

  await page.goto("/billing/workbench/1");

  const parentTool = page.getByTestId("active-tool-call_codemode_1");
  await expect(parentTool).toBeVisible();
  await expect(parentTool).toContainText("Running codemode");
  await expect(parentTool).toContainText("3 nested");

  const nestedGroup = page.getByTestId("nested-tools-for-call_codemode_1");
  await expect(nestedGroup).toBeVisible();
  await expect(
    nestedGroup.getByTestId("nested-tool-call_codemode_1/0"),
  ).toContainText("done · 38ms");
  await expect(
    nestedGroup.getByTestId("nested-tool-call_codemode_1/1"),
  ).toContainText("src/interactive.ts:825: activeTools.push");
  await expect(
    nestedGroup.getByTestId("nested-tool-call_codemode_1/2"),
  ).toContainText("failed · 1.2s");
  await expect(
    nestedGroup.getByTestId("nested-tool-call_codemode_1/2"),
  ).toContainText("command exited with status 1");

  const retryBanner = page.getByTestId("workbench-retry-banner");
  await expect(retryBanner).toBeVisible();
  await expect(retryBanner).toContainText("Waiting to retry model request");
  await expect(retryBanner).toContainText(/Retrying in \d+s/);
  await expect(retryBanner).toContainText(
    "429 Too Many Requests: transient provider rate limit",
  );

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);

  await expect(page.getByText("Live update stream closed.")).toBeVisible();
  expect(streamRequests).toBe(1);
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect.poll(() => streamRequests).toBeGreaterThan(1);
});
