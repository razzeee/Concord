import { expect, test, type Page } from "@playwright/test";

async function setupCommand(
  page: Page,
  operationId?: string,
  blocker?: string,
) {
  const workspaceId = "7a2be443-babb-4f19-ad45-8d2d18713034";
  const workspaceSlug = "billing";
  const userId = "2a4d5c6e-1234-4abc-9def-0123456789ab";
  const sessionId = "6c9e8d7a-4321-4bcd-8ef0-fedcba987654";
  const commandId = "9f8e7d6c-5678-4cde-9012-abcdef123456";
  const digest = "a".repeat(64);
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();

  const thread = {
    id: "04fbd4a1-9fd9-46e1-a763-9199692081d7",
    number: 12,
    title: "Verify billing rounding fix",
    status: "active",
    permissionMode: "ask",
    branch: "concord/verify-rounding",
    baseBranch: "main",
    updatedAt: now,
  };

  let commandState: Record<string, unknown> = {
    id: commandId,
    requestedByUserId: userId,
    generation: 1,
    digest,
    status: "waiting_for_approval",
    createdAt: now,
    completedAt: null,
    request: {
      sources: [{ kind: "code", revision: "6e18f52" }],
      id: commandId,
      analysisSessionId: sessionId,
      command: {
        executable: "pnpm",
        arguments: ["test"],
        workingDirectory: ".",
      },
      createdAt: now,
    },
    decision: {
      policy: {
        outcome: "approval_required",
        ruleId: "tests",
        reason: "Review required",
      },
      outcome: "require_approval",
      reason: "Command execution requires approval in ask mode",
      expiresAt,
      createdAt: now,
    },
    review: null,
    execution: null,
    audit: blocker
      ? [{ id: 1, action: blocker, createdAt: now, metadata: {} }]
      : [],
  };

  let currentView: Record<string, unknown> = {
    busy: true,
    compacting: false,
    streamingText: "",
    activeTools: [
      {
        id: "call_req_cmd_1",
        name: "request_command",
        status: "sleeping",
      },
    ],
    nestedTools: [],
    pendingQuestions: [],
    queuedInputs: 0,
    runFailure: null,
    compactionFailure: null,
    beforeEntryId: null,
    hasEarlier: false,
    items: [
      {
        id: "1",
        kind: "user",
        text: "Run the test suite to verify the rounding fix",
        timestamp: now,
      },
    ],
  };

  const approvePayloads: Array<Record<string, unknown>> = [];
  if (operationId)
    commandState = {
      ...commandState,
      status: "running",
      waiting: true,
      capture: { threadId: thread.id, reviewDiff: "" },
      review: { outcome: "approved", reviewerUserId: userId, decidedAt: now },
      execution: { operationId, state: "running", result: null },
    };

  await page.addInitScript(() => {
    const NativeEventSource = window.EventSource;
    window.EventSource = class extends NativeEventSource {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        window.addEventListener("fixture-stream-update", (event) =>
          this.dispatchEvent(
            new MessageEvent("update", {
              data: (event as CustomEvent).detail,
            }),
          ),
        );
      }
    };
  });

  await page.route("/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;

    if (path.endsWith("/stream")) {
      return route.fulfill({ status: 204 });
    }
    if (path.endsWith(`/commands/${commandId}/cancel-wait`)) {
      commandState = {
        ...commandState,
        waiting: false,
        waitCancelledBy: "Engineer",
      };
      currentView = { ...currentView, busy: false, activeTools: [] };
      return route.fulfill({ json: { cancelled: true } });
    }
    if (path.endsWith(`/analysis-sessions/${sessionId}/cancel`)) {
      commandState = {
        ...commandState,
        status: blocker ? "running" : "cancelled",
        cancellationRequestedBy: "Engineer",
      };
      return route.fulfill({ json: {} });
    }

    if (
      request.method() === "POST" &&
      path ===
        `/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}/commands/${commandId}/approve`
    ) {
      const body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
      approvePayloads.push(body);
      const completedAt = new Date().toISOString();
      commandState = {
        ...commandState,
        status: "completed",
        completedAt,
        review: {
          decision: "approve",
          reviewedByUserId: userId,
          note: typeof body.note === "string" ? body.note : "",
          createdAt: completedAt,
        },
        execution: {
          status: "completed",
          exitCode: 0,
          signal: null,
          startedAt: completedAt,
          completedAt,
          stdout: { head: "All 12 tests passed", tail: "", omittedBytes: 0 },
          stderr: { head: "", tail: "", omittedBytes: 0 },
        },
      };
      currentView = {
        ...currentView,
        busy: false,
        activeTools: [],
        items: [
          {
            id: "1",
            kind: "user",
            text: "Run the test suite to verify the rounding fix",
            timestamp: now,
          },
          {
            id: "2",
            kind: "tool",
            toolName: "request_command",
            toolCallId: "call_req_cmd_1",
            text: `commandId: ${commandId}\nstatus: completed\nexitCode: 0\n\nstdout:\nAll 12 tests passed`,
            timestamp: completedAt,
          },
          {
            id: "3",
            kind: "assistant",
            text: "All 12 tests passed after running pnpm test.",
            timestamp: completedAt,
          },
        ],
      };
      return route.fulfill({ status: 200, json: { command: commandState } });
    }

    const threadDetail = {
      thread,
      view: currentView,
      diff: { changedFiles: [], diff: "", headSha: null },
      commands: [commandState],
      tasks: operationId
        ? [
            {
              id: commandId,
              title: "pnpm",
              kind: "command",
              state: blocker ? "Blocked" : "Running",
              updatedAt: now,
              owner: "Engineer",
            },
          ]
        : [],
    };

    const responses: Record<string, unknown> = {
      "/api/account/theme": { themePreference: "system" },
      "/api/session": {
        user: {
          id: userId,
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
      [`/api/workspaces/${workspaceId}`]: {
        id: workspaceId,
        slug: workspaceSlug,
        name: "Billing",
        roles: ["engineer"],
        actions: ["engineering.use", "product.use"],
        capabilities: ["core", "product"],
      },
      [`/api/workspaces/${workspaceId}/artifacts`]: { artifacts: [] },
      [`/api/workspaces/${workspaceId}/repositories`]: [],
      [`/api/workspaces/${workspaceId}/agents/models`]: [],
      [`/api/workspaces/${workspaceId}/code-reviews`]: [],
      [`/api/workspaces/${workspaceId}/workbench/threads`]: [thread],
      [`/api/workspaces/${workspaceId}/workbench/threads/${thread.id}`]:
        threadDetail,
      [`/api/workspaces/${workspaceId}/workbench/threads/${thread.number}`]:
        threadDetail,
      [`/api/workspaces/${workspaceId}/workbench/threads/${thread.id}/skills`]:
        [],
    };
    return route.fulfill({ json: responses[path] ?? { sessions: [] } });
  });

  await page.goto(`/${workspaceSlug}/workbench/${thread.number}`);
  return { approvePayloads, digest, view: () => currentView };
}

test("approves a parked request_command from Workbench and resumes the paused turn", async ({
  page,
}) => {
  const { approvePayloads, digest, view } = await setupCommand(page);

  const parkedTool = page.getByTestId("active-tool-call_req_cmd_1");
  await expect(parkedTool).toBeVisible({ timeout: 10_000 });
  await expect(parkedTool).toContainText("request_command");
  await expect(parkedTool).toContainText("sleeping");

  const approveButton = page.getByRole("button", {
    name: "Approve",
    exact: true,
  });
  await expect(approveButton).toBeVisible();
  await expect(page.getByText("pnpm test").first()).toBeVisible();

  const overflowBefore = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflowBefore).toBeLessThanOrEqual(1);

  await approveButton.click();

  await expect.poll(() => approvePayloads.length).toBe(1);
  expect(approvePayloads[0]).toMatchObject({ expectedDigest: digest });

  await page.evaluate((nextView) => {
    window.dispatchEvent(
      new CustomEvent("fixture-stream-update", {
        detail: JSON.stringify(nextView),
      }),
    );
  }, view());

  await expect(
    page.getByText("All 12 tests passed after running pnpm test."),
  ).toBeVisible();
  await expect(parkedTool).toHaveCount(0);
  await expect(approveButton).toHaveCount(0);

  const overflowAfter = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflowAfter).toBeLessThanOrEqual(1);
});

test("reconnects to one operation and stops waiting independently of the command", async ({
  page,
}) => {
  const operationId = "e9c40417-76ca-4750-837a-68000841d9bc";
  const { approvePayloads } = await setupCommand(page, operationId);
  await expect(
    page.getByRole("button", { name: /1 command.*running/ }),
  ).toBeVisible();
  await page.reload();
  await page.getByText("Shared tasks", { exact: false }).press("Enter");
  await page.getByRole("button", { name: "Command: pnpm" }).press("Enter");
  await expect(page.getByText(operationId)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText(operationId)).toBeHidden();
  await page.getByText("Shared tasks", { exact: false }).press("Space");
  await page.getByRole("button", { name: /1 command.*running/ }).click();
  await page.getByRole("button", { name: "Details", exact: true }).click();
  await expect(page.getByText(operationId)).toBeVisible();
  await page.getByRole("button", { name: "Stop waiting" }).click();
  await expect(page.getByText("Engineer stopped waiting.")).toBeVisible();
  await page
    .getByRole("button", { name: "Cancel command", exact: true })
    .click();
  await expect(
    page.getByText("Engineer requested cancellation."),
  ).toBeVisible();
  expect(approvePayloads).toHaveLength(0);
});

test("reports missing runner journals without claiming that the command is still running", async ({
  page,
}) => {
  await setupCommand(
    page,
    "e9c40417-76ca-4750-837a-68000841d9bc",
    "command.journal_unavailable",
  );
  await page.getByRole("button", { name: /1 command.*unknown/i }).click();
  await page.getByRole("button", { name: "Details", exact: true }).click();
  await expect(page.getByText(/Restore both runner journals/)).toBeVisible();
  await page
    .getByRole("button", { name: "Cancel command", exact: true })
    .click();
  await expect(
    page.getByText("Engineer requested cancellation."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Cancel command", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Stop waiting" }).click();
  await expect(page.getByText("Engineer stopped waiting.")).toBeVisible();
});
