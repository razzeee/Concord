import { expect, test } from "@playwright/test";

test("Delivery aligns header actions and shows CI for the current PR head", async ({
  page,
}, testInfo) => {
  const workspaceId = "625d32a1-88c4-4004-ba31-9fc5cfc57149";
  const base = `/api/workspaces/${workspaceId}`;
  const first = "a".repeat(40);
  let head = first;
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const { pathname: path, searchParams } = new URL(route.request().url());
      const responses: Record<string, unknown> = {
        "/api/session": {
          user: { name: "Engineer", email: "eng@example.com" },
        },
        "/api/workspaces": [
          {
            id: workspaceId,
            slug: "delivery-test",
            name: "Delivery test",
            slug: "delivery-test",
            role: "engineer",
            capabilities: ["core", "delivery"],
            actions: ["workspace.view", "delivery.use"],
          },
        ],
        [`${base}/agents/models`]: [
          {
            agentId: "test-agent",
            name: "Test provider",
            provider: "openai",
            defaultModel: "gpt-6.2-sol-us",
            models: [{ id: "gpt-6.2-sol-us", name: "gpt-6.2-sol-us" }],
          },
        ],
        [`${base}/pull-requests`]: {
          provider: "forgejo",
          repositoryFullName: "team/app",
          repositoryUrl: "https://forge.example/team/app",
          pullRequests:
            searchParams.get("include") === "7"
              ? [
                  {
                    number: 7,
                    title: "Handle refunds",
                    state: "open",
                    headRef: "refunds",
                    baseRef: "main",
                    body: "refunds.md",
                    headSha: head,
                    url: "https://forge.example/team/app/pulls/7",
                    commitStatus: head === first ? "success" : "none",
                  },
                ]
              : [],
          delivery: { unavailable: false },
        },
        [`${base}/artifacts`]: {
          artifacts: [{ path: "refunds.md", title: "Refunds" }],
        },
        [`${base}/pull-requests/7/diff`]: { changedFiles: [], diff: "" },
      };
      return route.fulfill({ json: responses[path] ?? [] });
    },
  );
  await page.goto("/delivery-test/delivery?pr=7");
  await expect(page.locator("#delivery-pr-7")).toContainText("CI: Passed");
  const header = page
    .locator('[data-slot="card-header"]')
    .filter({ hasText: "Pull requests & reviews" });
  const actions = [
    header.getByRole("button", { name: "Model: gpt-6.2-sol-us" }),
    header.getByRole("link", { name: "Open workbench" }),
    header.getByRole("link", { name: "Open pull requests" }),
  ];
  for (const action of actions) await expect(action).toBeVisible();
  const headerBox = (await header.boundingBox())!;
  const boxes = await Promise.all(
    actions.map(async (action) => (await action.boundingBox())!),
  );
  for (const box of boxes) {
    expect(box.height).toBe(boxes[0]!.height);
    expect(box.x).toBeGreaterThanOrEqual(headerBox.x);
    expect(box.x + box.width).toBeLessThanOrEqual(
      headerBox.x + headerBox.width,
    );
    if (testInfo.project.name === "desktop") expect(box.y).toBe(boxes[0]!.y);
  }
  await expect(page.getByText("Linked issues", { exact: true })).toHaveCount(0);
  head = "b".repeat(40);
  await page.reload();
  await expect(page.locator("#delivery-pr-7")).toContainText(
    "CI: No status reported",
  );
  await page.goto("/delivery-test/delivery?pr=8");
  await expect(page.getByText("Pull request #8 is unavailable.")).toBeVisible();
});
