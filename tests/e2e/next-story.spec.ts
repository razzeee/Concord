import { expect, test } from "@playwright/test";

test("choose a goal across story filters and inspect its prerequisites", async ({
  page,
}) => {
  const id = "11111111-2222-4333-8444-555555555555";
  const base = `/api/workspaces/${id}`;
  const revision = "a".repeat(40);
  const stories = [
    ["upgrade", "Upgrade a private installation without opening registration"],
    ["signup", "Open and close public registration deliberately"],
    ["review", "Copy the reviewed revision"],
  ].map(([key, title]) => ({
    id: key,
    artifactId: `indexed-${key}`,
    path: `context/product/stories/${key}.md`,
    title,
    type: "story",
    status: "proposed",
    authoritative: true,
    capabilities: ["product"],
    owners: [],
    properties: {},
    markdown:
      key === "upgrade"
        ? "## Description\nOperators can upgrade without changing who can join their installation.\n\n## Acceptance criteria\nExisting users can sign in. Anonymous visitors cannot register."
        : "",
    relationships:
      key === "signup"
        ? [
            {
              type: "depends-on",
              target: "upgrade.md",
              resolvedTargetArtifactId: "indexed-upgrade",
            },
          ]
        : [],
    links: [],
    errors: [],
  }));
  await page.route("/api/**", (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    const responses: Record<string, unknown> = {
      "/api/session": {
        user: { id, name: "Sam Lee", email: "sam@example.com" },
      },
      "/api/account/theme": { themePreference: "system" },
      "/api/workspaces": [
        {
          id,
          slug: "atlas",
          name: "Atlas",
          actions: ["workspace.view", "product.use"],
          roles: ["product_owner"],
          capabilities: ["core", "product"],
          archivedAt: null,
        },
      ],
      [`${base}/repositories`]: [{ kind: "context", revision }],
      [`${base}/pull-requests`]: {
        repositoryFullName: "team/app",
        pullRequests: [],
      },
      [`${base}/stories/drafts`]: { drafts: [] },
      [`${base}/drafts`]: { drafts: [] },
      [`${base}/artifacts`]: {
        indexedRevision: revision,
        sourceStatus: "current",
        indexStatus: "current",
        artifacts:
          searchParams.get("type") === "feature"
            ? []
            : searchParams.has("q")
              ? stories.slice(1, 2)
              : stories,
      },
    };
    return route.fulfill({ json: responses[pathname] ?? [] });
  });
  await page.goto("/atlas/product?q=registration");
  await page.getByRole("tab", { name: "What's next?" }).click();
  const suggestion = page.getByRole("heading", {
    level: 2,
    name: /Upgrade a private/,
  });
  await expect(suggestion).toBeVisible();
  await page.getByRole("radio", { name: /Copy the reviewed revision/ }).check();
  await expect(
    page.getByRole("heading", { name: "Copy the reviewed revision" }),
  ).toBeVisible();
  await page.getByRole("radio", { name: /Upgrade a private/ }).check();
  await expect(suggestion).toBeVisible();
  await page.getByLabel("Goal", { exact: true }).selectOption("signup");
  await page.reload();
  await expect(page.getByLabel("Goal", { exact: true })).toHaveValue("signup");
  await expect(suggestion.getByRole("link")).toHaveAttribute(
    "href",
    /upgrade.md.*goal=signup/,
  );
  await page.getByText("Acceptance criteria", { exact: true }).click();
  await expect(page.getByText(/Existing users can sign in/)).toBeVisible();
  await page.getByText("Dependencies", { exact: true }).click();
  await expect(page.getByText(/Before Open and close/)).toBeVisible();
  const signup = page.getByRole("heading", { name: /Open and close public/ });
  await page
    .getByRole("button", { name: "Count as delivered for this view" })
    .click();
  await expect(signup).toBeVisible();
  await page.getByRole("button", { name: /Undo delivery/ }).click();
  await expect(suggestion).toBeVisible();
  const pr = {
    number: 42,
    url: "https://forge.example/team/app/pulls/42",
    storyPath: stories[0]!.path,
    storyRevision: revision,
    state: "open",
  };
  await page.route(`${base}/pull-requests**`, (route) =>
    route.fulfill({
      json: { repositoryFullName: "team/app", pullRequests: [pr] },
    }),
  );
  await page.reload();
  await expect(page.getByRole("link", { name: "Open PR #42" })).toHaveAttribute(
    "href",
    pr.url,
  );
  await expect(suggestion).toHaveCount(0);
  await expect(signup).toHaveCount(0);
  pr.state = "merged";
  await page.reload();
  await expect(signup).toBeVisible();
  await expect(page.getByRole("link", { name: "Merged PR #42" })).toBeVisible();
  pr.storyRevision = "b".repeat(40);
  await page.reload();
  await expect(suggestion).toBeVisible();
  await page.getByLabel("Goal", { exact: true }).selectOption("review");
  await expect(
    page.getByRole("heading", { name: "Copy the reviewed revision" }),
  ).toBeVisible();
  await page.getByRole("tab", { name: /^Stories/ }).click();
  await expect(page.getByLabel("Sort stories")).toBeVisible();
  await expect(page).toHaveURL(/product\?q=registration$/);
});
