import { expect, test } from "@playwright/test";

test("switches between workspace and personal provider usage", async ({
  page,
}) => {
  const id = "2ec2e12b-826b-4eb8-a51b-49912c035be1";
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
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
          role: "admin",
          actions: ["workspace.setup", "workspace.view", "engineering.use"],
          capabilities: ["core"],
        },
      ],
      [`/api/workspaces/${id}/analysis-sessions/${id}`]: {
        session: {
          id,
          origin: { kind: "task", taskId: "task" },
          instruction: "Review changes",
          status: "completed",
          sources: [],
          attemptCount: 1,
          executionProvenance: { provider: "local", model: "model" },
        },
        findings: [],
        events: [],
        commands: [],
      },
    };
    return route.fulfill({ json: responses[url.pathname] ?? [] });
  });
  await page.goto(`/workspaces/${id}/agents`);
  await page.getByRole("tab", { name: "Usage", exact: true }).click();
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
  await usage.getByRole("link", { name: "Analysis session" }).click();
  await page.getByRole("tab", { name: "Usage", exact: true }).click();
  await expect(
    usage.getByRole("heading", { name: "Session usage" }),
  ).toBeVisible();
  await expect(usage.getByText("Not reported", { exact: true })).toHaveCount(1);
});
