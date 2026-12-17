import { expect, test, type Page } from "@playwright/test";

const workspaceId = "7a2be443-babb-4f19-ad45-8d2d18713034";
const botId = "11111111-1111-4111-8111-111111111111";
const personalAgentId = "22222222-2222-4222-8222-222222222222";
const scheduleId = "33333333-3333-4333-8333-333333333333";
const runId = "44444444-4444-4444-8444-444444444444";
const threadId = "55555555-5555-4555-8555-555555555555";

test("shows actionable empty state linking to Sources when no primary repo is connected", async ({
  page,
}) => {
  await page.route("/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/account/theme") {
      return route.fulfill({ json: { themePreference: "system" } });
    }
    if (path === "/api/session") {
      return route.fulfill({
        json: {
          user: {
            id: "po-1",
            name: "Product Owner",
            email: "po@example.com",
            themePreference: "system",
          },
        },
      });
    }
    if (path === "/api/workspaces") {
      return route.fulfill({
        json: [
          {
            id: workspaceId,
            name: "Acme",
            slug: "acme",
            roles: ["product_owner"],
            actions: ["workspace.view", "product.use", "schedules.manage"],
            capabilities: ["core", "product"],
          },
        ],
      });
    }
    if (path === `/api/workspaces/${workspaceId}/schedules`) {
      return route.fulfill({
        json: {
          schedules: [],
          attentionCount: 0,
          hasPrimaryApplicationRepository: false,
          primaryDefaultBranch: null,
        },
      });
    }
    return route.fulfill({ json: [] });
  });

  await page.goto("/acme/schedules");
  await expect(
    page.getByText(
      /Connect a primary application repository through a Git host/,
    ),
  ).toBeVisible();
  await expect(
    page.getByText(/Ask a workspace admin to update Sources/),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Open Sources" })).toHaveCount(0);
});

test("create Schedule with live preview, Run now, Needs attention loop in Workbench, Overview, and ⌘K", async ({
  page,
}, testInfo) => {
  test.slow();
  const isNarrow = testInfo.project.name === "narrow";
  const nowIso = new Date().toISOString();

  let schedules: Array<Record<string, unknown>> = [];
  let runs: Array<Record<string, unknown>> = [];
  let questionAnswered = false;
  const cleanedId = "66666666-6666-4666-8666-666666666666";
  const cleanedRunId = "88888888-8888-4888-8888-888888888888";
  const grantId = "99999999-9999-4999-8999-999999999999";
  let revoked = false;
  let cleanedStatus = "active";
  let engineering = false;
  let hasPrimaryRepo = true;

  const buildSchedule = (
    name: string,
    prompt: string,
    needsAttention: boolean,
  ) => ({
    id: scheduleId,
    workspaceId,
    name,
    prompt,
    triggerKind: "recurring",
    cronExpression: "0 2 * * *",
    runAt: null,
    timezone: "UTC",
    cadenceSummary: "Every day at 02:00 UTC",
    agentProfileId: botId,
    agentProfileName: "Maintainer Bot",
    agentProfileEnabled: true,
    agentProfileModel: "gpt-test",
    modelOverride: null,
    baseBranch: "main",
    status: "active",
    pauseReason: null,
    consecutiveFailures: 0,
    nextRunAt: "2026-12-05T02:00:00.000Z",
    lastRunAt: runs.length > 0 ? nowIso : null,
    needsAttention,
    attentionKind: needsAttention ? "question" : null,
    attentionThreadNumber: needsAttention ? 7 : null,
    attentionThreadId: needsAttention ? threadId : null,
    latestRun: runs[0] ?? null,
    createdByUserId: "po-1",
    updatedByUserId: "po-1",
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  await page.route("/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();

    if (path === "/api/account/theme") {
      return route.fulfill({ json: { themePreference: "system" } });
    }
    if (path === "/api/session") {
      return route.fulfill({
        json: {
          user: {
            id: "po-1",
            name: "Product Owner",
            email: "po@example.com",
            themePreference: "system",
          },
        },
      });
    }
    if (path === "/api/workspaces") {
      return route.fulfill({
        json: [
          {
            id: workspaceId,
            name: "Acme",
            slug: "acme",
            roles: ["product_owner"],
            actions: [
              "workspace.view",
              "product.use",
              "schedules.manage",
              ...(engineering ? ["engineering.use"] : []),
            ],
            capabilities: ["core", "product"],
          },
        ],
      });
    }
    if (path === `/api/workspaces/${workspaceId}/repositories`) {
      if (!hasPrimaryRepo) return route.fulfill({ json: [] });
      return route.fulfill({
        json: [
          {
            kind: "primary_application",
            activeGitHost: true,
            revision: "a".repeat(40),
          },
        ],
      });
    }
    if (path === `/api/workspaces/${workspaceId}/agents`) {
      return route.fulfill({
        json: [
          {
            id: botId,
            workspaceId,
            scope: "workspace_bot",
            name: "Maintainer Bot",
            provider: "openai-compatible",
            model: "gpt-test",
            enabled: true,
            allowedCapabilities: ["core"],
          },
          {
            id: personalAgentId,
            workspaceId,
            scope: "user_agent",
            name: "Private Personal Agent",
            provider: "openai-compatible",
            model: "gpt-personal",
            enabled: true,
            allowedCapabilities: ["core"],
          },
        ],
      });
    }
    if (path === `/api/workspaces/${workspaceId}/skills`) {
      return route.fulfill({
        json: [
          {
            id: "skill-1",
            workspaceId,
            name: "test-cleanup",
            description: "Clean up flaky tests",
            instructions: "Inspect and fix flaky tests",
            useCases: ["engineering"],
            enabled: true,
            source: null,
            sourceType: "inline",
          },
        ],
      });
    }
    if (
      path === `/api/workspaces/${workspaceId}/schedules/preview` &&
      method === "POST"
    ) {
      if (route.request().postDataJSON().triggerKind === "webhook")
        return route.fulfill({
          json: {
            valid: true,
            cadenceSummary: "Webhook only",
            nextRuns: [],
            error: null,
          },
        });
      return route.fulfill({
        json: {
          valid: true,
          cadenceSummary: "Every day at 02:00 UTC",
          nextRuns: [
            "2026-12-05T02:00:00.000Z",
            "2026-12-06T02:00:00.000Z",
            "2026-12-07T02:00:00.000Z",
          ],
          error: null,
        },
      });
    }
    if (path === `/api/workspaces/${workspaceId}/schedules`) {
      if (method === "POST") {
        const body = route.request().postDataJSON() as {
          name: string;
          prompt: string;
        };
        const created = buildSchedule(body.name, body.prompt, false);
        schedules = [created];
        return route.fulfill({ status: 201, json: created });
      }
      return route.fulfill({
        json: {
          schedules,
          attentionCount: schedules.filter((s) => s.needsAttention).length,
          hasPrimaryApplicationRepository: hasPrimaryRepo,
          primaryDefaultBranch: hasPrimaryRepo ? "main" : null,
        },
      });
    }
    if (path.endsWith("/disclosures")) {
      const request = method === "POST" ? route.request().postDataJSON() : null;
      const preview = request?.action === "preview";
      if (preview)
        expect(request.args).toEqual({ url: "https://docs.example.org/notes" });
      if (request?.action === "approve")
        expect(request.digest).toBe("a".repeat(64));
      if (request && !preview) disclosureVersion++;
      return route.fulfill({
        json: {
          version: disclosureVersion,
          approved: disclosureVersion === 1 ? ["web_fetch"] : [],
          tools: [
            {
              name: "web_fetch",
              description: "Fetch a public page",
              inputSchema: { type: "object" },
            },
          ],
          ...(preview
            ? {
                question:
                  "Send only this URL to https://docs.example.org? https://docs.example.org/notes",
                digest: "a".repeat(64),
              }
            : {}),
        },
      });
    }
    if (path === `/api/workspaces/${workspaceId}/schedules/${scheduleId}`) {
      if (method === "PATCH") {
        const body = route.request().postDataJSON() as {
          name?: string;
          prompt?: string;
        };
        const current = schedules[0]!;
        const updated = buildSchedule(
          body.name ?? String(current.name),
          body.prompt ?? String(current.prompt),
          Boolean(current.needsAttention),
        );
        schedules = [updated];
        return route.fulfill({ json: updated });
      }
      const selectedRunId = url.searchParams.get("runId");
      const visibleRuns = selectedRunId
        ? runs.filter((run) => run.id === selectedRunId)
        : runs;
      return route.fulfill({
        json: {
          schedule: schedules[0],
          nextRuns: [
            "2026-12-05T02:00:00.000Z",
            "2026-12-06T02:00:00.000Z",
            "2026-12-07T02:00:00.000Z",
          ],
          runs: visibleRuns,
          totalRuns: visibleRuns.length,
          hasMore: false,
        },
      });
    }
    if (
      path === `/api/workspaces/${workspaceId}/schedules/${scheduleId}/run-now`
    ) {
      const waitingRun = {
        id: runId,
        scheduleId,
        threadId,
        threadNumber: 7,
        triggerSource: "manual",
        triggeredByUserId: "po-1",
        triggeredByName: "Product Owner",
        scheduledFor: nowIso,
        status: "waiting_for_attention",
        statusReason: "Parked on agent question",
        worktreeCleaned: false,
        startedAt: nowIso,
        finishedAt: null,
        createdAt: nowIso,
        branch: "concord/schedule-nightly-cleanup-444444",
        changedFilesCount: 2,
        pullRequestNumber: null,
        pullRequestUrl: null,
        pendingQuestionCount: 1,
        pendingApprovalCount: 0,
      };
      runs = [
        {
          ...waitingRun,
          id: cleanedRunId,
          threadId: cleanedId,
          threadNumber: 8,
          worktreeCleaned: true,
          changedFilesCount: 0,
          pendingQuestionCount: 0,
          status: "completed",
          statusReason: "Later run completed",
        },
        waitingRun,
      ];
      schedules = [
        buildSchedule("Nightly cleanup", "Run nightly cleanup", true),
      ];
      return route.fulfill({
        status: 201,
        json: { run: waitingRun, threadId },
      });
    }
    if (path === `/api/workspaces/${workspaceId}/workbench/threads`) {
      if (
        !url.searchParams.has("cursor") &&
        (!questionAnswered || url.searchParams.has("scheduled"))
      )
        return route.fulfill({
          json: [],
          headers: {
            "x-concord-next-cursor": url.searchParams.has("scheduled")
              ? "older"
              : "waiting",
          },
        });
      if (questionAnswered && !url.searchParams.has("scheduled"))
        return route.fulfill({ json: [] });
      return route.fulfill({
        json: [
          {
            id: threadId,
            number: 7,
            workspaceId,
            agentProfileId: botId,
            activeProvider: "openai-compatible",
            activeModel: "gpt-test",
            modelOverride: null,
            scheduleId,
            scheduleName: "Nightly cleanup",
            scheduleRunId: runId,
            title: "Nightly cleanup (Scheduled)",
            branch: "concord/schedule-nightly-cleanup-444444",
            baseBranch: "main",
            pullRequestNumber: null,
            pullRequestUrl: null,
            status: "active",
            pendingQuestionCount: questionAnswered ? 0 : 1,
            pendingApprovalCount: 0,
            createdAt: nowIso,
            updatedAt: nowIso,
          },
        ],
      });
    }
    if (
      path.endsWith(`/${cleanedId}`) &&
      route.request().method() === "PATCH"
    ) {
      cleanedStatus = route.request().postDataJSON().status;
      return route.fulfill({ json: { id: cleanedId, status: cleanedStatus } });
    }
    if (path.endsWith(`/${cleanedId}/preview/evidence`))
      return route.fulfill({
        json: [
          {
            id: grantId,
            kind: "screenshot",
            author: "Sam",
            createdAt: nowIso,
            viewport: { width: 800, height: 600 },
            theme: "light",
            capture: "a".repeat(64),
            revision: "b".repeat(40),
          },
        ],
      });
    if (
      path === `/api/workspaces/${workspaceId}/workbench/threads/${threadId}` ||
      path === `/api/workspaces/${workspaceId}/workbench/threads/7` ||
      path === `/api/workspaces/${workspaceId}/workbench/threads/8`
    ) {
      const cleaned = path.endsWith("/8");
      return route.fulfill({
        json: {
          worktreeUnavailable: cleaned,
          commandGrants:
            cleaned && !revoked
              ? [
                  {
                    id: grantId,
                    threadId: cleanedId,
                    executable: "pnpm",
                    commandPrefix: ["test"],
                    commandPattern: "pnpm test",
                    grantedBy: {
                      id: "po-1",
                      name: "Product Owner",
                      email: "po@example.com",
                    },
                    createdAt: nowIso,
                  },
                ]
              : [],
          thread: {
            id: cleaned ? cleanedId : threadId,
            number: cleaned ? 8 : 7,
            workspaceId,
            agentProfileId: botId,
            activeProvider: "openai-compatible",
            activeModel: "gpt-test",
            modelOverride: null,
            scheduleId,
            scheduleName: "Nightly cleanup",
            scheduleRunId: cleaned ? cleanedRunId : runId,
            title: "Nightly cleanup (Scheduled)",
            branch: "concord/schedule-nightly-cleanup-444444",
            baseBranch: "main",
            pullRequestNumber: null,
            pullRequestUrl: null,
            status: cleaned ? cleanedStatus : "active",
            pendingQuestionCount: questionAnswered ? 0 : 1,
            pendingApprovalCount: 0,
            createdAt: nowIso,
            updatedAt: nowIso,
          },
          view: {
            busy: !cleaned && questionAnswered,
            items: cleaned
              ? [
                  {
                    id: "1",
                    kind: "assistant",
                    text: "No stale snapshots found.",
                  },
                ]
              : [],
            activeTools: [],
            streamingText: "",
            queuedInputs: 0,
            pendingQuestions: questionAnswered
              ? []
              : [
                  {
                    taskId: "q-task-1",
                    createdAt: nowIso,
                    questions: [
                      {
                        id: "q1",
                        header: "Cleanup",
                        question: "Remove stale snapshot?",
                        options: [
                          { label: "Yes", description: "Delete it" },
                          { label: "No", description: "Keep it" },
                        ],
                      },
                    ],
                  },
                ],
          },
          diff: { changedFiles: [], diff: "" },
          commands: [],
        },
      });
    }
    if (
      method === "DELETE" &&
      path.endsWith(`/${cleanedId}/command-grants/${grantId}`)
    ) {
      revoked = true;
      return route.fulfill({ status: 204 });
    }
    if (path.endsWith("/questions/q-task-1/respond")) {
      questionAnswered = true;
      return route.fulfill({ json: { responded: true } });
    }
    if (path.endsWith("/stream") || path.endsWith("/events")) {
      return route.fulfill({ status: 204 });
    }
    if (path.endsWith("/artifacts")) {
      return route.fulfill({ json: { artifacts: [] } });
    }
    if (path.endsWith("/drafts")) {
      return route.fulfill({ json: { drafts: [] } });
    }
    if (path.endsWith("/pull-requests")) {
      return route.fulfill({ json: { pullRequests: [] } });
    }
    if (path.endsWith("/penpot/sources")) {
      return route.fulfill({ json: { sources: [] } });
    }
    if (path.endsWith("/analysis-sessions")) {
      return route.fulfill({ json: { sessions: [] } });
    }
    return route.fulfill({ json: [] });
  });

  await page.goto(`/acme/schedules`);
  await page.getByRole("button", { name: "New schedule" }).first().click();

  let disclosureVersion = 0;
  const botSelect = page.getByLabel("Workspace bot profile");
  await expect(botSelect).toContainText("Maintainer Bot");
  await expect(botSelect).not.toContainText("Private Personal Agent");

  await expect(page.getByText("Every day at 02:00 UTC")).toBeVisible();
  await page.getByLabel("Cadence").selectOption("webhook");
  await expect(page.getByText("Every day at 02:00 UTC")).toHaveCount(0);
  await expect(
    page.getByText(/After saving, open Webhook delivery/),
  ).toBeVisible();
  await expect(page.getByLabel("Timezone (IANA)")).toBeHidden();
  await page.getByLabel("Cadence").selectOption("once");
  const zone = page.getByLabel("Timezone (IANA)");
  const originalZone = await zone.inputValue();
  await zone.selectOption("America/New_York");
  const runAt = page.getByLabel("Run date and time");
  await runAt.fill("2030-03-10T02:30");
  const gap = page.getByText("That time does not exist in America/New_York.");
  await expect(gap).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Create schedule" }),
  ).toBeDisabled();
  await runAt.fill("2030-03-10T03:30");
  await expect(gap).toBeHidden();
  await zone.selectOption(originalZone);
  await page.getByLabel("Cadence").selectOption("daily");
  await expect(page.getByText("Every day at 02:00 UTC")).toBeVisible();

  await page.getByLabel("Name").fill("Nightly cleanup");
  await page.getByLabel("Prompt").fill("Run nightly cleanup");
  await page.getByRole("button", { name: "Create schedule" }).click();

  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Name").fill("Nightly cleanup");
  await page.getByRole("button", { name: "Save changes" }).click();

  if (isNarrow) {
    await expect(
      page.getByRole("button", { name: "Back to schedules" }),
    ).toBeVisible();
  }
  await page.getByText("External requests", { exact: true }).click();
  await page
    .getByLabel("Fixed fields as JSON")
    .fill('{"url":"https://docs.example.org/notes"}');
  await page.getByRole("button", { name: "Preview request" }).click();
  await expect(page.getByText(/Send only this URL/)).toBeVisible();
  await page.getByRole("button", { name: "Approve for Runs" }).click();
  await expect(page.getByText("Approved: web_fetch")).toBeVisible();
  await page.getByRole("button", { name: "Clear approvals" }).click();
  await expect(page.getByText("No approved requests")).toBeVisible();
  await page.getByRole("button", { name: "Run now" }).click();

  const answerLink = page.getByRole("link", { name: "Answer in Workbench" });
  await expect(answerLink).toHaveAttribute("href", "/acme/workbench/7");

  if (!isNarrow) {
    await expect(page.getByLabel("1 schedules need attention")).toBeVisible();
  }

  const waitingPage = page.waitForRequest(
    (request) =>
      new URL(request.url()).searchParams.get("cursor") === "waiting",
  );
  await answerLink.click();
  await waitingPage;
  const scheduledFilter = page.getByRole("button", {
    name: "Scheduled",
    exact: true,
  });
  await expect(scheduledFilter).toBeVisible();
  const nextPage = page.waitForRequest(
    (request) => new URL(request.url()).searchParams.get("cursor") === "older",
  );
  await scheduledFilter.click();
  await nextPage;
  await expect(scheduledFilter).toHaveAttribute("aria-pressed", "true");
  await scheduledFilter.click();
  await expect(scheduledFilter).toHaveAttribute("aria-pressed", "false");
  await expect(
    page.getByRole("link", { name: /Scheduled: Nightly cleanup/ }),
  ).toBeVisible();

  const questionRegion = page.getByRole("region", { name: "Pending question" });
  await expect(questionRegion).toBeVisible();
  await questionRegion.getByRole("radio", { name: /Yes/ }).click();
  await expect(questionRegion).toBeHidden();

  await page.getByRole("link", { name: /Scheduled: Nightly cleanup/ }).click();
  await expect(page).toHaveURL(new RegExp(`runId=${runId}`));
  await expect(
    page.getByRole("heading", { name: "Selected run" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Answer in Workbench" }),
  ).toHaveAttribute("href", "/acme/workbench/7");
  await expect(page.getByText("Later run completed")).toHaveCount(0);
  for (const profileRestriction of ["private", "disabled"] as const) {
    const approval = profileRestriction === "disabled";
    runs = runs.map((run) =>
      run.id === runId
        ? { ...run, profileRestriction, pendingApprovalCount: approval ? 1 : 0 }
        : run,
    );
    schedules = schedules.map((schedule) => ({
      ...schedule,
      attentionProfileRestriction: profileRestriction,
      attentionKind: approval ? "approval" : "question",
    }));
    await page.reload();
    await expect(
      page.getByRole("link", { name: "Open in Workbench" }).first(),
    ).toHaveAttribute("href", "/acme/workbench/7");
    await expect(page.getByRole("link", { name: /^Answer/ })).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Review command", includeHidden: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Cancel", exact: true }),
    ).toHaveCount(profileRestriction === "disabled" ? 1 : 0);
  }
  await page.getByRole("button", { name: "Show all runs" }).click();
  await expect(
    page.getByRole("heading", { name: "Run history" }),
  ).toBeVisible();
  await expect(page.getByText("Later run completed")).toBeVisible();

  await page.locator('a[href="/acme/workbench/8"]').click();
  await expect(page.getByText("No stale snapshots found.")).toBeVisible();
  await expect(page.getByText("Read-only", { exact: true })).toBeVisible();
  engineering = true;
  await page.reload();
  await expect(page.getByText("No stale snapshots found.")).toBeVisible();
  await expect(page.getByLabel("Message the agent")).toHaveCount(0);
  const revoke = page.getByRole("button", {
    name: "Revoke always allow for pnpm test",
  });
  await revoke.click();
  await expect(revoke).toHaveCount(0);
  expect(revoked).toBe(true);
  await page.getByRole("button", { name: "Exploratory evidence" }).click();
  await expect(
    page.getByRole("button", { name: /Screenshot by Sam/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Preview", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Thread actions" }).click();
  await expect(
    page.getByRole("menuitem", { name: "Rename thread" }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Delete thread" }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Reset context" }),
  ).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Mark as settled" }).click();
  await page.getByRole("button", { name: "Reopen", exact: true }).click();
  await page.getByRole("button", { name: "Thread actions" }).click();
  await page.getByRole("menuitem", { name: "Mark as settled" }).click();
  await expect(
    page.getByRole("button", { name: "Reopen", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Thread actions" }).click();
  await page.getByRole("menuitem", { name: "Reopen thread" }).click();
  await expect(
    page.getByRole("button", { name: "Exploratory evidence" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Run now" }).press("Enter");
  await expect(page).toHaveURL(/\/workbench\/7$/);
  await expect(
    page.getByRole("heading", { name: "Nightly cleanup (Scheduled)" }),
  ).toBeVisible();
  await expect(page.getByText("Read-only", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Message the agent")).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByRole("combobox").fill("Reset context");
  await page.getByRole("option", { name: "Reset context" }).click();
  await expect(
    page.getByRole("dialog", { name: "Reset context" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  engineering = false;

  questionAnswered = false;
  await page.goto(`/acme`);
  const scheduleAttentionLink = page.getByRole("link", {
    name: /Nightly cleanup/,
  });
  await expect(scheduleAttentionLink).toBeVisible();
  await expect(scheduleAttentionLink).toHaveAttribute(
    "href",
    new RegExp(`/schedules\\?scheduleId=${scheduleId}$`),
  );

  await page.keyboard.press("Control+k");
  await expect(
    page.getByRole("option", { name: "Nightly cleanup (Scheduled)" }),
  ).toBeVisible();
  await expect(page.getByRole("option", { name: "Schedules" })).toBeVisible();
  await expect(
    page.getByRole("option", { name: "New schedule" }),
  ).toBeVisible();

  hasPrimaryRepo = false;
  await page.goto(`/acme/schedules?scheduleId=${scheduleId}&runId=${runId}`);
  await expect(
    page.getByRole("heading", { name: "Selected run" }),
  ).toBeVisible();
  await expect(page.getByText("Parked on agent question")).toBeVisible();
  await expect(page.getByText("Later run completed")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Run now", exact: true }),
  ).toBeDisabled();
  await expect(page.getByRole("button", { name: "New schedule" })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("button", { name: "Edit", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Show all runs" }).click();
  await expect(page.getByText("Later run completed")).toBeVisible();
});

test("owner approves webhook delivery, inspects receipts, pauses and rotates or revokes the key", async ({
  page,
}) => {
  const schedule = await mockSchedules(page, true);
  schedule.createdByUserId = "viewer-1";
  await page.route(`**/schedules/${scheduleId}/disclosures`, (route) =>
    route.fulfill({ json: { version: 0, approved: [], tools: [] } }),
  );
  let version = 0;
  let configured = false;
  let active = false;
  let fields: string[] = [];
  await page.route(`**/schedules/${scheduleId}/webhook`, (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      const input = request.postDataJSON();
      expect(input.version).toBe(version++);
      configured = input.action !== "revoke";
      if (input.action === "activate") expect(input.approval).toBe("reviewed");
      active = input.action === "activate";
      if (input.action === "select") fields = input.fields;
      if (!configured) fields = [];
      return route.fulfill({
        json: {
          version,
          configured,
          fields,
          preview: null,
          signingKey:
            input.action === "rotate" ? `single-use-${version}` : undefined,
        },
      });
    }
    return route.fulfill({
      json: {
        version,
        configured,
        fields,
        active,
        disabledTools: ["write"],
        approval: "reviewed",
        receipts:
          version >= 3
            ? [
                {
                  deliveryId: "event-3",
                  outcome: "skipped",
                  reason: "Another Run is active",
                  receivedAt: "2026-12-10T10:03:00Z",
                },
                {
                  deliveryId: "event-2",
                  runId: "fe43687a-7aa0-4408-81c6-bbf62d0640bc",
                  outcome: "accepted",
                  reason: null,
                  receivedAt: "2026-12-10T10:02:00Z",
                },
                {
                  deliveryId: null,
                  outcome: "rejected",
                  reason: "Invalid signature or timestamp",
                  receivedAt: "2026-12-10T10:01:00Z",
                },
              ]
            : [],
        preview: fields.includes("event")
          ? {
              sample: '{\n  "event": "opened",\n  "email": "[REDACTED]"\n}',
              input: '{\n  "event": "opened"\n}',
              receivedAt: "2026-12-10T10:00:00Z",
            }
          : null,
      },
    });
  });
  await page.goto(`/acme/schedules?scheduleId=${scheduleId}`);
  await page.getByText("Webhook delivery", { exact: true }).click();
  await page.getByRole("button", { name: "Create signing key" }).click();
  await expect(page.getByText("single-use-1")).toBeVisible();
  await page.getByRole("button", { name: "Hide key" }).click();
  await page.getByLabel("Event fields").fill("draft");
  fields = ["other"];
  version++;
  await expect(page.getByText(/Settings changed/)).toBeVisible({
    timeout: 10000,
  });
  await page.getByLabel("Event fields").fill("draft, title");
  await expect(
    page.getByRole("button", { name: "Save fields" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Load current fields" }).click();
  await expect(page.getByLabel("Event fields")).toHaveValue("other");
  await page.getByLabel("Event fields").fill("event, title");
  await page.getByRole("button", { name: "Save fields" }).click();
  await expect(page.getByText(/REDACTED/)).toBeVisible();
  await expect(page.getByText(/opened/)).toHaveCount(2);
  expect(fields).toEqual(["event", "title"]);
  await page.getByText("How to send a signed sample").click();
  await expect(page.getByText(/X-Concord-Signature/)).toBeVisible();
  await expect(
    page.getByText("preview.timestamp.deliveryID.rawBody"),
  ).toBeVisible();
  await expect(
    page.getByText(
      `/api/webhooks/schedules/${workspaceId}/${scheduleId}/preview`,
      { exact: false },
    ),
  ).toBeVisible();
  await expect(page.getByText("single-use-1")).toHaveCount(0);
  await page.getByText("How to send a signed sample").click();
  await expect(page.getByText("Disabled tools: write")).toBeVisible();
  await page.getByRole("button", { name: "Approve and activate" }).click();
  await expect(page.getByText(/\/deliver$/)).toBeVisible();
  await expect(page.getByText("Another Run is active")).toBeVisible();
  await expect(page.getByText("Invalid signature or timestamp")).toBeVisible();
  await expect(page.getByText("Accepted", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Run fe43687a-7aa0-4408-81c6-bbf62d0640bc"),
  ).toBeVisible();
  await page.getByText("How to sign events").click();
  await expect(
    page.getByText("deliver.timestamp.deliveryID.rawBody"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Pause delivery" }).click();
  await expect(
    page.getByRole("button", { name: "Approve and activate" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Rotate key" }).click();
  await expect(page.getByText("single-use-6")).toBeVisible();
  await page.getByRole("button", { name: "Revoke key" }).click();
  await expect(
    page.getByRole("button", { name: "Create signing key" }),
  ).toBeVisible();
  await expect(page.getByText("single-use-6")).toHaveCount(0);
});

async function mockSchedules(page: Page, canManage = false) {
  const nowIso = new Date().toISOString();
  const schedule = {
    id: scheduleId,
    workspaceId,
    name: "Weekly audit",
    prompt: "Audit dependencies",
    triggerKind: "recurring",
    cronExpression: "0 7 * * 1",
    runAt: null,
    timezone: "UTC",
    cadenceSummary: "Mondays at 07:00 UTC",
    agentProfileId: botId,
    agentProfileName: "Maintainer Bot",
    agentProfileEnabled: true,
    agentProfileModel: "gpt-test",
    modelOverride: null,
    baseBranch: "main",
    status: "active",
    pauseReason: null,
    consecutiveFailures: 0,
    nextRunAt: "2026-12-07T07:00:00.000Z",
    lastRunAt: null,
    needsAttention: false,
    attentionKind: null,
    attentionThreadId: null,
    latestRun: null,
    createdByUserId: "po-1",
    updatedByUserId: "po-1",
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await page.route("/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/account/theme") {
      return route.fulfill({ json: { themePreference: "system" } });
    }
    if (path === "/api/session") {
      return route.fulfill({
        json: {
          user: {
            id: "viewer-1",
            name: "Viewer",
            email: "viewer@example.com",
            themePreference: "system",
          },
        },
      });
    }
    if (path === "/api/workspaces") {
      return route.fulfill({
        json: [
          {
            id: workspaceId,
            name: "Acme",
            slug: "acme",
            roles: [canManage ? "product_owner" : "viewer"],
            actions: canManage
              ? ["workspace.view", "schedules.manage"]
              : ["workspace.view"],
            capabilities: ["core"],
          },
        ],
      });
    }
    if (path === `/api/workspaces/${workspaceId}/schedules`) {
      return route.fulfill({
        json: {
          schedules: [schedule],
          attentionCount: 0,
          hasPrimaryApplicationRepository: true,
          primaryDefaultBranch: "main",
        },
      });
    }
    if (path === `/api/workspaces/${workspaceId}/schedules/${scheduleId}`) {
      return route.fulfill({
        json: {
          schedule,
          nextRuns: ["2026-12-07T07:00:00.000Z"],
          runs: [],
          totalRuns: 0,
          hasMore: false,
        },
      });
    }
    return route.fulfill({ json: [] });
  });
  return schedule;
}

test("renaming a one-off Schedule preserves the second occurrence of a repeated minute", async ({
  page,
}) => {
  const schedule = await mockSchedules(page, true);
  const original = "2030-10-27T01:30:45.123Z";
  Object.assign(schedule, {
    triggerKind: "once",
    cronExpression: null,
    timezone: "Europe/Berlin",
    runAt: original,
    nextRunAt: original,
    cadenceSummary: "Once on October 27 at 02:30 Europe/Berlin",
  });
  await page.route("**/agents", (route) =>
    route.fulfill({
      json: [
        {
          id: botId,
          scope: "workspace_bot",
          enabled: true,
          name: "Maintainer Bot",
        },
      ],
    }),
  );
  await page.route("**/schedules/preview", (route) => {
    const { runAt } = route.request().postDataJSON();
    return route.fulfill({
      json: {
        valid: true,
        cadenceSummary: runAt,
        nextRuns: [runAt],
        error: null,
      },
    });
  });
  await page.route(`**/schedules/${scheduleId}`, (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({
          json: { ...schedule, ...route.request().postDataJSON() },
        })
      : route.fallback(),
  );
  await page.goto(`/acme/schedules?scheduleId=${scheduleId}`);
  await page.getByRole("button", { name: "Edit" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit schedule" });
  const localTime = dialog.getByLabel("Run date and time");
  await expect(localTime).toHaveValue("2030-10-27T02:30");
  await expect(dialog.getByText(original)).toBeVisible();
  await localTime.fill("2030-10-27T02:31");
  await expect(dialog.getByText("2030-10-27T00:31:00.000Z")).toBeVisible();
  await localTime.fill("2030-10-27T02:30");
  const zone = dialog.getByLabel("Timezone (IANA)");
  await zone.selectOption("America/New_York");
  await expect(dialog.getByText("2030-10-27T06:30:00.000Z")).toBeVisible();
  await zone.selectOption("Europe/Berlin");
  await expect(dialog.getByText(original)).toBeVisible();
  await dialog.getByLabel("Name").fill("Renamed audit");
  const saved = page.waitForRequest(
    (request) =>
      request.method() === "PATCH" &&
      request.url().endsWith(`/schedules/${scheduleId}`),
  );
  await dialog.getByRole("button", { name: "Save changes" }).click();
  expect((await saved).postDataJSON()).toMatchObject({
    name: "Renamed audit",
    runAt: original,
  });
});

test("viewers can retry a failed selected run lookup in read-only mode", async ({
  page,
}) => {
  await mockSchedules(page);
  const pendingDetail = Promise.withResolvers<void>();
  let detailUnavailable = true;
  await page.route(`**/schedules/${scheduleId}?*`, async (route) => {
    await pendingDetail.promise;
    if (detailUnavailable) {
      return route.fulfill({
        status: 503,
        json: { error: { message: "Schedule detail is unavailable." } },
      });
    }
    return route.fallback();
  });
  await page.goto(`/acme/schedules?scheduleId=${scheduleId}&runId=${runId}`);
  await expect(
    page.getByRole("status", { name: "Loading schedule runs" }),
  ).toBeVisible();
  await expect(page.getByText("This run was not found.")).toHaveCount(0);
  pendingDetail.resolve();
  await expect(page.getByText("Could not load schedule runs")).toBeVisible();
  await expect(page.getByText("This run was not found.")).toHaveCount(0);
  detailUnavailable = false;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("This run was not found.")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Weekly audit" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "New schedule" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("button", { name: "Run now" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Pause" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Delete" })).toHaveCount(0);
});

test("run history pages past 100 without mixing filters or schedules", async ({
  page,
}, testInfo) => {
  const first = await mockSchedules(page, true);
  const second = {
    ...first,
    id: "88888888-8888-4888-8888-888888888888",
    name: "Monthly audit",
  };
  let schedules = [first, second];
  const schedulesPath = `/api/workspaces/${workspaceId}/schedules`;
  const historyRequests: number[] = [];

  await page.route(`**${schedulesPath}`, (route) =>
    route.fulfill({
      json: {
        schedules,
        hasPrimaryApplicationRepository: true,
        attentionCount: 0,
        primaryDefaultBranch: "main",
      },
    }),
  );
  await page.route(`**${schedulesPath}/*`, (route) => {
    const url = new URL(route.request().url());
    const schedule = schedules.find((item) =>
      url.pathname.endsWith(`/${item.id}`),
    );
    if (!schedule) return route.fulfill({ status: 404 });
    if (route.request().method() === "DELETE") {
      schedules = schedules.filter((item) => item !== schedule);
      return route.fulfill({ json: { deleted: true } });
    }

    const runs = Array.from(
      { length: schedule === first ? 103 : 22 },
      (_, i) => ({
        id: i === 102 ? runId : `${schedule.id}-${i}`,
        status: "completed",
        statusReason: `${schedule.name} run ${i + 1}`,
        createdAt: schedule.createdAt,
      }),
    );
    const selected = url.searchParams.get("runId");
    const matching = selected
      ? runs.filter((run) => run.id === selected)
      : runs;
    const offset = Number(url.searchParams.get("offset"));
    const limit = Number(url.searchParams.get("limit"));
    expect(limit).toBeLessThanOrEqual(100);
    if (!selected && schedule === first) historyRequests.push(offset);
    return route.fulfill({
      json: {
        schedule,
        nextRuns: [],
        runs: matching.slice(offset, offset + limit),
        totalRuns: matching.length,
        hasMore: offset + limit < matching.length,
      },
    });
  });

  await page.goto(`/acme/schedules?scheduleId=${first.id}&runId=${runId}`);
  const more = page.getByRole("button", { name: "Show more runs" });
  await expect(
    page.getByText("Weekly audit run 103", { exact: true }),
  ).toBeVisible();
  await expect(more).toHaveCount(0);
  await page.getByRole("button", { name: "Show all runs" }).click();
  await expect(
    page.getByText("Weekly audit run 103", { exact: true }),
  ).toHaveCount(0);
  for (const last of [40, 60, 80, 100, 103]) {
    await more.click();
    await expect(
      page.getByText(`Weekly audit run ${last}`, { exact: true }),
    ).toBeVisible();
  }
  await expect(more).toHaveCount(0);
  expect([...new Set(historyRequests)]).toEqual([0, 20, 40, 60, 80, 100]);

  if (testInfo.project.name === "narrow") {
    await page.getByRole("button", { name: "Back to schedules" }).click();
  }
  await page.getByRole("button", { name: /^Monthly audit/ }).click();
  await expect(
    page.getByText("Monthly audit run 20", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Weekly audit run 103", { exact: true }),
  ).toHaveCount(0);
  await more.click();
  await expect(
    page.getByText("Monthly audit run 22", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("This schedule was not found.")).toBeVisible();
  await page.getByRole("button", { name: "Back to schedules" }).click();
  await page.getByRole("button", { name: /^Weekly audit/ }).click();
  await expect(
    page.getByText("Weekly audit run 1", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Monthly audit run 22", { exact: true }),
  ).toHaveCount(0);
});

test("a missing schedule link never loads another schedule's history", async ({
  page,
}) => {
  await mockSchedules(page);
  const pendingList = Promise.withResolvers<void>();
  let listUnavailable = true;
  const detailRequests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith(`/api/workspaces/${workspaceId}/schedules/`))
      detailRequests.push(path);
  });
  await page.route(
    `**/api/workspaces/${workspaceId}/schedules`,
    async (route) => {
      await pendingList.promise;
      if (listUnavailable) {
        return route.fulfill({
          status: 503,
          json: { error: { message: "Schedule list is unavailable." } },
        });
      }
      return route.fallback();
    },
  );
  const missingId = "66666666-6666-4666-8666-666666666666";
  await page.goto(`/acme/schedules?scheduleId=${missingId}&runId=${runId}`);
  const missing = page.getByText("This schedule was not found.");
  await expect(
    page.getByRole("status", { name: "Loading schedules" }),
  ).toBeVisible();
  await expect(missing).toHaveCount(0);
  pendingList.resolve();
  await expect(page.getByText("Could not load schedules")).toBeVisible();
  await expect(missing).toHaveCount(0);
  listUnavailable = false;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(missing).toBeVisible();
  await expect(page.getByRole("heading", { name: "Run history" })).toHaveCount(
    0,
  );
  expect(detailRequests).toEqual([]);
  await page.getByRole("button", { name: "Back to schedules" }).click();
  await expect(page).toHaveURL(/\/acme\/schedules$/);
  await expect(page.getByText("Weekly audit").first()).toBeVisible();
});
