import { expect, test, type Browser, type Page } from "@playwright/test";

for (const mode of ["direct", "forge_review"])
  test(`track work from Story details with ${mode} publication`, async ({
    page,
    browser,
  }) => trackWork(page, browser, mode));

async function trackWork(page: Page, browser: Browser, mode: string) {
  const workspaceId = "11111111-2222-4333-8444-555555555555";
  const base = `/api/workspaces/${workspaceId}`;
  const path = "context/product/stories/refunds.md";
  const url = `/atlas/artifacts/${path}`;
  const reader = await browser.newPage({ viewport: page.viewportSize() });
  let revision = "a".repeat(40);
  let delivery = { status: "not-started", assignees: ["@ada@team.example"] };
  let history: object[] = [];
  let offline = true;
  let cleanup: string[] | undefined;
  let scopeChanged = false;
  let review:
    | { state: string; url: string; status: string; assignees: string[] }
    | undefined;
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
          if (body.action === "reconcile") {
            expect(cleanup).toEqual(["@ada@team.example"]);
            cleanup = undefined;
            revision = "d".repeat(40);
            return route.fulfill({ json: { revision, reviewUrl: null } });
          }
          if (mode === "forge_review") {
            review = {
              state: "pending",
              url: "https://git.example/team/context/pulls/1",
              status:
                body.action === "assign" ? delivery.status : "in-progress",
              assignees: body.assignees ?? [
                ...delivery.assignees,
                "@sam@team.example",
              ],
            };
            return route.fulfill({
              json: { revision: "b".repeat(40), reviewUrl: review.url },
            });
          }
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
          if (scopeChanged && body.action === "done") {
            scopeChanged = false;
            return route.fulfill({ json: { revision, reviewUrl: null } });
          }
          if (body.action === "done" && !body.confirmOpenWork)
            return route.fulfill({
              status: 409,
              json: {
                error: { code: "open_work", message: "There is open work." },
              },
            });
          const status =
            body.action === "assign"
              ? delivery.status
              : ["reopen", "start"].includes(body.action)
                ? "in-progress"
                : body.action;
          const next: string[] =
            body.assignees ??
            (body.action === "start"
              ? [...delivery.assignees, "@sam@team.example"]
              : delivery.assignees);
          const added = next.filter(
            (handle) => !delivery.assignees.includes(handle),
          );
          const removed = delivery.assignees.filter(
            (handle) => !next.includes(handle),
          );
          history = [
            {
              cause: body.action,
              actor: "Sam",
              at: `2026-12-01T10:0${history.length}:00Z`,
              from: delivery.status,
              to: status,
              added,
              removed,
            },
            ...history,
          ];
          delivery = { status, assignees: next };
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
              contextPublicationMode: mode,
            },
          ],
          "/api/account/theme": { themePreference: "system" },
          [`${base}/member-identities`]: [
            { id: "reader", name: "Ada Jones", handle: "@ada@team.example" },
            { id: "editor", name: "Sam Lee", handle: "@sam@team.example" },
          ],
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
            delivery: { ...delivery, scopeChanged },
            deliveryCleanup: cleanup,
            deliveryReview:
              review?.state === "rejected" ? { ...review, url: null } : review,
            assignedBy:
              !editor && delivery.assignees.includes("@ada@team.example")
                ? "Sam"
                : undefined,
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
  if (mode === "forge_review") {
    test.setTimeout(60_000);
    const start = page.getByRole("button", { name: "Start work" });
    await start.click();
    await expect(status).toBeDisabled();
    await reader.reload();
    for (const client of [page, reader]) {
      await expect(client.getByText("Pending delivery review")).toBeVisible();
      await expect(
        client.getByText("Proposed status: In progress"),
      ).toBeVisible();
      await expect(
        client.getByRole("link", { name: "Open delivery review" }),
      ).toHaveAttribute("href", review!.url);
    }
    await expect(status).toHaveValue("not-started");
    await expect(
      reader.getByText("Not started", { exact: true }),
    ).toBeVisible();
    for (const state of [
      "unavailable",
      "conflict",
      "changes-requested",
      "closed",
      "rejected",
    ]) {
      review!.state = state;
      for (const client of [page, reader]) {
        if (
          state === "conflict" ||
          state === "changes-requested" ||
          state === "closed"
        )
          await client.getByRole("button", { name: "Refresh review" }).click();
        else await client.reload();
        await expect(
          client.getByText(
            {
              closed: /Review closed/,
              conflict: /Delivery conflict/,
              unavailable: /Cannot verify delivery review/,
              "changes-requested": /Reviewer requested changes/,
              rejected: /Delivery review rejected/,
            }[state]!,
          ),
        ).toBeVisible();
      }
    }
    await start.click();
    await expect(start).toBeDisabled();
    review!.state = "merged";
    await page.reload();
    await expect(page.getByText(/Review merged/)).toBeVisible();
    await expect(status).toHaveValue("not-started");
    await expect(start).toBeDisabled();
    delivery = { status: "in-progress", assignees: review!.assignees };
    review = undefined;
    revision = "c".repeat(40);
    for (const client of [page, reader]) {
      await client.reload();
      await expect(
        client.getByText("@sam@team.example", { exact: true }),
      ).toBeVisible();
      await expect(client.getByText("Pending delivery review")).toHaveCount(0);
    }
    await expect(status).toHaveValue("in-progress");
    await expect(
      reader.getByText("In progress", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Edit Assignees" }).click();
    await page.getByRole("checkbox", { name: /Ada Jones/ }).click();
    await page.getByRole("button", { name: "Save Assignees" }).click();
    await expect(
      page.getByText("Proposed Assignees: @sam@team.example"),
    ).toBeVisible();
    await expect(
      page.getByText("@ada@team.example", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Edit Assignees" }),
    ).toBeDisabled();
    await reader.close();
    return;
  }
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
  scopeChanged = true;
  await page.reload();
  await expect(status).toHaveValue("done");
  await expect(page.getByText(/The specification changed/)).toBeVisible();
  await page.getByRole("button", { name: "Keep Done" }).click();
  await expect(page.getByText(/The specification changed/)).toHaveCount(0);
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
  history.unshift({
    cause: "linked-review",
    actor: "Merged request #8",
    at: "2026-12-01T10:05:00Z",
    from: "in-progress",
    to: "in-progress",
    added: [],
    removed: [],
    mergeOutcome: "open-work",
  });
  await reader.reload();
  await reader.getByText("Delivery history", { exact: true }).click();
  await expect(
    reader.getByText(
      "Merged request #8: Other implementation work is still open.",
    ),
  ).toBeVisible();
  await status.selectOption("not-started");
  await expect(status).toHaveValue("not-started");
  await expect(page.getByRole("button", { name: "Start work" })).toBeEnabled();
  await expect(reader.getByText("Edit Assignees")).toHaveCount(0);
  await expect(
    reader.getByText("Sam assigned you to this Story."),
  ).toBeVisible();
  const edit = page.getByText("Edit Assignees", { exact: true });
  await edit.focus();
  await page.keyboard.press("Enter");
  const ada = page.getByRole("checkbox", {
    name: /Ada Jones.*@ada@team.example/,
  });
  await expect(ada).toBeChecked();
  await ada.press("Space");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await edit.click();
  await expect(ada).toBeChecked();
  await ada.click();
  const save = page.getByRole("button", { name: "Save Assignees" });
  await save.click();
  await expect(page.getByText("Ada Jones", { exact: true })).toBeHidden();
  await page.reload();
  await expect(status).toHaveValue("not-started");
  await page.getByText("Delivery history", { exact: true }).click();
  await expect(page.getByText("Removed: @ada@team.example")).toBeVisible();
  await edit.click();
  await ada.click();
  await save.click();
  await expect(page.getByText("Ada Jones", { exact: true })).toBeVisible();
  await expect(status).toHaveValue("not-started");
  cleanup = ["@ada@team.example"];
  delivery.assignees = ["@sam@team.example"];
  await page.reload();
  await reader.reload();
  const retry = page.getByRole("button", { name: "Remove from Git" });
  await expect(retry).toBeVisible();
  await expect(edit).toBeDisabled();
  await expect(
    reader.getByRole("button", { name: "Remove from Git" }),
  ).toHaveCount(0);
  await retry.click();
  await expect(edit).toBeEnabled();
  await expect(retry).toHaveCount(0);
  await expect(page.getByText("Sam Lee", { exact: true })).toBeVisible();
  await reader.close();
}
