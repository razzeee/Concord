import { expect, test } from "@playwright/test";

test("Delivery opens a pull request from the queue and shows CI for its current head", async ({
  page,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 360, height: 740 });
  const workspaceId = "625d32a1-88c4-4004-ba31-9fc5cfc57149";
  const base = `/api/workspaces/${workspaceId}`;
  const first = "a".repeat(40);
  let head = first;
  const file = "src/refund.ts";
  const changedFiles = [
    { status: "M", path: file, additions: 2, deletions: 2 },
  ];
  const diff = `diff --git a/${file} b/${file}
--- a/${file}
+++ b/${file}
@@ -1,3 +1,3 @@
-export function refund(amount: number){
-  return amount;
+export function refund(amount: number) {
+  return Math.max(0, amount);
 }
`;
  let preferences = {
    layout: "unified",
    ignoreWhitespace: false,
    minimizeComments: false,
    compact: false,
    wrap: false,
  };
  const seen = new Map<string, Set<string>>();
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const { pathname: path, searchParams } = new URL(route.request().url());
      const request = route.request();
      if (path === "/api/account/diff-preferences") {
        if (request.method() === "PATCH")
          preferences = { ...preferences, ...request.postDataJSON() };
        return route.fulfill({ json: preferences });
      }
      if (path.startsWith("/api/account/diff-seen/")) {
        const files = seen.get(path) ?? new Set<string>();
        if (request.method() === "PUT") {
          const change = request.postDataJSON();
          if (change.seen) files.add(change.path);
          else files.delete(change.path);
          seen.set(path, files);
          return route.fulfill({ json: change });
        }
        return route.fulfill({ json: [...files] });
      }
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
        [`${base}/pull-requests/7/diff`]: {
          changedFiles,
          diff,
          comparisonKey: head.padEnd(64, "7"),
        },
        [`${base}/pull-requests/9/diff`]: {
          changedFiles,
          diff,
          comparisonKey: head.padEnd(64, "9"),
        },
      };
      return route.fulfill({ json: responses[path] ?? [] });
    },
  );
  await page.goto("/delivery-test/delivery");
  const row = page.getByRole("link", { name: /Handle refunds/ });
  await expect(row).toContainText("CI: Passed");
  await expect(
    page.getByRole("button", { name: "Review with AI" }),
  ).toHaveCount(0);
  await row.press("Enter");
  await expect(page.locator("#delivery-pr-7")).toContainText("CI: Passed");
  const fileSeen = page.getByRole("button", { name: `Seen: ${file}` });
  const settings = page.getByRole("button", { name: "Diff settings" });
  const code = page.locator("diffs-container pre[data-diff-type]");
  await expect(code).toHaveAttribute("data-diff-type", "single");
  if (isMobile) {
    await expect(code).toBeInViewport({ ratio: 1 });
    const repository = page.getByLabel("Repository under review");
    const actions = page.getByRole("button", { name: "Repository actions" });
    expect((await actions.boundingBox())?.y).toBe(
      (await repository.boundingBox())?.y,
    );
    await actions.press("Enter");
    await expect(
      page.getByRole("menuitem", { name: "Open Workbench" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(actions).toBeFocused();
  }
  await settings.click();
  await page.getByRole("menuitemradio", { name: "Split", exact: true }).click();
  await expect(code).toHaveAttribute("data-diff-type", "split");
  const firstLine = page.locator(
    'diffs-container [data-line="1"][data-line-type="change-deletion"]',
  );
  await expect(firstLine.first()).toBeVisible();
  await page
    .getByRole("menuitemradio", { name: "Ignore whitespace", exact: true })
    .click();
  await expect(firstLine).toHaveCount(0);
  await expect(
    page
      .locator(
        'diffs-container [data-line="2"][data-line-type="change-deletion"]',
      )
      .first(),
  ).toBeVisible();
  await page
    .getByRole("menuitemcheckbox", { name: "Compact line height" })
    .click();
  await expect(code).toHaveCSS("line-height", "16px");
  await page.keyboard.press("Escape");
  await expect(fileSeen).toHaveAttribute("aria-pressed", "false");
  await fileSeen.click();
  await expect(fileSeen).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Files 1/1 seen" }).click();
  await page.getByRole("button", { name: /^refund\.ts/ }).click();
  await expect(
    page.getByRole("button", { name: "All files", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "All files", exact: true }).click();
  await page.reload();
  await expect(fileSeen).toHaveAttribute("aria-pressed", "true");
  await expect(code).toHaveAttribute("data-diff-type", "split");
  await expect(
    page.getByRole("button", { name: "Model: gpt-6.2-sol-us" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Repository actions" }).click();
  await expect(
    page.getByRole("menuitem", { name: "Open Workbench" }),
  ).toHaveAttribute("href", "/delivery-test/workbench");
  await expect(
    page.getByRole("menuitem", { name: "Open all pull requests in Forgejo" }),
  ).toHaveAttribute("href", /team\/app\/pulls/);
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Review with AI", exact: true })
    .click();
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
  await expect(fileSeen).toHaveAttribute("aria-pressed", "false");
  await expect(code).toHaveAttribute("data-diff-type", "split");
  await expect(reviewFailure).toHaveCount(0);
  await page.goBack();
  await page.goBack();
  await expect(page.getByText("Linked issues", { exact: true })).toHaveCount(0);
  head = "b".repeat(40);
  await page.reload();
  await expect(page.locator("#delivery-pr-7")).toContainText(
    "CI: No status reported",
  );
  await expect(fileSeen).toHaveAttribute("aria-pressed", "false");
  head = first;
  await page.reload();
  await expect(fileSeen).toHaveAttribute("aria-pressed", "true");
  await fileSeen.click();
  await expect(fileSeen).toHaveAttribute("aria-pressed", "false");
  await page.goto("/delivery-test/delivery?pr=8");
  await expect(page.getByText("Pull request #8 is unavailable.")).toBeVisible();
});
