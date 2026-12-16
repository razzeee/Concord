import { expect, test } from "@playwright/test";

test("switches between workspace and personal provider usage", async ({
  page,
}) => {
  const id = "2ec2e12b-826b-4eb8-a51b-49912c035be1";
  let transcriptWorkspace = "792a7b3b-b57a-457e-9ab8-bde213de7130";
  let upstreamRequests = 0;
  await page.route("**/agentsview/", (route) => {
    upstreamRequests++;
    return route.fulfill({
      contentType: "text/html",
      body: "<p>Transcript workspace</p>",
    });
  });
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/agentsview/access")
      return route.fulfill({ json: { workspaceId: transcriptWorkspace } });
    if (url.pathname.endsWith("/events"))
      return route.fulfill({ contentType: "text/event-stream", body: "" });
    if (url.pathname.endsWith("/ai-usage") || url.pathname.endsWith("/usage")) {
      const personal = url.searchParams.get("scope") === "user_agent";
      const totals = {
        calls: 1,
        inputTokens: 12,
        outputTokens: 3,
        costUsd: personal ? 0 : null,
        missingInput: 0,
        missingOutput: 0,
        missingCost: personal ? 0 : 1,
      };
      return route.fulfill({
        json: {
          totals,
          runs: [
            {
              ...totals,
              kind: "analysis",
              runId: id,
              lastCallAt: "2026-01-01T10:00:00Z",
              models: ["local/model"],
            },
            {
              ...totals,
              kind: "workbench",
              costUsd: 0.02,
              missingCost: 0,
              runId: "workbench-run",
              lastCallAt: "2026-01-01T09:00:00Z",
              models: ["local/other"],
            },
            ...[4, 12, 8].map((calls, index) => ({
              ...totals,
              calls,
              kind: "workbench",
              costUsd: 0.03,
              missingCost: 0,
              runId: `older-${index}`,
              lastCallAt: `2026-01-01T0${8 - index}:00:00Z`,
              models: ["local/other"],
            })),
          ],
        },
      });
    }
    const responses: Record<string, unknown> = {
      "/api/session": { user: { name: "Owner", email: "owner@example.test" } },
      "/api/account/theme": { themePreference: "system" },
      "/api/workspaces": [
        {
          id,
          name: "Workspace",
          slug: "workspace",
          roles: ["admin"],
          actions: ["workspace.setup", "workspace.view", "engineering.use"],
          capabilities: ["core"],
        },
      ],
    };
    return route.fulfill({ json: responses[url.pathname] ?? [] });
  });
  await page.goto("/workspace/agents");
  await page.getByRole("tab", { name: "Usage", exact: true }).click();
  const transcripts = page.getByRole("region", {
    name: "AgentsView session transcripts",
  });
  await expect(
    transcripts.getByText("Optional · Not configured"),
  ).toBeVisible();
  expect(upstreamRequests).toBe(0);
  transcriptWorkspace = id;
  await transcripts.getByRole("button", { name: "Details" }).click();
  await transcripts.getByRole("button", { name: "Check again" }).click();
  await expect(transcripts.getByRole("link", { name: "Open" })).toHaveAttribute(
    "href",
    "/agentsview/",
  );
  const usage = page.getByRole("region", { name: "AI usage" });
  await expect(usage.getByText("Not reported", { exact: true })).toHaveCount(2);
  const selector = usage.getByLabel("Agent usage scope");
  await selector.selectOption("user_agent");
  await expect(usage.getByText("$0.00", { exact: true })).toHaveCount(2);
  await selector.selectOption("workspace_bot");
  await expect(usage.getByText("Not reported", { exact: true })).toHaveCount(2);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await expect(
    usage
      .getByRole("listitem")
      .filter({ hasText: "local/model" })
      .getByText("Analysis session", { exact: true }),
  ).toBeVisible();
  await expect(
    usage.getByRole("link", { name: "Analysis session" }),
  ).toHaveCount(0);
  const filters = usage.getByRole("group", { name: "Filter runs by workflow" });
  const peak = usage.getByText("Peak: 12");
  await expect(peak).toBeVisible();
  await filters.getByRole("button", { name: "Analysis session" }).click();
  await expect(peak).toHaveCount(0);
  await expect(usage.getByTitle("workbench-run")).toHaveCount(0);
  await filters.getByRole("button", { name: "All" }).click();
  await expect(peak).toBeVisible();
  await expect(usage.getByTitle("workbench-run")).toBeVisible();
});
