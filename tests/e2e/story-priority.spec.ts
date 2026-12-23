import { expect, test } from "@playwright/test";

test("filtered Board moves and Undo update Priority in another List", async ({
  page,
  browser,
  isMobile,
}) => {
  const reader = await browser.newPage({ viewport: page.viewportSize() });
  const id = "11111111-2222-4333-8444-555555555555";
  const base = `/api/workspaces/${id}`;
  const titles = [
    "Issue refunds",
    "Check balances",
    "Send statements",
    "Export receipts",
  ];
  const original = [0, 1, 2, 3];
  let order = original;
  for (const client of [page, reader]) {
    const editor = client === page;
    let view = editor ? "board" : "list";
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
        if (url.pathname === `${base}/stories/priority`) {
          const { id, anchor, side } = request.postDataJSON();
          if (side === "undo") order = original;
          else {
            order = order.filter((i) => i !== Number(id));
            order.splice(
              order.indexOf(Number(anchor)) + Number(side === "after"),
              0,
              Number(id),
            );
          }
          return route.fulfill({
            json: {
              position: order.indexOf(Number(id)) + 1,
              version: crypto.randomUUID(),
            },
          });
        }
        const responses: Record<string, unknown> = {
          "/api/session": {
            user: {
              id: editor ? "ada" : "sam",
              name: editor ? "Ada" : "Sam",
              email: "member@example.test",
            },
          },
          "/api/workspaces": [
            {
              id,
              slug: "atlas",
              name: "Atlas",
              roles: editor ? ["product_owner"] : ["viewer"],
              actions: editor
                ? ["workspace.view", "product.use"]
                : ["workspace.view"],
              capabilities: ["core", "product"],
              contextPublicationMode: "direct",
            },
          ],
          "/api/account/theme": { themePreference: "system" },
          [`${base}/stories/view`]: { view },
          [`${base}/stories/drafts`]: { drafts: [] },
          [`${base}/artifacts`]: {
            indexedRevision: "a".repeat(40),
            sourceStatus: "current",
            indexStatus: "current",
            filters: { owners: [] },
            artifacts:
              url.searchParams.get("type") === "story"
                ? titles
                    .map((title, i) => ({
                      title,
                      id: String(i),
                      path: `context/product/stories/${i}.md`,
                      type: "story",
                      authoritative: true,
                      status: i === 1 || i === 2 ? "proposed" : "approved",
                      owners: [],
                      capabilities: ["product"],
                      errors: [],
                      links: [],
                      relationships: [],
                      properties: {},
                      markdown: "",
                      delivery: { status: "not-started", assignees: [] },
                      priority: {
                        position: order.indexOf(i) + 1,
                        version: crypto.randomUUID(),
                      },
                    }))
                    .filter(
                      (row) =>
                        !url.searchParams.has("status") ||
                        url.searchParams.get("status") === row.status,
                    )
                : [],
          },
        };
        return route.fulfill({ json: responses[url.pathname] ?? [] });
      },
    );
  }
  await Promise.all([
    page.goto("/atlas/product?status=approved"),
    reader.goto("/atlas/product"),
  ]);
  const board = page.getByRole("region", { name: "Story board" });
  const list = reader.getByRole("list", { name: "Stories", exact: true });
  await reader.getByLabel("Sort stories").selectOption("priority");
  await expect(list.locator("h2")).toHaveText(titles);
  const actions = page.getByRole("button", {
    name: "Actions for Export receipts",
  });
  if (isMobile) await actions.tap();
  else await actions.press("Enter");
  const up = page.getByRole("menuitem", { name: "Move up" });
  if (isMobile) await up.tap();
  else await up.press("Enter");
  await expect(board.locator("h3")).toHaveText([
    "Export receipts",
    "Issue refunds",
  ]);
  const changed = [
    "Export receipts",
    "Issue refunds",
    "Check balances",
    "Send statements",
  ];
  if (isMobile) {
    await actions.tap();
    await page.getByRole("menuitem", { name: "Choose position" }).tap();
    await page.getByRole("button", { name: "Cancel" }).tap();
  }
  await expect(list.locator("h2")).toHaveText(changed, { timeout: 8000 });
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(board.locator("h3")).toHaveText(changed);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(board.locator("h3")).toHaveText(titles);
  await expect(list.locator("h2")).toHaveText(titles, { timeout: 8000 });
  if (!isMobile) {
    await board
      .getByRole("listitem")
      .last()
      .dragTo(board.getByRole("listitem").first(), {
        targetPosition: { x: 10, y: 10 },
      });
    await expect(board.locator("h3")).toHaveText(changed);
    await Promise.all([page.reload(), reader.reload()]);
    await expect(board.locator("h3")).toHaveText(changed);
    await expect(list.locator("h2")).toHaveText(changed);
  }
  await reader.close();
});
