import { expect, test } from "@playwright/test";

test("Delivery opens a pull request from the queue and shows CI for its current head", async ({
  page,
}) => {
  const workspaceId = "625d32a1-88c4-4004-ba31-9fc5cfc57149";
  const base = `/api/workspaces/${workspaceId}`;
  const first = "a".repeat(40);
  let head = first;
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const { pathname: path, searchParams } = new URL(route.request().url());
      if (path === `${base}/code-reviews/run`) {
        return route.fulfill({
          status: 409,
          json: {
            error: {
              code: "review_context_not_indexed",
              message: "Index the original context revision.",
              requestId: workspaceId,
            },
          },
        });
      }
      const responses: Record<string, unknown> = {
        "/api/session": {
          user: { name: "Engineer", email: "eng@example.com" },
        },
        "/api/workspaces": [
          {
            id: workspaceId,
            name: "Delivery test",
            slug: "delivery-test",
            roles: ["engineer"],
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
          connectionId: workspaceId,
          sourceGeneration: 1,
          provider: "forgejo",
          repositoryFullName: "team/app",
          repositoryUrl: "https://forge.example/team/app",
          pullRequests:
            searchParams.get("include") !== "8"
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
                  {
                    number: 9,
                    title: "Export invoices",
                    state: "open",
                    headRef: "invoices",
                    baseRef: "main",
                    headSha: head,
                    url: "https://forge.example/team/app/pulls/9",
                  },
                ]
              : [],
          delivery: { unavailable: false },
        },
        [`${base}/artifacts`]: {
          artifacts: [{ path: "refunds.md", title: "Refunds" }],
        },
        [`${base}/pull-requests/7/diff`]: { changedFiles: [], diff: "" },
        [`${base}/pull-requests/9/diff`]: { changedFiles: [], diff: "" },
      };
      return route.fulfill({ json: responses[path] ?? [] });
    },
  );
  await page.goto("/delivery-test/delivery");
  const row = page.getByRole("link", { name: /Handle refunds/ });
  await expect(row).toContainText("CI: Passed");
  await expect(page.getByRole("button", { name: "Review PR" })).toHaveCount(0);
  await row.press("Enter");
  await expect(page.locator("#delivery-pr-7")).toContainText("CI: Passed");
  await expect(
    page.getByRole("button", { name: "Model: gpt-6.2-sol-us" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Repository actions" }).click();
  await expect(
    page.getByRole("menuitem", { name: "Open workbench" }),
  ).toHaveAttribute("href", "/delivery-test/workbench");
  await expect(
    page.getByRole("menuitem", { name: "Open all pull requests in Forgejo" }),
  ).toHaveAttribute("href", /team\/app\/pulls/);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Review PR", exact: true }).click();
  const reviewFailure = page
    .getByRole("alert")
    .filter({ hasText: "Code review failed" });
  await expect(
    reviewFailure.getByRole("button", {
      name: "Retry with original revisions",
    }),
  ).toBeVisible();
  await page
    .getByRole("link", { name: "Back to recent pull requests" })
    .click();
  await expect(row).toBeVisible();
  await expect(reviewFailure).toHaveCount(0);
  await page.getByRole("link", { name: /Export invoices/ }).click();
  await expect(page.locator("#delivery-pr-9")).toBeVisible();
  await expect(reviewFailure).toHaveCount(0);
  await page.goBack();
  await page.goBack();
  await expect(page.getByText("Linked issues", { exact: true })).toHaveCount(0);
  head = "b".repeat(40);
  await page.reload();
  await expect(page.locator("#delivery-pr-7")).toContainText(
    "CI: No status reported",
  );
  await page.goto("/delivery-test/delivery?pr=8");
  await expect(page.getByText("Pull request #8 is unavailable.")).toBeVisible();
});
