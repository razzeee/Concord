import { expect, test } from "@playwright/test";

test("Overview review links keep the selected primary repository after replacement", async ({
  page,
  context,
}) => {
  const workspaceId = "625d32a1-88c4-4004-ba31-9fc5cfc57149";
  const connectionId = "22222222-2222-4222-8222-222222222222";
  const base = `/api/workspaces/${workspaceId}`;
  let sourceGeneration = 3;
  const originalUrl = "https://forge.example/team/original/pulls/7";
  await page.route("**/api/**", async (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname === `${base}/pull-requests`) {
      if (
        searchParams.has("connectionId") &&
        (searchParams.get("connectionId") !== connectionId ||
          Number(searchParams.get("sourceGeneration")) !== sourceGeneration)
      )
        return route.fulfill({
          status: 409,
          json: {
            error: {
              code: "repository_changed",
              message:
                "The repository connection changed. Select the repository again.",
            },
          },
        });
      const repo = sourceGeneration === 3 ? "original" : "replacement";
      const repositoryUrl = `https://forge.example/team/${repo}`;
      return route.fulfill({
        json: {
          connectionId,
          sourceGeneration,
          provider: "forgejo",
          repositoryKind: "primary_application",
          repositoryFullName: `team/${repo}`,
          repositoryUrl,
          pullRequests: [
            {
              number: 7,
              title: `Review ${repo}`,
              state: "open",
              url: `${repositoryUrl}/pulls/7`,
              headRef: "feature",
              baseRef: "main",
              body: "",
            },
          ],
        },
      });
    }
    const responses: Record<string, unknown> = {
      "/api/session": {
        user: { name: "Reviewer", email: "reviewer@example.test" },
      },
      "/api/workspaces": [
        {
          id: workspaceId,
          slug: "billing",
          name: "Billing",
          roles: ["engineer"],
          capabilities: ["core", "delivery"],
          actions: ["workspace.view", "reviews.manage"],
        },
      ],
      [`${base}/artifacts`]: { artifacts: [] },
      [`${base}/penpot/sources`]: { sources: [] },
      [`${base}/analysis-sessions`]: { sessions: [] },
      [`${base}/pull-requests/7/diff`]: { changedFiles: [], diff: "" },
    };
    return route.fulfill({ json: responses[pathname] ?? [] });
  });

  await page.goto("/billing");
  await context.route(originalUrl, (route) =>
    route.fulfill({ body: "Original PR" }),
  );
  const [forge] = await Promise.all([
    page.waitForEvent("popup"),
    page.getByRole("link", { name: "Open in Forgejo" }).click(),
  ]);
  await expect(forge).toHaveURL(originalUrl);
  await forge.close();

  await page.getByRole("link", { name: "#7 Review original" }).click();
  await expect(page.locator("#delivery-pr-7")).toContainText(
    "#7 Review original",
  );
  const originalReview = page.url();
  expect(
    Object.fromEntries(new URL(originalReview).searchParams),
  ).toMatchObject({
    pr: "7",
    prUrl: originalUrl,
    connectionId,
    sourceGeneration: "3",
  });

  sourceGeneration++;
  await page.goto("/billing");
  await page.getByRole("link", { name: "#7 Review replacement" }).click();
  await expect(page.locator("#delivery-pr-7")).toContainText(
    "#7 Review replacement",
  );
  await page.goto(originalReview);
  await expect(
    page.getByText(
      "The repository connection changed. Select the repository again.",
    ),
  ).toBeVisible();
  await expect(page.locator("#delivery-pr-7")).toHaveCount(0);
  const queueUrl = await page
    .getByRole("link", { name: "Back to recent pull requests" })
    .getAttribute("href");
  expect(
    new URL(queueUrl!, originalReview).searchParams.get("repositoryKind"),
  ).toBeNull();
  const selector = page.getByRole("combobox", {
    name: "Repository under review",
  });
  await expect(selector).toHaveValue("");
  await selector.selectOption("primary_application");
  await expect(
    page.getByRole("link", { name: /Review replacement/ }),
  ).toBeVisible();
  expect(new URL(page.url()).searchParams.has("sourceGeneration")).toBe(false);
});
