import { expect, test } from "@playwright/test";

test("track work from Story details and reopen it without a thread", async ({
  page,
  browser,
}) => {
  const workspaceId = "11111111-2222-4333-8444-555555555555";
  const base = `/api/workspaces/${workspaceId}`;
  const path = "context/product/stories/refunds.md";
  const url = `/atlas/artifacts/${path}`;
  const reader = await browser.newPage({ viewport: page.viewportSize() });
  let revision = "a".repeat(40);
  let delivery = { status: "not-started", assignees: ["@ada@team.example"] };
  let history: object[] = [];
  let offline = true;
  for (const client of [page, reader]) {
    const editor = client === page;
    await client.route(
      (url) => url.pathname.startsWith("/api/"),
      (route) => {
        const request = route.request();
        const endpoint = new URL(request.url()).pathname;
        if (endpoint === `${base}/stories/delivery`) {
          expect(editor).toBe(true);
          const body = request.postDataJSON();
          expect(body).toMatchObject({ baseRevision: revision, path });
          if (offline) {
            offline = false;
            return route.fulfill({
              status: 503,
              json: {
                error: {
                  code: "delivery_unavailable",
                  message: "Git is unavailable.",
                },
              },
            });
          }
          if (body.action === "done" && !body.confirmOpenWork)
            return route.fulfill({
              status: 409,
              json: {
                error: { code: "open_work", message: "There is open work." },
              },
            });
          const status = ["reopen", "start"].includes(body.action)
            ? "in-progress"
            : body.action;
          const added = body.action === "start" ? ["@sam@team.example"] : [];
          history = [
            {
              cause: body.action,
              actor: "Sam",
              at: `2026-12-01T10:0${history.length}:00Z`,
              from: delivery.status,
              to: status,
              added,
              removed: [],
            },
            ...history,
          ];
          delivery = { status, assignees: [...delivery.assignees, ...added] };
          revision = (history.length + "").repeat(40);
          return route.fulfill({ json: { revision, reviewUrl: null } });
        }
        const responses: Record<string, unknown> = {
          "/api/session": {
            user: {
              id: editor ? "editor" : "reader",
              name: "Sam",
              email: "member@example.test",
            },
          },
          "/api/workspaces": [
            {
              id: workspaceId,
              slug: "atlas",
              name: "Atlas",
              roles: [editor ? "engineer" : "viewer"],
              actions: editor
                ? ["workspace.view", "engineering.use"]
                : ["workspace.view"],
              capabilities: ["core", "product"],
              contextPublicationMode: "direct",
            },
          ],
          "/api/account/theme": { themePreference: "system" },
          [`${base}/artifact`]: {
            artifact: {
              id: "refunds",
              title: "Refund a payment",
              path,
              type: "story",
              status: "approved",
              owners: ["Product team"],
              capabilities: ["product"],
              properties: {},
              authoritative: true,
              markdown: "Show the original payment before issuing a refund.",
              errors: [],
              links: [],
              relationships: [],
            },
            delivery,
            deliveryHistory: history,
            indexedRevision: revision,
            sourceRevision: revision,
            indexStatus: "current",
            sourceStatus: "current",
            historical: false,
            backlinks: [],
            incomingRelationships: [],
            outgoingRelationships: [],
          },
          [`${base}/drafts`]: { drafts: [] },
          [`${base}/stories/refunds/browser-checks`]: {
            criteria: [],
            attempts: [],
          },
          [`${base}/analysis-sessions`]: { sessions: [] },
          [`${base}/pull-requests`]: { pullRequests: [] },
        };
        return route.fulfill({ json: responses[endpoint] ?? [] });
      },
    );
    await client.goto(url);
  }
  const status = page.getByRole("combobox", { name: "Delivery status" });
  await expect(status).toHaveValue("not-started");
  await page.getByRole("button", { name: "Start work" }).click();
  await expect(status).toBeDisabled();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(status).toHaveValue("in-progress");
  await status.selectOption("in-review");
  await expect(status).toHaveValue("in-review");
  await status.selectOption("done");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(status).toHaveValue("in-review");
  await status.selectOption("done");
  await page.getByRole("button", { name: "Mark Done anyway" }).click();
  await expect(status).toHaveValue("done");
  await page.getByRole("button", { name: "Reopen", exact: true }).click();
  await expect(status).toHaveValue("in-progress");
  await reader.reload();
  await expect(reader.getByText("In progress", { exact: true })).toBeVisible();
  await expect(
    reader.getByText("@ada@team.example", { exact: true }),
  ).toBeVisible();
  await expect(
    reader.getByText("@sam@team.example", { exact: true }),
  ).toBeVisible();
  await expect(
    reader.getByRole("combobox", { name: "Delivery status" }),
  ).toHaveCount(0);
  await reader.getByText("Delivery history", { exact: true }).click();
  await expect(reader.getByText(/Sam reopened/)).toBeVisible();
  await status.selectOption("not-started");
  await expect(status).toHaveValue("not-started");
  await expect(page.getByRole("button", { name: "Start work" })).toBeEnabled();
  await reader.close();
});
