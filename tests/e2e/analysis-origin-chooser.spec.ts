import { expect, test } from "@playwright/test";

test("analysis form supports optional task reference and searchable artifact chooser", async ({
  page,
}) => {
  const workspaceId = "625d32a1-88c4-4004-ba31-9fc5cfc57149";
  const sessionId = "9a0d1c58-f0b6-4fd2-9e6a-5a99c5e7b241";
  const submitted: unknown[] = [];

  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (
        path === `/api/workspaces/${workspaceId}/analysis-sessions` &&
        route.request().method() === "POST"
      ) {
        submitted.push(route.request().postDataJSON());
        return route.fulfill({
          status: 202,
          json: { session: { id: sessionId } },
        });
      }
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
            role: "engineer",
            actions: ["workspace.view", "engineering.use"],
            capabilities: ["core", "product"],
          },
        ],
        [`/api/workspaces/${workspaceId}/analysis-sessions`]: { sessions: [] },
        [`/api/workspaces/${workspaceId}/analysis-sessions/${sessionId}`]: {
          session: {
            id: sessionId,
            origin: { kind: "task", taskId: "task-check-payment-retries" },
            instruction: "Check payment retries",
            status: "completed",
            sources: [],
            attemptCount: 1,
            executionProvenance: {
              agent: "deterministic",
              adapter: "deterministic",
              provider: "local",
              model: "demo",
            },
          },
          findings: [],
          events: [],
          commands: [],
        },
        [`/api/workspaces/${workspaceId}/agents`]: [],
        [`/api/workspaces/${workspaceId}/artifacts`]: {
          artifacts: [
            {
              id: "story-show-rubix",
              artifactId: "11111111-1111-4111-8111-111111111111",
              path: "context/product/stories/rubix.md",
              title: "Show rubix cube",
              type: "story",
              status: "active",
              owners: [],
              capabilities: ["product"],
              properties: {},
              markdown: "",
              links: [],
              relationships: [],
              errors: [],
              authoritative: true,
            },
          ],
        },
      };
      return route.fulfill({ json: responses[path] ?? [] });
    },
  );

  await page.goto(`/workspaces/${workspaceId}/sessions`);

  // 1. Optional task reference: submit with only an instruction
  await expect(page.getByLabel("Task reference")).toBeVisible();
  await page.getByLabel("Instruction").fill("Check payment retries");
  await page.getByRole("button", { name: "Start analysis" }).click();
  await expect(page).toHaveURL(new RegExp(`/sessions/${sessionId}$`));
  expect(submitted[0]).toMatchObject({
    origin: { kind: "task", taskId: "task-check-payment-retries" },
    instruction: "Check payment retries",
  });

  // 2. Artifact chooser: switch to Artifact and pick from indexed artifacts
  await page.goto(`/workspaces/${workspaceId}/sessions`);
  await page.getByLabel("Origin type").selectOption("artifact");
  await page.getByLabel("Instruction").fill("Validate feasibility");
  await page.getByRole("button", { name: "Start analysis" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Choose an indexed artifact",
  );

  await page.getByLabel("Artifact").click();
  await page.getByRole("option", { name: /Show rubix cube/ }).click();
  await page.getByRole("button", { name: "Start analysis" }).click();
  await expect(page).toHaveURL(new RegExp(`/sessions/${sessionId}$`));
  expect(submitted[1]).toMatchObject({
    origin: { kind: "artifact", artifactId: "story-show-rubix" },
    instruction: "Validate feasibility",
  });
});
