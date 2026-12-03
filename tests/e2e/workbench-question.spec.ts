import { expect, test } from "@playwright/test";

for (const theme of ["light", "dark"] as const) test(`answer and dismiss questions in the ${theme} Workbench`, async ({ page }) => {
  await page.emulateMedia({ colorScheme: theme });
  const workspaceId = "7a2be443-babb-4f19-ad45-8d2d18713034";
  const thread = { id: "04fbd4a1-9fd9-46e1-a763-9199692081d7", title: "Review tax rounding", status: "active",
    branch: "rounding", baseBranch: "main", updatedAt: new Date().toISOString() };
  const root = `/api/workspaces/${workspaceId}/workbench/threads`;
  const questions = [
    { id: "round", header: "Rounding", question: "Which rule?", options: [{ label: "Round up" }, { label: "Nearest", value: "nearest" }] },
    { id: "apply", header: "Scope", question: "Apply to which items?", allowCustomAnswer: true, multiSelect: true, options: [{ label: "Food" }, { label: "Books" }] },
  ];
  let task = 1;
  const responses: unknown[] = [];
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === `${root}/${thread.id}/questions/${task}/respond`) {
      responses.push(route.request().postDataJSON());
      task++;
      return route.fulfill({ json: { responded: true } });
    }
    if (path.endsWith("/stream")) return route.fulfill({ status: 204 });
    const fixtures: Record<string, unknown> = {
      "/api/account/theme": { themePreference: "system" },
      "/api/session": { user: { id: "engineer", name: "Engineer", email: "eng@example.com", themePreference: "system" } },
      "/api/workspaces": [{ id: workspaceId, name: "Billing", role: "engineer", actions: ["engineering.use"], capabilities: ["core"] }],
      [`/api/workspaces/${workspaceId}/artifacts`]: { artifacts: [] },
      [`/api/workspaces/${workspaceId}/agents/models`]: [],
      [`/api/workspaces/${workspaceId}/rev-engine/reviews`]: [],
      [root]: [thread],
      [`${root}/${thread.id}`]: { thread, diff: { changedFiles: [], diff: "" }, commands: [
        { id: "receipt", status: "waiting_for_approval", requestedByUserId: "engineer", decision: { expiresAt: null }, review: null, request: { analysisSessionId: "session", command: { workingDirectory: ".", executable: "git", arguments: ["diff"] } } },
      ], view: {
        busy: task < 3, items: [], activeTools: [], streamingText: "", queuedInputs: 0,
        pendingQuestions: task < 3 ? [{ taskId: String(task), createdAt: thread.updatedAt, questions }] : [],
      } },
    };
    return route.fulfill({ json: fixtures[path] ?? { sessions: [] } });
  });
  await page.goto(`/workspaces/${workspaceId}/workbench?thread=${thread.id}`);
  const dock = page.getByRole("region", { name: "Pending question" });
  await expect(dock).toBeVisible();
  await expect(page.locator('[data-slot="composer-approval-banner"]')).toBeVisible();
  await page.reload();
  await dock.getByRole("button", { name: "Hide question" }).click();
  await expect(dock.getByRole("radio")).toHaveCount(0);
  await dock.getByRole("button", { name: "Show question" }).click();
  await page.keyboard.press("2");
  await expect(dock).toContainText("2/2");
  await dock.getByRole("checkbox", { name: /Food/ }).check();
  const custom = dock.getByRole("textbox", { name: "Custom answer" });
  const option = await dock.getByRole("checkbox", { name: /Books/ }).boundingBox();
  expect((await custom.boundingBox())!.y).toBeGreaterThan(option!.y + option!.height);
  await custom.fill("Group ");
  await custom.press("End");
  await custom.press("2");
  await expect(dock.getByRole("checkbox", { name: /Books/ })).not.toBeChecked();
  await custom.press("Enter");
  await expect(dock).toContainText("Which rule?");
  expect(responses).toEqual([{ kind: "answered", answers: [
    { id: "round", values: ["nearest"] }, { id: "apply", values: ["Food"], custom: "Group 2" },
  ] }]);
  await dock.getByRole("button", { name: "Dismiss" }).click();
  await expect(dock).toHaveCount(0);
  expect(responses[1]).toEqual({ kind: "dismissed" });
  await expect(page.getByPlaceholder(/Resolve this approval request/)).toBeVisible();
});
