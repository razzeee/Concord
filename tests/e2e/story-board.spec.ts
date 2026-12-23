import { expect, test } from "@playwright/test";

test("browse published Stories by delivery and return to the same card", async ({
  page,
  browser,
}) => {
  const id = "11111111-2222-4333-8444-555555555555";
  const base = `/api/workspaces/${id}`;
  const reader = await browser.newPage({ viewport: page.viewportSize() });
  const revision = "a".repeat(40);
  const stories = [
    ["Refund a payment", "not-started"],
    ["Export receipts", "in-progress"],
    ["Check a balance", "in-review"],
    ["Replace a card", "done"],
    ["Update billing address", "done"],
    ["Old policy", "done", "archived"],
    ["Old limits", "in-progress", "deprecated"],
    ["Old statement", "in-review", "superseded"],
    ...Array.from({ length: 10 }, (_, index) => [
      `Add payment method ${index}`,
      "in-review",
    ]),
  ].map(([title, status, artifactStatus], i) => ({
    title,
    id: `story-${i}`,
    path: `context/product/stories/story-${i}.md`,
    type: "story",
    status: artifactStatus ?? "approved",
    authoritative: true,
    owners: [],
    capabilities: ["product"],
    errors: [],
    links: [],
    relationships: [{ type: "part-of", target: "billing" }],
    delivery: { status, assignees: i === 1 ? ["@ada@team.example"] : [] },
    scopeChanged: i === 4,
    activeThread: i === 1 ? 42 : undefined,
    properties: {},
    markdown: "Billing",
  }));
  const metadata = {
    indexedRevision: revision,
    sourceStatus: "current",
    indexStatus: "current",
    filters: { owners: [] },
  };
  for (const client of [page, reader]) {
    const editor = client === page;
    let view = "list";
    await client.route(
      (url) => url.pathname.startsWith("/api/"),
      (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (
          url.pathname === `${base}/stories/view` &&
          request.method() === "PUT"
        )
          view = request.postDataJSON().view;
        const responses: Record<string, unknown> = {
          "/api/session": {
            user: {
              id: editor ? "editor" : "reader",
              name: editor ? "Sam" : "Ada",
              email: "member@example.test",
            },
          },
          "/api/workspaces": [
            {
              id,
              slug: "atlas",
              name: "Atlas",
              roles: editor ? ["product_owner", "engineer"] : ["viewer"],
              actions: editor
                ? ["workspace.view", "engineering.use", "product.use"]
                : ["workspace.view"],
              capabilities: ["core", "product"],
              contextPublicationMode: "direct",
            },
          ],
          "/api/account/theme": { themePreference: "system" },
          [`${base}/member-identities`]: [
            { id: "ada", name: "Ada Jones", handle: "@ada@team.example" },
          ],
          [`${base}/stories/view`]: { view },
          [`${base}/repositories`]: [{ kind: "context", revision }],
          [`${base}/stories/drafts`]: {
            drafts: [
              {
                id: "new",
                number: 2,
                path: "context/product/stories/new.md",
                artifact: { ...stories[0], title: "New proposal" },
                existing: false,
                status: "draft",
              },
              {
                id: "edit",
                number: 3,
                path: stories[0]!.path,
                artifact: stories[0],
                existing: true,
                submitted: true,
                status: "publishing",
                review: { state: "open" },
              },
            ],
          },
          [`${base}/artifacts`]: {
            ...metadata,
            artifacts:
              url.searchParams.get("type") === "story"
                ? stories
                : [{ id: "billing", title: "Payments", authoritative: true }],
          },
          [`${base}/artifact`]: {
            ...metadata,
            artifact: stories[2],
            delivery: stories[2]!.delivery,
            sourceRevision: revision,
            historical: false,
            backlinks: [],
            incomingRelationships: [],
            outgoingRelationships: [],
          },
          [`${base}/analysis-sessions`]: { sessions: [] },
          [`${base}/pull-requests`]: { pullRequests: [] },
          [`${base}/stories/story-2/browser-checks`]: {
            criteria: [],
            attempts: [],
          },
        };
        return route.fulfill({ json: responses[url.pathname] ?? [] });
      },
    );
  }
  await page.goto("/atlas/product?q=Billing&sort=az");
  await expect(
    page.getByRole("list", { name: "Stories", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Board", exact: true }).click();
  const board = page.getByRole("region", { name: "Story board" });
  await expect(board).toBeVisible();
  await reader.goto("/atlas/product");
  await expect(
    reader.getByRole("list", { name: "Stories", exact: true }),
  ).toBeVisible();
  await reader.getByRole("button", { name: "Board", exact: true }).click();
  await reader
    .getByRole("button", { name: "Actions for Refund a payment" })
    .click();
  await expect(
    reader.getByRole("menuitem", { name: "Open story" }),
  ).toBeVisible();
  await expect(
    reader.getByRole("menuitem", { name: "Manage delivery" }),
  ).toHaveCount(0);
  await reader.keyboard.press("Escape");
  await reader.getByRole("button", { name: "List", exact: true }).click();
  await expect(
    reader.getByRole("list", { name: "Stories", exact: true }),
  ).toBeVisible();
  await reader.close();
  await page.reload();
  await expect(board).toBeVisible();
  await expect(
    page.getByRole("button", { name: "New story", exact: true }),
  ).toBeEnabled();
  await expect(page.getByLabel("Search stories")).toHaveValue("Billing");
  await expect(board.getByText("New proposal")).toHaveCount(0);
  await expect(
    board.getByRole("link", { name: "Pending edits" }),
  ).toHaveAttribute("href", /drafts\/3/);
  await expect(board.getByText(/^Old /)).toHaveCount(0);
  await expect(board.getByText("Replace a card")).toHaveCount(0);
  await expect(board.getByText("Update billing address")).toBeVisible();
  await expect(board.getByText("Specification changed")).toBeVisible();
  await expect(board.getByLabel("Assignee: Ada Jones")).toBeVisible();
  await expect(board.getByText("Thread #42")).toBeVisible();
  await expect(board.getByText("Payments").first()).toBeVisible();
  await board.getByRole("button", { name: "Show done (2)" }).click();
  await expect(board.getByText("Replace a card")).toBeVisible();
  await board.getByRole("button", { name: "Hide done (2)" }).click();
  await page.getByLabel("Filter by Delivery status").selectOption("done");
  await expect(board.getByText("Replace a card")).toBeVisible();
  await page.getByLabel("Filter by Delivery status").selectOption("");
  await page.getByLabel("Filter by Assignee").selectOption("unassigned");
  await expect(board.getByText("Export receipts")).toHaveCount(0);
  const card = board.getByRole("link", { name: "Check a balance" });
  if (test.info().project.name === "narrow") {
    await page.getByLabel("Board column").selectOption("not-started");
    await expect(board.getByText("Refund a payment")).toBeInViewport();
    await page.getByLabel("Board column").selectOption("in-review");
    await expect(board.getByText("Add payment method 0")).toBeInViewport();
    expect(await board.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  }
  await card.scrollIntoViewIfNeeded();
  await board
    .getByRole("button", { name: "Actions for Check a balance" })
    .press("Enter");
  await page.getByRole("menuitem", { name: "Manage delivery" }).press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  const x = await board.evaluate((el) => el.scrollLeft);
  const y = await board.evaluate((el) => el.scrollTop);
  expect(y).toBeGreaterThan(0);
  await card.click();
  await page.getByRole("link", { name: /Back to Stories/i }).click();
  await expect(page.getByLabel("Filter by Assignee")).toHaveValue("unassigned");
  await expect(board).toBeVisible();
  await expect.poll(() => board.evaluate((el) => el.scrollLeft)).toBe(x);
  await expect.poll(() => board.evaluate((el) => el.scrollTop)).toBe(y);
  await board
    .getByRole("button", { name: "Actions for Check a balance" })
    .click();
  await page.getByRole("menuitem", { name: "Open story" }).click();
  await expect(
    page.getByRole("link", { name: /Back to Stories/i }),
  ).toBeVisible();
  await page.goBack();
  await expect.poll(() => board.evaluate((el) => el.scrollTop)).toBe(y);
  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect(board).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole("list", { name: "Stories", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Filter by Assignee")).toHaveValue("unassigned");
  await expect(page.getByLabel("Search stories")).toHaveValue("Billing");
  await page.getByLabel("Filter by Assignee").selectOption("");
  await expect(page.getByText("New proposal")).toBeVisible();
});
