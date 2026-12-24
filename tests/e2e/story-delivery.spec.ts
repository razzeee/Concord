import { expect, test, type Browser, type Page } from "@playwright/test";

for (const mode of ["direct", "forge_review"])
  test(`track work from Story details with ${mode} publication`, async ({
    page,
    browser,
  }) => trackWork(page, browser, mode));

test("Undo Reopen rejects a stale confirmation", async ({ page, browser }) =>
  trackWork(page, browser, "direct", false, 1, "undo", true));

test("manage delivery from the Story list", async ({ page, browser }) =>
  trackWork(page, browser, "direct", true));

test("List and open details follow teammates and indexed Git changes", async ({
  page,
  browser,
}) => trackWork(page, browser, "direct", true, 1, "status"));

test("Assignee edits survive independent changes and reject conflicting saves", async ({
  page,
  browser,
}) => trackWork(page, browser, "direct", true, 1, "assign"));

test("filter 320 published Stories and update one within the request budget", async ({
  page,
  browser,
}) => trackWork(page, browser, "direct", true, 320));

for (const scheme of ["light", "dark"] as const) {
  for (const entry of ["details", "list", "review"] as const)
    test(`Undo Reopen with open work from ${entry} in ${scheme}`, async ({
      page,
      browser,
    }) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await trackWork(
        page,
        browser,
        entry === "review" ? "forge_review" : "direct",
        entry === "list",
        1,
        "undo",
      );
    });
  test(`Product owners can retry signed reviews only in ${scheme}`, async ({
    page,
    browser,
  }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await trackWork(page, browser, "direct", false, 1, "owner");
  });
  test(`link and unlink an external implementation request in ${scheme}`, async ({
    page,
    browser,
  }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await trackWork(page, browser, "direct", false, 1, "link");
  });
}

async function trackWork(
  page: Page,
  browser: Browser,
  mode: string,
  list = false,
  count = 1,
  collaborate?: "status" | "assign" | "link" | "owner" | "undo",
  staleUndo = false,
) {
  let standing = "approved";
  const reads: string[] = [];
  const owner =
    "@averylongpersonalhandle@engineering.payments.storefront.example.com";
  let detailUnavailable = count > 1;
  const workspaceId = "11111111-2222-4333-8444-555555555555";
  const base = `/api/workspaces/${workspaceId}`;
  const path = "context/product/stories/refunds.md";
  const url = `/atlas/artifacts/${path}`;
  const reader = await browser.newPage({ viewport: page.viewportSize() });
  let discoveryUnavailable = collaborate === "link";
  if (collaborate === "link") {
    test.setTimeout(80000);
    await reader.emulateMedia({
      colorScheme: await page.evaluate(() =>
        matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
      ),
      reducedMotion: "reduce",
    });
  }
  let revision = "a".repeat(40);
  let priorityVersion = crypto.randomUUID();
  let placement:
    | {
        editor: boolean;
        revision: string;
        version: string;
        applied: boolean;
        until: string;
      }
    | undefined;
  let teamRevision = revision;
  let delivery = { status: "not-started", assignees: ["@ada@team.example"] };
  let history: object[] = [];
  let offline = !list;
  let cleanup: string[] | undefined;
  let scopeChanged = false;
  let uncertain = mode === "direct" && !list && collaborate !== "link";
  const linkId = "a4f49631-41fe-462d-a551-999ed3e0f9f9";
  let linked = false;
  let canRetry = collaborate !== "owner";
  let needsRedelivery = false;
  let reviewedUndoUntil: string | undefined;
  const undos: unknown[] = [];
  if (collaborate === "undo") {
    offline = uncertain = false;
    delivery.status = "done";
  }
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
        if (endpoint === `${base}/stories/refunds/implementation-requests`) {
          if (request.method() === "POST") {
            expect(editor).toBe(true);
            if (request.postDataJSON().number === 40)
              return route.fulfill({
                status: 409,
                json: {
                  error: {
                    code: "unsupported_implementation_source",
                    message:
                      "Link a pull request from this repository. Werkli cannot track requests from forks or unknown sources on this host.",
                  },
                },
              });
            if (request.postDataJSON().number === 41)
              return route.fulfill({
                status: 409,
                json: {
                  error: {
                    code: "implementation_changed",
                    message:
                      "Check the Story, repository and request number, then refresh.",
                  },
                },
              });
            expect(request.postDataJSON()).toEqual({
              path,
              baseRevision: revision,
              connectionId: workspaceId,
              sourceGeneration: 1,
              number: 42,
              ...(linked && { unlink: linkId }),
            });
            linked = !linked;
            uncertain = linked;
            return route.fulfill({
              json: { linkId, deliveryPending: uncertain },
            });
          }
          if (editor && discoveryUnavailable)
            return route.fulfill({
              status: 503,
              json: { error: { code: "unavailable", message: "Try again." } },
            });
          return route.fulfill({
            json:
              !editor && !linked
                ? []
                : [
                    {
                      connectionId: workspaceId,
                      sourceGeneration: 1,
                      fullName: "atlas/storefront",
                      links: linked ? [{ linkId, number: 42 }] : [],
                    },
                  ],
          });
        }
        if (editor && request.method() === "GET") reads.push(endpoint);
        if (detailUnavailable && endpoint === `${base}/artifact`)
          return route.fulfill({
            status: 503,
            json: { error: { code: "unavailable", message: "Try again." } },
          });
        if (editor && reads.length >= 600)
          return route.fulfill({
            status: 429,
            json: {
              error: { code: "rate_limited", message: "Too many requests" },
            },
          });
        if (endpoint === `${base}/stories/retry-review`) {
          expect(request.postDataJSON()).toEqual({ path });
          uncertain = needsRedelivery;
          if (needsRedelivery) canRetry = false;
          return route.fulfill({ status: 204 });
        }
        if (endpoint === `${base}/stories/delivery`) {
          expect(editor || collaborate).toBeTruthy();
          const body = request.postDataJSON();
          if (collaborate === "undo" && body.action === "undo")
            undos.push(body);
          if (body.action !== "undo") {
            const target = ["reopen", "start"].includes(body.action)
              ? "in-progress"
              : body.action;
            if (
              ["assign", "reconcile"].includes(body.action) ||
              target === delivery.status
            )
              expect(body.placement).toBeUndefined();
            else if (!collaborate || collaborate === "undo")
              expect(body.placement).toEqual({ version: priorityVersion });
          }
          const independent =
            collaborate &&
            body.action === "assign" &&
            body.baseRevision === teamRevision;
          if (collaborate && body.baseRevision !== revision && !independent)
            return route.fulfill({
              status: 409,
              json: {
                error: {
                  code: "delivery_conflict",
                  message: "Delivery changed.",
                },
              },
            });
          expect(body).toMatchObject({
            baseRevision: independent ? teamRevision : revision,
            path,
          });
          if (body.action === "reconcile") {
            expect(cleanup).toEqual(["@ada@team.example"]);
            cleanup = undefined;
            revision = "d".repeat(40);
            return route.fulfill({ json: { revision, reviewUrl: null } });
          }
          if (
            collaborate === "undo" &&
            body.action === "undo" &&
            !body.confirmOpenWork
          )
            return route.fulfill({
              status: 409,
              json: {
                error: { code: "open_work", message: "There is open work." },
              },
            });
          if (mode === "forge_review") {
            if (body.action === "undo") {
              review = {
                state: "pending",
                url: "https://git.example/team/context/pulls/2",
                status: collaborate === "undo" ? "done" : delivery.status,
                assignees: ["@ada@team.example", "@sam@team.example"],
              };
              reviewedUndoUntil = undefined;
              return route.fulfill({
                json: { revision: "e".repeat(40), reviewUrl: review.url },
              });
            }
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
          const last = history[0] as {
            from: string;
            added: string[];
            removed: string[];
          };
          const status =
            body.action === "undo"
              ? last.from
              : body.action === "assign"
                ? delivery.status
                : ["reopen", "start"].includes(body.action)
                  ? "in-progress"
                  : body.action;
          const next: string[] =
            body.action === "undo"
              ? [
                  ...delivery.assignees.filter(
                    (handle) => !last.added.includes(handle),
                  ),
                  ...last.removed,
                ]
              : (body.assignees ??
                (body.action === "start"
                  ? [...delivery.assignees, "@sam@team.example"]
                  : delivery.assignees));
          const added = next.filter(
            (handle) => !delivery.assignees.includes(handle),
          );
          const removed = delivery.assignees.filter(
            (handle) => !next.includes(handle),
          );
          history = [
            {
              cause: body.action,
              actor: editor ? "Sam" : "Ada",
              at: `2026-12-01T10:0${history.length}:00Z`,
              from: delivery.status,
              to: status,
              added,
              removed,
            },
            ...history,
          ];
          delivery = { status, assignees: next };
          if (body.placement) priorityVersion = crypto.randomUUID();
          revision = (history.length + "").repeat(40);
          placement =
            body.placement && body.action !== "undo"
              ? {
                  editor,
                  revision,
                  version: priorityVersion,
                  applied: true,
                  until: new Date(Date.now() + 60000).toISOString(),
                }
              : undefined;
          if (added.length || removed.length) teamRevision = revision;
          return route.fulfill({
            json: {
              revision,
              reviewUrl: null,
              placementVersion: body.placement && priorityVersion,
            },
          });
        }
        const story = {
          id: "refunds",
          title: "Refund a payment",
          path,
          type: "story",
          status: standing,
          owners: [collaborate === "link" ? owner : "Product team"],
          capabilities: ["product"],
          properties: { delivery },
          authoritative: true,
          markdown: "Show the original payment before issuing a refund.",
          errors: [],
          links: [],
          relationships: [],
        };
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
              roles: [
                collaborate === "owner"
                  ? "product_owner"
                  : editor || (collaborate && collaborate !== "link")
                    ? "engineer"
                    : "viewer",
              ],
              actions:
                collaborate === "owner"
                  ? ["workspace.view", "product.use"]
                  : editor && collaborate === "link"
                    ? ["workspace.view", "engineering.use", "delivery.use"]
                    : editor || (collaborate && collaborate !== "link")
                      ? ["workspace.view", "engineering.use"]
                      : ["workspace.view"],
              capabilities: ["core", "product", "delivery"],
              contextPublicationMode: mode,
            },
          ],
          "/api/account/theme": { themePreference: "system" },
          [`${base}/member-identities`]: [
            { id: "reader", name: "Ada Jones", handle: "@ada@team.example" },
            { id: "editor", name: "Sam Lee", handle: "@sam@team.example" },
          ],
          [`${base}/artifacts`]: {
            artifacts:
              new URL(request.url()).searchParams.get("type") === "story"
                ? [
                    {
                      ...story,
                      delivery,
                      scopeChanged,
                      priority: {
                        position: 1,
                        version: priorityVersion,
                        reviewedPlacement:
                          placement?.editor === editor ? placement : undefined,
                      },
                    },
                    ...Array.from({ length: count - 1 }, (_, i) => ({
                      ...story,
                      id: `item-${i}`,
                      title: `Payment ${i}`,
                      path: `context/product/stories/item-${i}.md`,
                      delivery: { status: "in-progress", assignees: [] },
                      activeThread: i === 0 ? 42 : undefined,
                    })),
                  ]
                : [],
            indexedRevision: revision,
            sourceStatus: "current",
            indexStatus: "current",
            filters: { owners: ["Product team"] },
          },
          [`${base}/artifact`]: {
            artifact: story,
            priorityVersion,
            reviewedPlacement:
              placement?.editor === editor ? placement : undefined,
            delivery: {
              ...delivery,
              scopeChanged,
              uncertain,
              canRetry,
              needsRedelivery,
            },
            deliveryCleanup: cleanup,
            deliveryReview:
              review?.state === "rejected" ? { ...review, url: null } : review,
            assignedBy:
              !editor && delivery.assignees.includes("@ada@team.example")
                ? "Sam"
                : undefined,
            deliveryHistory: history,
            reviewedUndoUntil,
            reviewedUndoRevision: reviewedUndoUntil && revision,
            reviewedUndoPlacementVersion:
              reviewedUndoUntil && collaborate === "undo"
                ? priorityVersion
                : undefined,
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
          [`${base}/pull-requests`]: {
            connectionId: workspaceId,
            sourceGeneration: 1,
            provider: "github",
            repositoryFullName: "atlas/storefront",
            pullRequests:
              linked &&
              new URL(request.url()).searchParams.get("connectionId") ===
                workspaceId
                ? [
                    {
                      number: 42,
                      url: "https://github.com/atlas/storefront/pull/42",
                      storyPath: path,
                      storyRevision: revision,
                      state: "open",
                      title: "Refunds",
                      body: "",
                      headRef: "refunds",
                      baseRef: "main",
                      headSha: null,
                    },
                  ]
                : [],
          },
        };
        return route.fulfill({ json: responses[endpoint] ?? [] });
      },
    );
    if (editor || count === 1)
      await client.goto(
        list && (editor || !collaborate) ? "/atlas/product" : url,
      );
  }
  const status = page.getByRole("combobox", {
    name: "Delivery status",
    exact: true,
  });
  async function confirmScope() {
    const keep = page.getByRole("button", { name: "Keep Done" });
    const edit = page.getByRole("button", { name: "Edit Assignees" });
    const sam = page.getByRole("checkbox", { name: /Sam Lee/ });
    await expect(keep).toBeEnabled();
    await edit.click();
    const assigned = await sam.isChecked();
    await sam.press("Space");
    await expect(keep).toBeDisabled();
    await expect(sam).toBeChecked({ checked: !assigned });
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(keep).toBeEnabled();
    await edit.click();
    await expect(sam).toBeChecked({ checked: assigned });
    await sam.click();
    await expect(keep).toBeDisabled();
    await page.getByRole("button", { name: "Save Assignees" }).click();
    await expect(keep).toBeEnabled();
    await edit.click();
    await expect(sam).toBeChecked({ checked: !assigned });
    await sam.click();
    await page.getByRole("button", { name: "Save Assignees" }).click();
    await expect(keep).toBeEnabled();
    await keep.click();
  }
  if (collaborate === "undo") {
    const reviewed = mode === "forge_review";
    await page.bringToFront();
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const filter = page.getByLabel("Filter by Delivery status");
    if (list) {
      await filter.selectOption("done");
      await button("Manage delivery").click();
    }
    if (list) await button("Reopen").press("Enter");
    else await button("Reopen").click();
    if (reviewed) {
      await expect(page.getByText("Pending delivery review")).toBeVisible();
      review = undefined;
      revision = "c".repeat(40);
      delivery.status = "in-progress";
      reviewedUndoUntil = new Date(Date.now() + 60000).toISOString();
      await page.reload();
    }
    if (list) await expect(button("Manage delivery")).toHaveCount(0);
    else await expect(status).toHaveValue("in-progress");
    const undo = button(reviewed ? "Undo delivery change" : "Undo");
    const original = {
      path,
      baseRevision: revision,
      action: "undo",
      placement: { version: priorityVersion },
    };
    await expect(undo).toBeVisible();
    await undo.click();
    const confirm = button("Mark Done anyway");
    await expect(confirm).toBeVisible();
    expect(undos).toEqual([original]);
    if (reviewed) {
      await button("Cancel").click();
      await expect(confirm).toBeHidden();
      expect(undos).toEqual([original]);
      await undo.click();
      await expect(confirm).toBeVisible();
    }
    if (staleUndo) revision = "d".repeat(40);
    await confirm.click();
    if (staleUndo)
      await expect(
        page.getByRole("listitem", { name: "Delivery change declined" }),
      ).toBeVisible();
    else if (reviewed)
      await expect(page.getByText("Proposed status: Done")).toBeVisible();
    else if (list) await expect(button("Manage delivery")).toBeVisible();
    else await expect(status).toHaveValue("done");
    expect(undos.at(-1)).toEqual({ ...original, confirmOpenWork: true });
    if (!staleUndo && !list) {
      await page.reload();
      if (reviewed)
        await expect(page.getByText("Proposed status: Done")).toBeVisible();
      review = undefined;
      delivery.status = "done";
      revision = "f".repeat(40);
      placement = {
        editor: true,
        revision,
        version: crypto.randomUUID(),
        applied: false,
        until: new Date(Date.now() + 60000).toISOString(),
      };
      await page.reload();
      await expect(status).toHaveValue("done");
      await expect(
        page.getByText("Card position changed", { exact: true }),
      ).toBeVisible();
      await expect(button("Undo delivery change")).toHaveCount(0);
      await expect(button("Undo")).toHaveCount(0);
      await reader.reload();
      await expect(
        reader.getByLabel("Delivery status", { exact: true }),
      ).toHaveValue("done");
      await expect(
        reader.getByText("Card position changed", { exact: true }),
      ).toHaveCount(0);
    }
    await reader.close();
    return;
  }
  if (collaborate === "owner") {
    const notice = page
      .getByRole("status")
      .filter({ hasText: "Werkli could not verify" });
    await expect(notice).toBeVisible();
    const retry = notice.getByRole("button", { name: "Retry" });
    await expect(retry).toHaveCount(0);
    needsRedelivery = true;
    await page.reload();
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("redeliver the original signed webhook");
    await expect(retry).toHaveCount(0);
    canRetry = true;
    await page.reload();
    await expect(notice).toContainText("redeliver the original signed webhook");
    await retry.click();
    await expect(retry).toHaveCount(0);
    await expect(notice).toContainText("redeliver the original signed webhook");
    await expect(status).toBeDisabled();
    needsRedelivery = false;
    uncertain = false;
    await page.reload();
    await expect(notice).toHaveCount(0);
    await expect(status).toBeEnabled();
    await reader.close();
    return;
  }
  if (collaborate === "link") {
    const badge = page
      .locator('[data-slot="badge"]')
      .filter({ hasText: owner })
      .last();
    await expect(badge).toBeVisible();
    expect(
      await badge.evaluate((node) => node.scrollHeight - node.clientHeight),
    ).toBeLessThanOrEqual(1);
    const link = page.getByRole("button", { name: "Link pull request" });
    const retryDiscovery = page.getByRole("button", {
      name: "Retry loading requests",
    });
    await expect(retryDiscovery).toBeVisible();
    await expect(link).toHaveCount(0);
    discoveryUnavailable = false;
    await retryDiscovery.click();
    await expect(retryDiscovery).toHaveCount(0);
    const region = page.getByRole("region", {
      name: "Implementation requests",
    });
    const submit = region.getByRole("button", {
      name: "Link request",
      exact: true,
    });
    await link.click();
    await expect(submit).toBeDisabled();
    await page.getByLabel("Pull request number").fill("40");
    await submit.click();
    await expect(region.getByRole("alert")).toContainText("forks");
    await page.getByLabel("Pull request number").fill("41");
    await submit.click();
    await expect(region.getByRole("alert")).toContainText("Check the Story");
    await region.getByRole("button", { name: "Cancel" }).click();
    await expect(region.getByRole("alert")).toHaveCount(0);
    await link.click();
    await expect(page.getByLabel("Pull request number")).toHaveValue("");
    await page.getByLabel("Pull request number").fill("42");
    await page
      .getByRole("button", { name: "Link request", exact: true })
      .click();
    const unlink = page.getByRole("button", {
      name: "Unlink atlas/storefront #42",
    });
    await expect(unlink).toBeVisible();
    const request = reader.getByRole("link", { name: "PR #42 open" });
    await expect(request).toBeVisible({ timeout: 20000 });
    await expect(reader.getByRole("button", { name: /Unlink/ })).toHaveCount(0);
    await expect(
      page
        .getByText(
          "Request linked. Use Retry in Delivery to verify its status.",
        )
        .first(),
    ).toBeVisible();
    const retry = page.getByRole("button", { name: "Retry", exact: true });
    await expect(status).toBeDisabled();
    await retry.click();
    await expect(status).toBeEnabled();
    await expect(
      reader.getByRole("button", { name: "Link pull request" }),
    ).toHaveCount(0);
    standing = "archived";
    await page.reload();
    await expect(unlink).toBeVisible();
    await expect(link).toHaveCount(0);
    await unlink.click();
    await expect(unlink).toHaveCount(0);
    await expect(request).toHaveCount(0, { timeout: 20000 });
    await expect(link).toHaveCount(0);
    standing = "approved";
    await page.reload();
    await expect(link).toBeVisible();
    await reader.close();
    return;
  }
  if (list) {
    const row = page
      .getByRole("list", { name: "Stories", exact: true })
      .getByRole("listitem")
      .filter({ hasText: "Refund a payment" });
    if (collaborate) {
      if (test.info().project.name === "narrow")
        await page.emulateMedia({ reducedMotion: "reduce" });
      const peer = reader.getByRole("combobox", {
        name: "Delivery status",
        exact: true,
      });
      await expect(row).toBeVisible();
      if (collaborate === "assign") {
        const edit = async (client: Page, name: RegExp) => {
          await client.getByRole("button", { name: "Edit Assignees" }).click();
          await client.getByRole("checkbox", { name }).click();
        };
        const save = (client: Page) =>
          client.getByRole("button", { name: "Save Assignees" }).click();
        const manage = row.getByRole("button", { name: "Manage delivery" });
        await manage.click();
        await edit(page, /Sam Lee/);
        await peer.selectOption("in-review");
        await expect(status).toHaveValue("in-review");
        await save(page);
        await expect(
          page.getByText("@sam@team.example", { exact: true }),
        ).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(
          reader.getByText("@sam@team.example", { exact: true }),
        ).toBeVisible();
        await page.getByRole("button", { name: "Undo", exact: true }).click();
        await expect(
          reader.getByText("@sam@team.example", { exact: true }),
        ).toBeHidden();
        await expect(peer).toHaveValue("in-review");
        await manage.click();
        await edit(page, /Ada Jones/);
        await edit(reader, /Sam Lee/);
        await save(reader);
        await expect(
          reader.getByText("@sam@team.example", { exact: true }),
        ).toBeVisible();
        await save(page);
        await expect(page.getByText("Delivery changed.")).toBeVisible();
        await page
          .getByRole("button", { name: "Refresh", exact: true })
          .click();
        await expect(
          page.getByText("@ada@team.example", { exact: true }),
        ).toBeVisible();
        await expect(
          page.getByText("@sam@team.example", { exact: true }),
        ).toBeVisible();
        await page.reload();
        await expect(row.getByLabel("Assignee: Sam Lee")).toBeVisible();
        await reader.close();
        return;
      }
      await peer.selectOption("in-progress");
      await expect(row).toContainText("In progress");
      await reader.getByText("Delivery history", { exact: true }).click();
      await reader.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(peer).toHaveValue("not-started");
      await expect(reader.getByText(/Ada undid/)).toBeVisible();
      await row.getByRole("button", { name: "Manage delivery" }).click();
      await status.selectOption("in-review");
      await expect(status).toHaveValue("in-review");
      await page.keyboard.press("Escape");
      await expect(peer).toHaveValue("in-review");
      await peer.selectOption("in-progress");
      await expect(peer).toHaveValue("in-progress");
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(
        page.getByText(/Last change by Ada\. In progress/),
      ).toBeVisible();
      await expect(row).toContainText("In progress");
      await page
        .getByLabel("Filter by Delivery status")
        .selectOption("in-progress");
      revision = "f".repeat(40);
      delivery = { ...delivery, status: "done" };
      history.unshift({
        cause: "git",
        actor: null,
        at: "2026-12-01T10:06:00Z",
        from: "in-progress",
        to: "done",
        added: [],
        removed: [],
      });
      await expect(row).toContainText("Done");
      await expect(row).toHaveCount(0);
      await expect(peer).toHaveValue("done");
      await expect(
        reader.getByText("Git changed In progress to Done."),
      ).toBeVisible();
      await expect(reader).toHaveURL(url);
      await page.getByLabel("Filter by Delivery status").selectOption("");
      await expect(
        page.getByRole("button", { name: "Show done (1)" }),
      ).toBeVisible();
      await reader.close();
      return;
    }
    if (count > 1) {
      const rows = page
        .getByRole("list", { name: "Stories", exact: true })
        .getByRole("listitem");
      await expect(rows).toHaveCount(320);
      await page.getByLabel("Filter by Assignee").selectOption("unassigned");
      expect(reads.length).toBeLessThan(40);
      await expect(rows).toHaveCount(319);
      await expect(
        page.getByRole("link", { name: "Resume thread" }),
      ).toHaveAttribute("href", /workbench\/42/);
      await page
        .getByLabel("Filter by Assignee")
        .selectOption("@ada@team.example");
      await expect(rows).toHaveCount(1);
      expect(
        reads.filter((endpoint) => endpoint === `${base}/artifact`),
      ).toHaveLength(0);
      expect(
        reads.filter((endpoint) => endpoint === `${base}/workbench/threads`),
      ).toHaveLength(0);
      await row.getByRole("button", { name: "Manage delivery" }).click();
      await expect(page.getByText("Could not load delivery")).toBeVisible();
      detailUnavailable = false;
      await page.getByRole("button", { name: "Retry" }).click();
      await page.getByRole("button", { name: "Start work" }).click();
      await expect(status).toHaveValue("in-progress");
      await page.keyboard.press("Escape");
      await expect(row).toContainText("In progress");
      expect(reads.length).toBeLessThan(40);
      await reader.close();
      return;
    }
    await expect(row).toContainText("approved");
    await expect(row).not.toContainText("Not started");
    const ada = row.getByLabel("Assignee: Ada Jones");
    await ada.waitFor();
    await row.getByRole("link", { name: "Refund a payment" }).press("Tab");
    await expect(ada).toBeFocused();
    await expect(
      page.getByRole("tooltip", { name: "Ada Jones" }),
    ).toBeVisible();
    await expect(reader.getByLabel("Assignee: Ada Jones")).toBeVisible();
    await expect(
      reader.getByRole("button", { name: "Manage delivery" }),
    ).toHaveCount(0);
    if (test.info().project.name === "desktop") {
      await reader.getByLabel("Assignee: Ada Jones").hover();
      await expect(
        reader.getByRole("tooltip", { name: "Ada Jones" }),
      ).toBeVisible();
    }
    await expect(
      row.getByRole("button", { name: "Start coding" }),
    ).toBeVisible();
    await row.getByRole("button", { name: "Manage delivery" }).click();
    await page.getByRole("button", { name: "Start work" }).click();
    await expect(status).toHaveValue("in-progress");
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(row).toContainText("In progress");
    const assignee = page.getByLabel("Filter by Assignee");
    const progress = page.getByLabel("Filter by Delivery status");
    await assignee.selectOption({ label: "Assigned to me" });
    await progress.selectOption("in-progress");
    await page.getByLabel("Filter by Artifact status").selectOption("approved");
    await page.getByLabel("Filter by owner").selectOption("Product team");
    await page.getByLabel("Search stories").fill("Refund");
    await page.getByLabel("Search stories").press("Enter");
    await expect(page).toHaveURL(/q=Refund/);
    await page.reload();
    await expect(assignee).toHaveValue("me");
    await expect(progress).toHaveValue("in-progress");
    await expect(row).toBeVisible();
    await assignee.selectOption({ label: "Unassigned" });
    await expect(page.getByText("No matching stories")).toBeVisible();
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    const manage = row.getByRole("button", { name: "Manage delivery" });
    await manage.click();
    await page.getByRole("button", { name: "Edit Assignees" }).click();
    await page.getByRole("checkbox", { name: /Ada Jones/ }).click();
    await page.getByRole("button", { name: "Save Assignees" }).click();
    await expect(
      page.getByRole("button", { name: "Edit Assignees" }),
    ).toBeEnabled();
    await status.selectOption("in-review");
    await expect(status).toHaveValue("in-review");
    await status.selectOption("done");
    await page.getByRole("button", { name: "Mark Done anyway" }).click();
    await expect(row).toHaveCount(0);
    await page.getByRole("button", { name: "Show done (1)" }).click();
    await expect(row).toContainText("Done");
    await expect(ada).toHaveCount(0);
    await page.getByRole("button", { name: "Hide done (1)" }).click();
    await expect(row).toHaveCount(0);
    await progress.selectOption("done");
    await expect(row).toBeVisible();
    await progress.selectOption("");
    scopeChanged = true;
    await page.reload();
    await expect(row).toContainText("Specification changed");
    await manage.click();
    await confirmScope();
    await expect(row).toHaveCount(0);
    await progress.selectOption("done");
    await manage.click();
    await page.getByRole("button", { name: "Reopen" }).click();
    await expect(row).toHaveCount(0);
    await progress.selectOption("");
    await expect(row).toContainText("In progress");
    await row.getByRole("link", { name: "Open story" }).click();
    await page.reload();
    await expect(status).toHaveValue("in-progress");
    await reader.close();
    return;
  }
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
        if (state === "conflict" || state === "changes-requested")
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
    reviewedUndoUntil = new Date(Date.now() + 60000).toISOString();
    revision = "c".repeat(40);
    for (const client of [page, reader]) {
      await client.reload();
      await expect(
        client.getByText("@sam@team.example", { exact: true }),
      ).toBeVisible();
      await expect(client.getByText("Pending delivery review")).toHaveCount(0);
    }
    await expect(status).toHaveValue("in-progress");
    const undo = page.getByRole("button", { name: "Undo delivery change" });
    await expect(undo).toBeVisible();
    await expect(
      reader.getByRole("button", { name: "Undo delivery change" }),
    ).toHaveCount(0);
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
    delivery = { status: "in-progress", assignees: review!.assignees };
    review = undefined;
    revision = "d".repeat(40);
    reviewedUndoUntil = new Date(Date.now() + 60000).toISOString();
    await page.reload();
    await undo.click();
    await expect(
      page.getByRole("link", { name: "Open delivery review" }),
    ).toHaveAttribute("href", /pulls\/2$/);
    await reader.close();
    return;
  }
  await expect(status).toHaveValue("not-started");
  await expect(status).toBeDisabled();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(status).toBeEnabled();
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
  await confirmScope();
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
    cause: "git",
    actor: null,
    at: "2026-12-01T10:04:30Z",
    from: "not-started",
    to: "not-started",
    added: [],
    removed: [],
    scopeChanged: false,
  });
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
  await expect(reader.getByText("Git restored Not started.")).toBeVisible();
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
