import { expect, test } from "@playwright/test";

for (const theme of ["light", "dark"] as const)
  test(`open a thread from global search, read streaming Markdown and switch its diff layout in ${theme} mode`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    const workspaceId = "7a2be443-babb-4f19-ad45-8d2d18713034";
    const thread = {
      id: "04fbd4a1-9fd9-46e1-a763-9199692081d7",
      number: 1,
      title: "Review tax rounding",
      status: "active",
      branch: "rounding",
      baseBranch: "main",
      updatedAt: new Date().toISOString(),
    };
    const patch =
      "diff --git a/round.cpp b/round.cpp\n--- a/round.cpp\n+++ b/round.cpp\n@@ -1 +1 @@\n-const int amount = 1;\n+const int amount = 2;\n" +
      "diff --git a/tax.el b/tax.el\n--- a/tax.el\n+++ b/tax.el\n@@ -1 +1 @@\n-(defvar tax 1)\n+(defvar tax 2)\n";
    await page.route("**/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      const responses: Record<string, unknown> = {
        "/api/account/theme": { themePreference: "system" },
        "/api/session": {
          user: {
            name: "Designer",
            email: "designer@example.com",
            themePreference: "system",
          },
        },
        "/api/workspaces": [
          {
            id: workspaceId,
            name: "Billing",
            slug: "billing",
            role: "designer",
            actions: ["product.use"],
            capabilities: ["core", "product"],
          },
        ],
        [`/api/workspaces/${workspaceId}/artifacts`]: { artifacts: [] },
        [`/api/workspaces/${workspaceId}/drafts`]: { drafts: [] },
        [`/api/workspaces/${workspaceId}/penpot/sources`]: { sources: [] },
        [`/api/workspaces/${workspaceId}/agents/models`]: [],
        [`/api/workspaces/${workspaceId}/code-reviews`]: [],
        [`/api/workspaces/${workspaceId}/schedules`]: { schedules: [] },
        [`/api/workspaces/${workspaceId}/repositories`]: [],
        [`/api/workspaces/${workspaceId}/agents`]: [],
        [`/api/workspaces/${workspaceId}/pull-requests`]: { pullRequests: [] },
        [`/api/workspaces/${workspaceId}/analysis-sessions`]: { sessions: [] },
        [`/api/workspaces/${workspaceId}/workbench/threads`]: [thread],
        [`/api/workspaces/${workspaceId}/workbench/threads/${thread.id}`]: {
          thread,
          view: {
            busy: true,
            items: [],
            activeTools: [],
            queuedInputs: 0,
            pendingQuestions: [],
            streamingText:
              "| Item | Count |\n| --- | --- |\n| Cart | 2 |\n\n```ts\nconst tax = 42;",
          },
          diff: {
            changedFiles: [
              { status: "M", path: "round.cpp" },
              { status: "M", path: "tax.el" },
            ],
            diff: patch,
          },
        },
      };
      if (path.endsWith("/stream")) return route.fulfill({ status: 204 });
      await route.fulfill({ json: responses[path] ?? [] });
    });
    await page.goto("/billing");
    await page
      .getByRole("button", { name: "Search or jump to commands" })
      .click();
    await page.getByRole("combobox").fill("Review tax rounding");
    await expect(
      page.getByRole("option", { name: thread.title }),
    ).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/billing\/workbench\/1$/);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("cell", { name: "Cart" })).toBeVisible();
    await expect(
      page.locator('[data-slot="code-block-content"]'),
    ).toContainText("const tax");
    await expect(
      page.locator('[data-slot="code-block-copy-button"]'),
    ).toBeVisible();
    await page.getByRole("button", { name: "Diff (2)" }).click();
    await expect(page.locator("diffs-container")).toHaveCount(2);
    for (const [index, keyword] of ["const", "defvar"].entries()) {
      const tokens = page
        .locator("diffs-container")
        .nth(index)
        .locator("span[style]");
      await expect(
        tokens.filter({ hasText: new RegExp(`^${keyword}$`) }).first(),
      ).toBeVisible();
    }
    await page
      .getByRole("button", { name: /round\.cpp/ })
      .first()
      .click();
    await expect(page.locator("diffs-container")).toHaveCount(1);
    const layout = page.getByRole("button", { name: "Side-by-side diff" });
    await layout.click();
    await expect(layout).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("diffs-container")).toContainText(
      "const int amount",
    );
    await layout.click();
    await expect(layout).toHaveAttribute("aria-pressed", "false");
  });

test("workbench rail keeps active sessions open at the top and collapses settled sessions", async ({
  page,
}, testInfo) => {
  const workspaceId = "7a2be443-babb-4f19-ad45-8d2d18713034";
  const now = new Date().toISOString();
  const activeThread = {
    number: 1,
    id: "11111111-1111-4111-8111-111111111111",
    title: "Implement: Show rubix cube",
    status: "active",
    branch: "concord/impl-show-rubix",
    baseBranch: "main",
    storyArtifactId: "story-cube",
    storyPath: "context/product/stories/cube.md",
    updatedAt: now,
  };
  const mergedThread = {
    number: 2,
    id: "22222222-2222-4222-8222-222222222222",
    title: "Implement: Show rubix cube",
    status: "merged",
    branch: "concord/impl-show-rubix-v1",
    baseBranch: "main",
    storyArtifactId: "story-cube",
    storyPath: "context/product/stories/cube.md",
    pullRequestNumber: 1,
    updatedAt: now,
  };
  const pendingCmd = {
    id: "33333333-3333-4333-8333-333333333333",
    status: "waiting_for_approval",
    origin: { kind: "task", taskId: "workbench:cmd-1" },
    instruction: "Workbench command: node --test",
    executionProvenance: { model: "gpt-6.2" },
    updatedAt: now,
  };
  const completedAnalysis = {
    id: "44444444-4444-4444-8444-444444444444",
    status: "completed",
    origin: { kind: "artifact", artifactId: "story-cube" },
    instruction: "Validate feasibility of cube story",
    executionProvenance: { model: "gpt-6.2" },
    updatedAt: now,
  };

  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const path = new URL(route.request().url()).pathname;
      const responses: Record<string, unknown> = {
        "/api/account/theme": { themePreference: "system" },
        "/api/session": {
          user: {
            name: "Engineer",
            email: "eng@example.com",
            themePreference: "system",
          },
        },
        "/api/workspaces": [
          {
            id: workspaceId,
            name: "Rubix",
            slug: "rubix",
            role: "engineer",
            actions: ["engineering.use"],
            capabilities: ["core", "product", "delivery"],
          },
        ],
        [`/api/workspaces/${workspaceId}/artifacts`]: {
          artifacts: [
            {
              id: "story-cube",
              path: "context/product/stories/cube.md",
              title: "Show rubix cube",
            },
          ],
        },
        [`/api/workspaces/${workspaceId}/workbench/threads`]: [
          activeThread,
          mergedThread,
        ],
        [`/api/workspaces/${workspaceId}/analysis-sessions`]: {
          sessions: [pendingCmd, completedAnalysis],
        },
        [`/api/workspaces/${workspaceId}/workbench/threads/${activeThread.id}`]:
          {
            thread: activeThread,
            view: {
              busy: false,
              items: [],
              activeTools: [],
              queuedInputs: 0,
              pendingQuestions: [],
            },
            diff: { changedFiles: [], diff: "" },
          },
      };
      if (path.endsWith("/stream")) return route.fulfill({ status: 204 });
      await route.fulfill({ json: responses[path] ?? [] });
    },
  );

  await page.goto(`/rubix/workbench?thread=${mergedThread.id}`);
  await expect(page).toHaveURL(/\/rubix\/workbench\/1$/);
  const rail = page.getByRole("complementary", { name: "Stories and threads" });
  if (testInfo.project.name === "narrow")
    await rail.getByRole("button", { name: "Workbench (2)" }).click();
  await expect(rail.getByRole("button", { name: /Working/ })).toHaveCount(0);
  await expect(rail.getByRole("button", { name: /Settled/ })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(rail.getByText("show-rubix")).toBeVisible();
  await expect(rail.getByText("show-rubix-v1")).toBeHidden();
  await expect(rail.getByText(/node --test/)).toHaveCount(0);

  await rail.getByRole("button", { name: /Settled/ }).click();
  await expect(rail.getByText("show-rubix-v1")).toBeVisible();
  await expect(
    rail.getByText("Validate feasibility of cube story"),
  ).toHaveCount(0);
  await expect(rail.getByText(/node --test/)).toHaveCount(0);
});

test("workbench docks command approvals above the composer and collapses queued and expired commands", async ({
  page,
}) => {
  const workspaceId = "7a2be443-babb-4f19-ad45-8d2d18713034";
  const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const sessionId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const now = Date.now();
  const futureExpiry = new Date(now + 15 * 60_000).toISOString();
  const pastExpiry = new Date(now - 15 * 60_000).toISOString();
  const createdAt = new Date(now - 60_000).toISOString();
  const thread = {
    number: 1,
    id: "11111111-1111-4111-8111-111111111111",
    title: "Implement: Move cube color selection into settings menu",
    status: "active",
    branch: "concord/impl-move-cube-color",
    baseBranch: "main",
    updatedAt: createdAt,
  };

  function makeReceipt(
    id: string,
    executable: string,
    args: string[],
    status: string,
    expiresAt: string | null,
  ) {
    return {
      id,
      requestedByUserId: userId,
      generation: 1,
      digest: "a".repeat(64),
      status,
      createdAt,
      completedAt: null,
      request: {
        version: "command-request-v1",
        workspaceId,
        analysisSessionId: sessionId,
        attemptId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        commandRequestId: id,
        generation: 1,
        command: { executable, arguments: args, workingDirectory: "." },
        sources: [],
        network: "none",
        secrets: [],
        limits: {
          wallTimeMs: 60000,
          cpuMs: 60000,
          memoryBytes: 536870912,
          outputBytes: 65536,
          workspaceBytes: 536870912,
          maxProcesses: 32,
        },
        resultContractVersion: "command-result-v1",
      },
      decision: {
        id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        policy: {
          outcome: "approval_required",
          ruleId: "sandboxed-command",
          policyVersion: "v1",
          reason: "Requires approval",
        },
        limits: {
          wallTimeMs: 60000,
          cpuMs: 60000,
          memoryBytes: 536870912,
          outputBytes: 65536,
          workspaceBytes: 536870912,
          maxProcesses: 32,
        },
        expiresAt,
      },
      review: null,
      execution: null,
      audit: [],
    };
  }

  let commands = [
    makeReceipt(
      "10000000-0000-4000-8000-000000000001",
      "node",
      ["--test"],
      "waiting_for_approval",
      futureExpiry,
    ),
    makeReceipt(
      "10000000-0000-4000-8000-000000000002",
      "node",
      ["--test", "test/cube.test.mjs"],
      "execution_queued",
      null,
    ),
    makeReceipt(
      "10000000-0000-4000-8000-000000000003",
      "git",
      ["diff", "--check"],
      "execution_queued",
      null,
    ),
    makeReceipt(
      "10000000-0000-4000-8000-000000000004",
      "node",
      ["--check", "src/main.mjs"],
      "review_expired",
      pastExpiry,
    ),
  ];
  let approvedCommandId: string | null = null;

  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/stream")) return route.fulfill({ status: 204 });
      if (path.endsWith("/approve") && route.request().method() === "POST") {
        approvedCommandId = commands[0]!.id;
        commands = commands.map((cmd, idx) =>
          idx === 0 ? { ...cmd, status: "execution_queued" } : cmd,
        );
        return route.fulfill({
          json: {
            review: {
              id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
              commandId: approvedCommandId,
              policyDecisionId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
              commandDigest: "a".repeat(64),
              reviewerUserId: userId,
              outcome: "approved",
              note: "",
              decidedAt: new Date().toISOString(),
            },
          },
        });
      }
      const responses: Record<string, unknown> = {
        "/api/account/theme": { themePreference: "system" },
        "/api/session": {
          user: {
            id: userId,
            name: "Engineer",
            email: "eng@example.com",
            themePreference: "system",
          },
        },
        "/api/workspaces": [
          {
            id: workspaceId,
            name: "Rubix",
            slug: "rubix",
            role: "engineer",
            actions: ["engineering.use"],
            capabilities: ["core", "product", "delivery"],
          },
        ],
        [`/api/workspaces/${workspaceId}/artifacts`]: { artifacts: [] },
        [`/api/workspaces/${workspaceId}/workbench/threads`]: [thread],
        [`/api/workspaces/${workspaceId}/analysis-sessions`]: { sessions: [] },
        [`/api/workspaces/${workspaceId}/workbench/threads/${thread.id}`]: {
          thread,
          view: {
            busy: false,
            items: [
              {
                id: "m-1",
                kind: "assistant",
                text: "I updated the cube color settings and want to run the test suite.",
              },
            ],
            activeTools: [],
            queuedInputs: 0,
            pendingQuestions: [],
          },
          diff: { changedFiles: [], diff: "" },
          commands,
        },
      };
      await route.fulfill({ json: responses[path] ?? [] });
    },
  );

  await page.goto("/rubix/workbench/1");

  const dock = page.locator('[data-slot="composer-command-dock"]');
  const approvalBanner = dock.locator('[data-slot="composer-approval-banner"]');
  const commandsStrip = dock.locator('[data-slot="composer-commands-strip"]');
  const composer = page.getByPlaceholder(
    "Resolve this approval request to continue",
  );

  await expect(approvalBanner).toBeVisible();
  await expect(approvalBanner).toContainText("Command approval");
  await expect(
    approvalBanner.locator('[data-approval-detail="complete"]'),
  ).toHaveText("node --test");

  // Dock sits at the bottom directly above the composer, below the conversation transcript.
  const transcriptBox = await page
    .getByText("I updated the cube color settings")
    .boundingBox();
  const approvalBox = await approvalBanner.boundingBox();
  const composerBox = await composer.boundingBox();
  expect(transcriptBox).not.toBeNull();
  expect(approvalBox).not.toBeNull();
  expect(composerBox).not.toBeNull();
  expect(approvalBox!.y).toBeGreaterThan(transcriptBox!.y);
  expect(approvalBox!.y).toBeLessThan(composerBox!.y);

  // Queued and expired commands stay collapsed into a single summary strip until expanded.
  const stripToggle = commandsStrip.getByRole("button", {
    name: /2 queued · 1 expired/,
  });
  await expect(stripToggle).toHaveAttribute("aria-expanded", "false");
  await expect(commandsStrip.getByText("git diff --check")).toHaveCount(0);

  await stripToggle.click();
  await expect(stripToggle).toHaveAttribute("aria-expanded", "true");
  await expect(commandsStrip.getByText("git diff --check")).toBeVisible();

  // Details button opens the receipt sheet without stretching the dock.
  await approvalBanner.getByRole("button", { name: "Details" }).click();
  await expect(page.getByRole("dialog")).toContainText("Isolated command");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Approving inline submits the decision and collapses the approval banner.
  await approvalBanner.getByRole("button", { name: "Approve" }).click();
  await expect
    .poll(() => approvedCommandId)
    .toBe("10000000-0000-4000-8000-000000000001");
  await expect(approvalBanner).toHaveCount(0);
  await expect(
    commandsStrip.getByRole("button", { name: /3 queued · 1 expired/ }),
  ).toBeVisible();
});
