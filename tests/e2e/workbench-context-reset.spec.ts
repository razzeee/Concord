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
    agentProfileId: "original",
    status: "active",
    branch: "concord/rounding",
    baseBranch: "main",
    updatedAt: new Date().toISOString(),
  };
  const resetPayloads: Array<Record<string, unknown>> = [];
  let historyOnly = true;
  let profileRestriction: "private" | "disabled" | undefined;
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
      request.method() === "PATCH" &&
      path.endsWith(`/threads/${thread.id}`)
    ) {
      expect(request.postDataJSON()).toEqual({
        expectedAgentProfileId: thread.agentProfileId,
        agentProfileId:
          profileRestriction === "private" ? "personal" : "replacement",
      });
      profileRestriction = undefined;
      return route.fulfill({ json: thread });
    }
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
    if (
      profileRestriction === "disabled" &&
      /\/workbench\/threads\/[^/]+$/.test(path)
    ) {
      return route.fulfill({
        status: 400,
        json: {
          error: {
            code: "agent_profile_required",
            message: "Configured agent profile is unavailable",
          },
        },
      });
    }
    const threadDetail = {
      thread: { ...thread, profileRestriction },
      canSwitchPersonalAgent: profileRestriction === "private",
      view: {
        busy: false,
        compacting: false,
        items,
        activeTools: [],
        pendingQuestions: [],
        queuedInputs: 0,
        streamingText: "",
        runFailure: historyOnly
          ? {
              reason: "history_only",
              detail: "The original journal is missing.",
              retryable: false,
            }
          : null,
        compactionFailure: null,
      },
      diff: {
        changedFiles: [{ path: "invoice.ts", status: "M" }],
        diff: "diff --git a/invoice.ts b/invoice.ts\n--- a/invoice.ts\n+++ b/invoice.ts\n@@ -1 +1 @@\n-const precision = 1;\n+const precision = 2;\n",
      },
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
          roles: ["engineer"],
          actions: ["engineering.use", "product.use"],
          capabilities: ["core", "product"],
        },
      ],
      [`/api/workspaces/${workspaceId}/artifacts`]: { artifacts: [] },
      [`/api/workspaces/${workspaceId}/repositories`]: [],
      [`/api/workspaces/${workspaceId}/agents/models`]: [],
      [`/api/workspaces/${workspaceId}/code-reviews`]: [],
      [`/api/workspaces/${workspaceId}/agents`]: [
        {
          id: "replacement",
          name: "Team bot",
          enabled: true,
          scope: "workspace_bot",
        },
        {
          id: "personal",
          name: "My agent",
          enabled: true,
          scope: "user_agent",
        },
      ],
      [`/api/workspaces/${workspaceId}/workbench/threads`]: [
        {
          ...thread,
          profileRestriction,
          canReadTranscript: profileRestriction !== "disabled",
        },
      ],
      [`/api/workspaces/${workspaceId}/workbench/threads/${thread.id}`]:
        threadDetail,
      [`/api/workspaces/${workspaceId}/workbench/threads/${thread.number}`]:
        threadDetail,
    };
    await route.fulfill({ json: responses[path] ?? { sessions: [] } });
  });

  await page.goto(`/${workspaceSlug}/workbench/${thread.number}`);
  await expect(page.getByText("Read-only history")).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("combobox").fill("Reset context");
  await expect(page.getByRole("option", { name: "Reset context" })).toHaveCount(
    0,
  );
  await page.keyboard.press("Escape");

  historyOnly = false;
  await page.reload();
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
  await page.getByRole("dialog").getByRole("combobox").fill("Reset context");
  await page.getByRole("option", { name: "Reset context" }).click();
  await expect(resetDialog).toBeVisible();
  await resetDialog.getByRole("button", { name: "Reset context" }).click();

  await expect(resetDialog).toHaveCount(0);
  expect(resetPayloads).toEqual([
    { handoff: "Focus on currency precision tests" },
    {},
  ]);

  profileRestriction = "private";
  await page.reload();
  await expect(
    page.getByText("Choose your personal agent to continue this thread."),
  ).toBeVisible();
  await expect(page.getByText("Earlier investigation message")).toBeVisible();
  await page.getByRole("button", { name: "Diff (1)", exact: true }).click();
  await expect(
    page.getByText("invoice.ts", { exact: true }).first(),
  ).toBeVisible();
  await expect(page.locator("diffs-container")).toContainText(
    "const precision",
  );
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Attach files" })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Thread actions" }).click();
  await expect(
    page.getByRole("menuitem", { name: "Rename thread" }),
  ).toBeVisible();
  for (const name of ["Reset context", "Mark as settled", "Delete thread"]) {
    await expect(page.getByRole("menuitem", { name })).toHaveCount(0);
  }
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("combobox").fill("Reset context");
  await expect(page.getByRole("option", { name: "Reset context" })).toHaveCount(
    0,
  );
  await page.keyboard.press("Escape");
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("concord:workbench-reset-context")),
  );
  await expect(resetDialog).toHaveCount(0);
  await page.getByRole("button", { name: "Switch agent profile" }).click();
  await expect(page.getByRole("menuitem", { name: "Team bot" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "My agent" }).click();
  await expect(
    page.getByRole("button", { name: "Attach files" }),
  ).toBeVisible();
  await expect(page.getByText("Earlier investigation message")).toBeVisible();
  profileRestriction = "disabled";
  await page.reload();
  await expect(
    page.getByText("This thread uses a disabled agent profile."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Switch agent profile" }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Thread actions" }).click();
  await expect(
    page.getByRole("menuitem", { name: "Mark as settled" }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Reset context" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("combobox").fill("Reset context");
  await expect(page.getByRole("option", { name: "Reset context" })).toHaveCount(
    0,
  );
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Switch agent profile" }).click();
  await page.getByRole("menuitem", { name: "Team bot" }).click();
  await expect(page.getByText("Earlier investigation message")).toBeVisible();
  await page.getByRole("button", { name: "Thread actions" }).click();
  await expect(
    page.getByRole("menuitem", { name: "Reset context" }),
  ).toBeVisible();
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
          roles: ["viewer"],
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
  await page.getByRole("dialog").getByRole("combobox").fill("Reset context");
  await expect(page.getByRole("option", { name: "Reset context" })).toHaveCount(
    0,
  );
});
