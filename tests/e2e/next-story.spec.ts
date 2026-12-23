import { expect, test, type Page } from "@playwright/test";

async function setupStories(page: Page, teammate?: Page) {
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
    status: key === "upgrade" ? "approved" : "proposed",
    authoritative: true,
    capabilities: ["product"],
    owners: [],
    properties: {},
    markdown:
      key === "upgrade"
        ? "## Description\nOperators can [upgrade (issue #20)](https://forge.example/team/app/issues/20) without changing who can join their installation.\n\n## Acceptance criteria\n- Existing users can sign in.\n- Anonymous visitors **cannot register**."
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
  const members = [
    { id, name: "Sam Lee", handle: "@sam@example.com" },
    { id: "ada", name: "Ada Bell", handle: "@ada@example.com" },
  ];
  const freshness = { sourceStatus: "current", indexStatus: "current" };
  for (const client of teammate ? [page, teammate] : [page])
    await client.route("/api/**", (route) => {
      const { pathname, searchParams } = new URL(route.request().url());
      const responses: Record<string, unknown> = {
        "/api/session": {
          user: {
            ...members[client === page ? 0 : 1],
            email: client === page ? "sam@example.com" : "ada@example.com",
          },
        },
        [`${base}/member-identities`]: members,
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
          ...freshness,
          artifacts:
            searchParams.get("type") === "feature"
              ? []
              : searchParams.has("q")
                ? stories.slice(1, 2)
                : searchParams.has("storyWork")
                  ? stories
                  : stories.map((story) => ({
                      ...story,
                      delivery: undefined,
                      priority: undefined,
                    })),
        },
      };
      return route.fulfill({ json: responses[pathname] ?? [] });
    });
  return { base, revision, stories, freshness };
}

test("an open request in a secondary repository blocks starting a pending Story", async ({
  page,
}) => {
  const { stories } = await setupStories(page);
  const story = stories[0]!;
  const delivery = {
    status: "not-started",
    assignees: [] as string[],
    pending: true,
  };
  const openPr = {
    number: 77,
    url: "https://forge.example/team/secondary/pulls/77",
    provider: "forgejo",
    connectionId: "22222222-2222-4333-8444-555555555555",
    sourceGeneration: 1,
  };
  Object.assign(story, { delivery, openPr });
  await page.goto("/atlas/product");
  await page.getByRole("tab", { name: "What's next?" }).click();
  await page.getByLabel("Goal", { exact: true }).selectOption("signup");
  const suggestion = page.getByRole("heading", {
    level: 2,
    name: /Upgrade a private/,
  });
  const request = page.getByRole("link", { name: "Open PR #77" });
  await expect(request).toHaveAttribute("href", openPr.url);
  await expect(suggestion).toHaveCount(0);
  Object.assign(story, { openPr: undefined, implementationUnavailable: true });
  await page.reload();
  const verify = page.getByText("Check delivery status");
  await expect(verify).toBeVisible();
  await expect(suggestion).toHaveCount(0);
  Object.assign(story, { openPr, implementationUnavailable: undefined });
  await page.reload();
  await expect(request).toBeVisible();
  await expect(verify).toHaveCount(0);
  delivery.assignees = ["@ada@example.com"];
  await page.reload();
  await expect(request).toBeVisible();
  Object.assign(story, { openPr: undefined });
  delivery.pending = false;
  await page.reload();
  await expect(page.getByText("Assigned to @ada@example.com")).toBeVisible();
  await expect(request).toHaveCount(0);
  delivery.assignees = [];
  await page.reload();
  await expect(suggestion).toBeVisible();
});

test("choose a goal across story filters and inspect its prerequisites", async ({
  page,
}) => {
  const { base, revision, stories } = await setupStories(page);
  await page.goto("/atlas/product?q=registration");
  await page.getByRole("tab", { name: "What's next?" }).click();
  const suggestion = page.getByRole("heading", {
    level: 2,
    name: /Upgrade a private/,
  });
  await expect(suggestion).toBeVisible();
  await page.getByRole("button", { name: "upgrade (issue #20)" }).click();
  const destination = page.getByText(
    "https://forge.example/team/app/issues/20",
    { exact: true },
  );
  await expect(destination).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(destination).toBeHidden();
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
  await expect(
    page.getByRole("listitem").getByText("cannot register", { exact: true }),
  ).toBeVisible();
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

test("refresh shared Priority, assignments and reopened prerequisites for two members", async ({
  page,
  browser,
}) => {
  const ada = await browser.newPage({ viewport: page.viewportSize() });
  const { stories, revision, base, freshness } = await setupStories(page, ada);
  const upgrade = {
    status: "not-started",
    assignees: ["@ada@example.com"],
    uncertain: false,
  };
  const review = {
    status: "not-started",
    assignees: ["@sam@example.com", "@ada@example.com"],
  };
  const priority = {
    position: 2,
    version: "11111111-2222-4333-8444-555555555555",
  };
  Object.assign(stories[0]!, {
    delivery: upgrade,
    priority: { ...priority, position: 1 },
  });
  Object.assign(stories[2]!, { delivery: review, priority });
  for (const status of ["archived", "deprecated", "superseded"])
    stories.push({
      ...stories[2]!,
      status,
      id: status,
      artifactId: status,
      path: `${status}.md`,
      title: status,
    });
  for (const client of [page, ada]) {
    await client.clock.install();
    await client.goto("/atlas/product?tab=next");
    await expect(
      client.getByLabel("Goal", { exact: true }).locator("option"),
    ).toHaveCount(4);
  }
  const suggestion = (client: Page) =>
    client
      .getByRole("region", { name: "Story guidance" })
      .getByRole("heading", { level: 2 });
  await expect(suggestion(ada)).toContainText("Upgrade");
  await expect(suggestion(page)).toContainText("Copy");
  priority.position = 1;
  Object.assign(stories[0]!, { priority: { ...priority, position: 2 } });
  await ada.clock.fastForward(6000);
  await expect(suggestion(ada)).toContainText("Copy");
  freshness.indexStatus = "stale";
  await ada.clock.fastForward(6000);
  await expect(ada.getByText(/stories may be out of date/)).toBeVisible();
  await expect(suggestion(ada)).toHaveCount(0);
  freshness.indexStatus = "current";
  await ada.clock.fastForward(6000);
  await expect(suggestion(ada)).toContainText("Copy");
  review.assignees = ["@ada@example.com"];
  await page.clock.fastForward(6000);
  await expect(suggestion(page)).toContainText("Check existing work");
  upgrade.assignees = [];
  await page.clock.fastForward(6000);
  await expect(suggestion(page)).toContainText("Upgrade");
  await page.getByLabel("Goal", { exact: true }).selectOption("signup");
  upgrade.status = "done";
  await page.clock.fastForward(6000);
  await expect(suggestion(page)).toContainText("Open and close");
  await expect(page.getByText("Completed prerequisites")).toBeVisible();
  upgrade.uncertain = true;
  await page.clock.fastForward(6000);
  await expect(suggestion(page)).toContainText("Check existing work");
  await page
    .getByRole("button", { name: "Count as delivered for this view" })
    .click();
  await expect(suggestion(page)).toContainText("Open and close");
  await page.reload();
  await expect(suggestion(page)).toContainText("Check existing work");
  upgrade.uncertain = false;
  upgrade.status = "in-progress";
  await page.route(`${base}/pull-requests**`, (route) =>
    route.fulfill({
      json: {
        repositoryFullName: "team/app",
        pullRequests: [
          {
            number: 42,
            url: "https://forge.example/team/app/pulls/42",
            storyPath: stories[0]!.path,
            storyRevision: revision,
            state: "merged",
          },
        ],
      },
    }),
  );
  await page.clock.fastForward(31000);
  await expect(
    page
      .getByRole("listitem")
      .filter({ has: page.getByRole("link", { name: "Merged PR #42" }) }),
  ).toContainText("In progress");
  await expect(suggestion(page)).toContainText("Check existing work");
  await ada.close();
});

test("hide delivered stories without changing their approval status", async ({
  page,
}) => {
  const { base, stories } = await setupStories(page);
  const delivery = { status: "done", assignees: [], uncertain: false };
  Object.assign(stories[0]!, { delivery, mergedPr: 42 });
  const delivered = page.getByRole("listitem").filter({
    hasText: "Upgrade a private installation",
  });
  await page.goto("/atlas/product");
  const show = page.getByRole("button", { name: "Show done (1)" });
  await expect(show).toBeVisible();
  await expect(delivered).toHaveCount(0);
  await expect(page.getByText("Copy the reviewed revision")).toBeVisible();
  await show.click();
  await expect(delivered).toContainText("approved");
  await page.reload();
  await expect(delivered).toContainText("Merged PR #42");
  await page.getByRole("button", { name: "Hide done (1)" }).click();
  await expect(delivered).toHaveCount(0);
  delivery.status = "in-progress";
  await page.reload();
  await expect(delivered).toBeVisible();
  delivery.status = "done";
  const story = stories[0]!;
  await page.route(`${base}/stories/drafts**`, (route) =>
    route.fulfill({
      json: {
        drafts: [
          {
            id: "edit",
            number: 3,
            path: story.path,
            artifact: story,
            existing: true,
            submitted: true,
            status: "publishing",
            review: { state: "open" },
          },
        ],
      },
    }),
  );
  await page.reload();
  await expect(
    delivered.getByRole("link", { name: "Pending edits" }),
  ).toHaveAttribute("href", /drafts\/3/);
  await page.unroute(`${base}/stories/drafts**`);
  delivery.uncertain = true;
  await page.reload();
  await expect(delivered).toContainText("Check delivery status");
  delivery.uncertain = false;
  Object.assign(stories[0]!, {
    scopeChanged: true,
    properties: { delivery: { status: "done" } },
  });
  await page.reload();
  await expect(delivered).toContainText("Specification changed");
});
