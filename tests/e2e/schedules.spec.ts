import { expect, test } from "@playwright/test";

const workspaceId = "7a2be443-babb-4f19-ad45-8d2d18713034";
const botId = "11111111-1111-4111-8111-111111111111";
const personalAgentId = "22222222-2222-4222-8222-222222222222";
const scheduleId = "33333333-3333-4333-8333-333333333333";
const runId = "44444444-4444-4444-8444-444444444444";
const threadId = "55555555-5555-4555-8555-555555555555";

test("shows actionable empty state linking to Sources when no primary repo is connected", async ({
  page,
}) => {
  await page.route("**/api/**", async (route) => {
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
            role: "product_owner",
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
  const isNarrow = testInfo.project.name === "narrow";
  const nowIso = new Date().toISOString();

  let schedules: Array<Record<string, unknown>> = [];
  let runs: Array<Record<string, unknown>> = [];
  let questionAnswered = false;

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

  await page.route("**/api/**", async (route) => {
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
            role: "product_owner",
            actions: ["workspace.view", "product.use", "schedules.manage"],
            capabilities: ["core", "product"],
          },
        ],
      });
    }
    if (path === `/api/workspaces/${workspaceId}/repositories`) {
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
          hasPrimaryApplicationRepository: true,
          primaryDefaultBranch: "main",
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
      return route.fulfill({
        json: {
          schedule: schedules[0],
          nextRuns: [
            "2026-12-05T02:00:00.000Z",
            "2026-12-06T02:00:00.000Z",
            "2026-12-07T02:00:00.000Z",
          ],
          runs,
          totalRuns: runs.length,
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
      runs = [waitingRun];
      schedules = [
        buildSchedule("Nightly cleanup", "Run nightly cleanup", true),
      ];
      return route.fulfill({
        status: 201,
        json: { run: waitingRun, threadId },
      });
    }
    if (path === `/api/workspaces/${workspaceId}/workbench/threads`) {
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
      path === `/api/workspaces/${workspaceId}/workbench/threads/${threadId}`
    ) {
      return route.fulfill({
        json: {
          thread: {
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
          view: {
            busy: questionAnswered,
            items: [],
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

  const botSelect = page.getByLabel("Workspace bot profile");
  await expect(botSelect).toContainText("Maintainer Bot");
  await expect(botSelect).not.toContainText("Private Personal Agent");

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
  await page.getByRole("button", { name: "Run now" }).click();

  const answerLink = page.getByRole("link", { name: "Answer in Workbench" });
  await expect(answerLink).toHaveAttribute("href", "/acme/workbench/7");

  if (!isNarrow) {
    await expect(page.getByLabel("1 schedules need attention")).toBeVisible();
  }

  await answerLink.click();
  const scheduledFilter = page.getByRole("button", {
    name: "Scheduled",
    exact: true,
  });
  await expect(scheduledFilter).toBeVisible();
  await scheduledFilter.click();
  await expect(scheduledFilter).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("link", { name: /Scheduled: Nightly cleanup/ }),
  ).toBeVisible();

  const questionRegion = page.getByRole("region", { name: "Pending question" });
  await expect(questionRegion).toBeVisible();
  await questionRegion.getByRole("radio", { name: /Yes/ }).click();
  await expect(questionRegion).toBeHidden();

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
  await expect(page.getByRole("option", { name: "Schedules" })).toBeVisible();
  await expect(
    page.getByRole("option", { name: "New schedule" }),
  ).toBeVisible();
});

test("renders Schedules in read-only mode for workspace viewers", async ({
  page,
}) => {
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

  await page.route("**/api/**", async (route) => {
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
            role: "viewer",
            actions: ["workspace.view"],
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

  await page.goto(`/acme/schedules`);
  await expect(page.getByText("Weekly audit").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "New schedule" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("button", { name: "Run now" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Pause" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Delete" })).toHaveCount(0);
});
