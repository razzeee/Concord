import { expect, test } from "@playwright/test";

test("resets workbench context via thread menu and command palette", async ({
  page,
}) => {
  const workspaceId = "7a2be443-babb-4f19-ad45-8d2d18713034";
  const workspaceSlug = "billing";
  const thread = {
    id: "04fbd4a1-9fd9-46e1-a763-9199692081d7",
    number: 7,
    title: "Fix invoice rounding",
    status: "active",
    branch: "concord/rounding",
    baseBranch: "main",
    updatedAt: new Date().toISOString(),
  };
  const resetPayloads: Array<Record<string, unknown>> = [];
  const items: Array<{
    id: string;
    kind: string;
    text: string;
    timestamp?: string;
  }> = [
    {
      id: "1",
      kind: "user",
      text: "Earlier investigation message",
      timestamp: thread.updatedAt,
    },
    {
      id: "2",
      kind: "assistant",
      text: "Earlier assistant reply",
      timestamp: thread.updatedAt,
    },
  ];

  await page.route(/^https?:\/\/[^/]+\/api\//, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (
      request.method() === "POST" &&
      path ===
        `/api/workspaces/${workspaceId}/workbench/threads/${thread.id}/reset`
    ) {
      const body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
      resetPayloads.push(body);
      const handoff =
        typeof body.handoff === "string" ? body.handoff.trim() : "";
      items.push({
        id: String(items.length + 1),
        kind: "system",
        text: handoff ? `Context reset\n${handoff}` : "Context reset",
        timestamp: new Date().toISOString(),
      });
      return route.fulfill({ status: 200, json: { reset: true } });
    }
    if (path.endsWith("/stream")) return route.fulfill({ status: 204 });
    const threadDetail = {
      thread,
      view: {
        busy: false,
        compacting: false,
        items,
        activeTools: [],
        pendingQuestions: [],
        queuedInputs: 0,
        streamingText: "",
        runFailure: null,
        compactionFailure: null,
      },
      diff: { changedFiles: [], diff: "" },
    };
    const responses: Record<string, unknown> = {
      "/api/account/theme": { themePreference: "system" },
      "/api/session": {
        user: {
          id: "user-1",
          name: "Engineer",
          email: "engineer@example.com",
          themePreference: "system",
        },
      },
      "/api/workspaces": [
        {
          id: workspaceId,
          slug: workspaceSlug,
          name: "Billing",
          role: "engineer",
          actions: ["engineering.use", "product.use"],
          capabilities: ["core", "product"],
        },
      ],
      [`/api/workspaces/${workspaceId}/artifacts`]: { artifacts: [] },
      [`/api/workspaces/${workspaceId}/repositories`]: [],
      [`/api/workspaces/${workspaceId}/agents/models`]: [],
      [`/api/workspaces/${workspaceId}/code-reviews`]: [],
      [`/api/workspaces/${workspaceId}/workbench/threads`]: [thread],
      [`/api/workspaces/${workspaceId}/workbench/threads/${thread.id}`]:
        threadDetail,
      [`/api/workspaces/${workspaceId}/workbench/threads/${thread.number}`]:
        threadDetail,
    };
    await route.fulfill({ json: responses[path] ?? { sessions: [] } });
  });

  await page.goto(`/${workspaceSlug}/workbench/${thread.number}`);
  await expect(page.getByText("Earlier investigation message")).toBeVisible({
    timeout: 10_000,
  });

  await page.getByRole("button", { name: "Thread actions" }).click();
  await page.getByRole("menuitem", { name: "Reset context" }).click();
  const resetDialog = page.getByRole("dialog", { name: "Reset context" });
  await expect(resetDialog).toBeVisible();
  await page
    .getByLabel("Handoff note (optional)")
    .fill("Focus on currency precision tests");
  await resetDialog.getByRole("button", { name: "Reset context" }).click();

  await expect(resetDialog).toHaveCount(0);
  expect(resetPayloads).toEqual([
    { handoff: "Focus on currency precision tests" },
  ]);
  await expect(page.getByText("Context reset").first()).toBeVisible();
  await expect(
    page.getByText("Focus on currency precision tests"),
  ).toBeVisible();

  await page
    .getByRole("button", { name: "Search or jump to commands" })
    .click();
  await page.getByRole("combobox").fill("Reset context");
  await page.getByRole("option", { name: "Reset context" }).click();
  await expect(resetDialog).toBeVisible();
  await resetDialog.getByRole("button", { name: "Reset context" }).click();

  await expect(resetDialog).toHaveCount(0);
  expect(resetPayloads).toEqual([
    { handoff: "Focus on currency precision tests" },
    {},
  ]);
});

test("hides Reset context controls for viewers while still rendering the reset divider in multiplayer transcripts", async ({
  page,
}) => {
  const workspaceId = "7a2be443-babb-4f19-ad45-8d2d18713034";
  const workspaceSlug = "billing";
  const thread = {
    id: "04fbd4a1-9fd9-46e1-a763-9199692081d7",
    number: 7,
    title: "Fix invoice rounding",
    status: "active",
    branch: "concord/rounding",
    baseBranch: "main",
    updatedAt: new Date().toISOString(),
  };

  await page.route(/^https?:\/\/[^/]+\/api\//, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/stream")) return route.fulfill({ status: 204 });
    const threadDetail = {
      thread,
      view: {
        busy: false,
        compacting: false,
        items: [
          {
            id: "1",
            kind: "system",
            text: "Context reset\nShared handoff for teammates",
            timestamp: thread.updatedAt,
          },
        ],
        activeTools: [],
        pendingQuestions: [],
        queuedInputs: 0,
        streamingText: "",
        runFailure: null,
        compactionFailure: null,
      },
      diff: { changedFiles: [], diff: "" },
    };
    const responses: Record<string, unknown> = {
      "/api/account/theme": { themePreference: "system" },
      "/api/session": {
        user: {
          id: "user-2",
          name: "Viewer",
          email: "viewer@example.com",
          themePreference: "system",
        },
      },
      "/api/workspaces": [
        {
          id: workspaceId,
          slug: workspaceSlug,
          name: "Billing",
          role: "viewer",
          actions: [],
          capabilities: ["core"],
        },
      ],
      [`/api/workspaces/${workspaceId}/artifacts`]: { artifacts: [] },
      [`/api/workspaces/${workspaceId}/repositories`]: [],
      [`/api/workspaces/${workspaceId}/agents/models`]: [],
      [`/api/workspaces/${workspaceId}/code-reviews`]: [],
      [`/api/workspaces/${workspaceId}/workbench/threads`]: [thread],
      [`/api/workspaces/${workspaceId}/workbench/threads/${thread.id}`]:
        threadDetail,
      [`/api/workspaces/${workspaceId}/workbench/threads/${thread.number}`]:
        threadDetail,
    };
    await route.fulfill({ json: responses[path] ?? { sessions: [] } });
  });

  await page.goto(`/${workspaceSlug}/workbench/${thread.number}`);
  await expect(page.getByText("Context reset")).toBeVisible();
  await expect(page.getByText("Shared handoff for teammates")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Thread actions" }),
  ).toHaveCount(0);

  await page
    .getByRole("button", { name: "Search or jump to commands" })
    .click();
  await page.getByRole("combobox").fill("Reset context");
  await expect(page.getByRole("option", { name: "Reset context" })).toHaveCount(
    0,
  );
});
