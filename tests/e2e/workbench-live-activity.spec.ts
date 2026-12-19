import { expect, test } from "@playwright/test";

test("shows saved photos for other Workbench participants and falls back to initials", async ({
  page,
}, testInfo) => {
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
  await page.route("/api/**", async (route) => {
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
  await expect(page.getByRole("heading", { name: thread.title })).toBeVisible();
  const details = page.getByRole("button", { name: "Thread details" });
  if (await details.isVisible()) await details.click();
  await expect(
    page.getByTitle(`Started by ${creator.name}`, { exact: true }),
  ).toBeVisible();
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
  const viewers = page.getByRole("dialog");
  await expect(viewers.getByText(viewer.name, { exact: true })).toBeVisible();
  await expect(viewers.getByText(viewer.email)).toHaveCount(0);
  await viewers.screenshot({ path: testInfo.outputPath("viewers.png") });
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

test("keeps Workbench tool details stable through live updates", async ({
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

  const retryView = {
    busy: true,
    items: [
      {
        id: "u1",
        kind: "user",
        text: "Run codemode inspection across packages (https://github.com/shadcn-ui/cn).",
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
  type LiveView = Omit<typeof retryView, "retry"> & {
    retry?: typeof retryView.retry | undefined;
  };
  let liveView: LiveView = retryView;

  const calls = ["one", "two", "three"].map((name) => ({
    id: `call-${name}`,
    kind: "tool_call",
    toolCallId: name,
    toolName: "read",
    text: JSON.stringify({ path: `${name}.ts` }),
    timestamp: thread.updatedAt,
  }));

  await page.addInitScript(() => {
    const NativeEventSource = window.EventSource;
    let connections = 0;
    window.EventSource = class extends NativeEventSource {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        if (++connections > 1) {
          this.addEventListener("error", (event) =>
            event.stopImmediatePropagation(),
          );
        }
        window.addEventListener("fixture-stream-update", (event) =>
          this.dispatchEvent(
            new MessageEvent("update", { data: (event as CustomEvent).detail }),
          ),
        );
      }
    };
  });

  await page.route(/^https?:\/\/[^/]+\/api\//, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/stream")) {
      streamRequests++;
      return route.fulfill({ status: streamRequests === 1 ? 503 : 204 });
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

  const pastedUrl = "https://github.com/shadcn-ui/cn";
  const pastedLink = page.getByRole("link", { name: pastedUrl, exact: true });
  await expect(pastedLink).toHaveAttribute("href", pastedUrl);
  await pastedLink.click({ trial: true });

  const activity = page.getByRole("button", { name: "grep · running" });
  await expect(activity).toHaveAttribute("aria-expanded", "false");
  await activity.click();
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

  const publishView = async (updates: Partial<LiveView>) => {
    liveView = { ...liveView, ...updates };
    await page.evaluate((view) => {
      window.dispatchEvent(
        new CustomEvent("fixture-stream-update", {
          detail: JSON.stringify(view),
        }),
      );
    }, liveView);
  };
  const nestedGrep = nestedGroup.getByRole("button", { name: "grep running" });
  await nestedGrep.click();
  await publishView({
    nestedTools: [
      ...liveView.nestedTools,
      {
        id: "call_codemode_1/3",
        parentCallId: "call_codemode_1",
        name: "find",
        status: "running",
      },
    ],
  });
  await expect(parentTool).toContainText("4 nested");
  await expect(
    page.getByRole("button", { name: "find · running" }),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(nestedGrep).toHaveAttribute("aria-expanded", "false");

  const thinkingView = { activeTools: [], nestedTools: [], retry: undefined };
  const prompt = liveView.items[0]!;
  await publishView({
    ...thinkingView,
    items: [prompt, ...calls.slice(0, 2)],
  });
  const firstTool = page.getByRole("button", {
    name: "Read one.ts",
    exact: true,
  });
  await expect(firstTool).toBeHidden();
  await page.getByRole("button", { name: "Read 2 files" }).click();
  await firstTool.click();
  await expect(firstTool).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText("Thinking…", { exact: true })).toBeVisible();

  await publishView({
    ...thinkingView,
    items: [prompt, ...calls],
  });
  await expect(
    page.getByRole("button", { name: "Read 3 files" }),
  ).toBeVisible();
  await expect(firstTool).toHaveAttribute("aria-expanded", "true");
  await expect(firstTool).toBeFocused();

  const longResult = {
    id: "result-one",
    kind: "tool_result",
    toolCallId: "one",
    toolName: "read",
    text: Array.from({ length: 25 }, (_, i) => `Result line ${i + 1}`).join(
      "\n",
    ),
    timestamp: thread.updatedAt,
  };
  await publishView({
    ...thinkingView,
    items: [prompt, ...calls, longResult],
    streamingText: "Here is what I found.",
  });
  await expect(page.getByText("Here is what I found.")).toBeVisible();
  await expect(firstTool).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.getByText("Result line 25", { exact: false }),
  ).toBeVisible();

  await firstTool.click();
  await firstTool.click();
  const expand = page.getByRole("button", { name: "Expand Read one.ts" });
  await expect(firstTool).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expand.click();
  const output = page.getByRole("dialog", { name: "Read one.ts", exact: true });
  await expect(output).toContainText("Result line 25");
  await page.keyboard.press("Escape");
  await expect(output).toBeHidden();
  await expect(firstTool).toHaveAttribute("aria-expanded", "true");
  await publishView({
    items: [
      prompt,
      ...calls,
      longResult,
      {
        id: "thought",
        kind: "thinking",
        text: "Check the changes.",
        timestamp: thread.updatedAt,
      },
      ...["edit", "write"].map((toolName) => ({
        ...calls[0]!,
        id: toolName,
        toolName,
        toolCallId: toolName,
      })),
    ],
  });
  const summary = page.getByRole("button", {
    name: "Read 3 files and changed 1 file",
  });
  await expect(summary).toHaveAttribute("aria-expanded", "true");
  await summary.click();
  await expect(firstTool).toBeHidden();
  await summary.press("Enter");
  await expect(firstTool).toHaveAttribute("aria-expanded", "true");
  await expect(expand).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Edited one.ts" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Thought process.*18 characters/ }),
  ).toBeVisible();
});
