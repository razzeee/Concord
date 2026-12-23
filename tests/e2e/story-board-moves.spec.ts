import { expect, test, type Browser, type Page } from "@playwright/test";

async function boards(page: Page, browser: Browser, done = false) {
  test.setTimeout(60_000);
  const peer = await browser.newPage({ viewport: page.viewportSize() });
  const id = "11111111-2222-4333-8444-555555555555";
  const base = `/api/workspaces/${id}`;
  let version = 1;
  const revision = () => String(version).padStart(40, "a");
  const stories = ["Refund a payment", "Export receipts"].map((title, i) => ({
    title,
    id: `story-${i}`,
    path: `context/product/stories/story-${i}.md`,
    type: "story",
    status: "approved",
    authoritative: true,
    priority: { position: i + 1, version: crypto.randomUUID() },
    owners: [],
    capabilities: ["product"],
    errors: [],
    links: [],
    relationships: [],
    properties: {},
    markdown: "Payments",
    delivery: {
      status: "not-started",
      assignees: i ? ["@ada@team.example"] : [],
      pending: false,
    },
  }));
  const refund = stories[0]!;
  if (done) refund.delivery.status = "done";
  const receipts = stories[1]!;
  const state = {
    offline: false,
    review: false,
    reviewer: undefined as string | undefined,
    pause: false,
    lag: undefined as typeof stories | undefined,
    draft: false,
    unrelated: false,
    expired: false,
    lifetime: 60000,
    placementVersion: crypto.randomUUID(),
    undos: [] as unknown[],
  };
  const initial = structuredClone(stories);
  let reviewedUntil: string | undefined;
  const history = new Map<
    string,
    {
      actor: string;
      revision: string;
      before: typeof refund.delivery;
      position: number;
      until?: string;
    }
  >();
  await Promise.all(
    [page, peer].map(async (client) => {
      const actor = client === page ? "Sam" : "Ada";
      await client.route(
        (url) => url.pathname.startsWith("/api/"),
        (route) => {
          const request = route.request();
          const url = new URL(request.url());
          const current = {
            indexedRevision: state.lag ? "a".repeat(39) + "1" : revision(),
            sourceStatus: "current",
            indexStatus: "current",
            filters: { owners: [] },
          };
          if (url.pathname === `${base}/stories/delivery`) {
            const body = request.postDataJSON();
            const story = stories.find((item) => item.path === body.path)!;
            const last = history.get(body.path);
            if (body.action === "undo") state.undos.push(body);
            if (state.offline)
              return route.fulfill({
                status: 503,
                json: {
                  error: {
                    code: "delivery_unavailable",
                    message: "Git is unavailable.",
                  },
                },
              });
            if (last && last.revision > body.baseRevision) {
              const staleMove = state.pause;
              state.pause = false;
              return route.fulfill({
                status: 409,
                json: {
                  error: {
                    code: staleMove ? "move_conflict" : "delivery_conflict",
                    message: staleMove
                      ? "In review, position 2. Last move by Ada."
                      : "Delivery changed.",
                  },
                },
              });
            }
            const before = story.delivery;
            if (
              (body.action === "done" ||
                (body.action === "undo" && last?.before.status === "done")) &&
              !body.confirmOpenWork
            )
              return route.fulfill({
                status: 409,
                json: {
                  error: {
                    code: "open_work",
                    message: "There may still be open work.",
                  },
                },
              });
            if (state.review) {
              state.reviewer ??= actor;
              before.pending = true;
              return route.fulfill({
                json: {
                  revision: "b".repeat(40),
                  reviewUrl: "https://git.example/reviews/1",
                  placementVersion:
                    state.reviewer === actor
                      ? state.placementVersion
                      : undefined,
                },
              });
            }
            if (before.status === "done" && body.action !== "undo")
              expect(body.action).toBe("reopen");
            const status =
              body.action === "reopen" ? "in-progress" : body.action;
            story.delivery =
              body.action === "undo"
                ? last!.before
                : {
                    ...before,
                    status,
                    assignees:
                      body.assignIfUnassigned && !before.assignees.length
                        ? [`@${actor.toLowerCase()}@team.example`]
                        : before.assignees,
                  };
            const position = story.priority.position;
            const anchor = stories.find(
              (item) => item.id === body.placement?.anchor,
            );
            if (anchor || body.action === "undo") {
              story.priority.position = anchor
                ? body.placement.side === "before"
                  ? 1
                  : 2
                : body.placement
                  ? last!.position
                  : 1;
              stories.find((item) => item !== story)!.priority.position =
                3 - story.priority.position;
            }
            story.priority.version = crypto.randomUUID();
            version++;
            history.set(body.path, {
              actor,
              revision: revision(),
              before,
              position,
              until:
                body.action !== "undo"
                  ? new Date(Date.now() + state.lifetime).toISOString()
                  : undefined,
            });
            if (state.unrelated) version++;
            return route.fulfill({
              json: {
                revision: history.get(body.path)!.revision,
                reviewUrl: null,
                placementVersion: body.placement && story.priority.version,
              },
            });
          }
          const story = (state.lag ?? stories).find(
            (item) => item.path === url.searchParams.get("path"),
          );
          const responses: Record<string, unknown> = {
            [`${base}/drafts`]: { drafts: [] },
            [`${base}/stories/drafts`]: {
              drafts: state.draft
                ? [
                    {
                      id: "edit",
                      number: 3,
                      path: refund.path,
                      existing: true,
                      status: "draft",
                      artifact: { ...refund, markdown: "Unpublished term" },
                    },
                  ]
                : [],
            },
            [`${base}/analysis-sessions`]: { sessions: [] },
            [`${base}/pull-requests`]: { pullRequests: [] },
            [`${base}/stories/story-0/browser-checks`]: {
              criteria: [],
              attempts: [],
            },
            "/api/session": {
              user: { id: actor, name: actor, email: `${actor}@example.test` },
            },
            "/api/workspaces": [
              {
                id,
                slug: "atlas",
                name: "Atlas",
                roles: ["engineer"],
                actions: ["workspace.view", "engineering.use", "product.use"],
                capabilities: ["core", "product"],
                contextPublicationMode: "direct",
              },
            ],
            "/api/account/theme": { themePreference: "system" },
            [`${base}/stories/view`]: { view: "board" },
            [`${base}/repositories`]: [
              { kind: "context", revision: revision() },
            ],
            [`${base}/artifacts`]: {
              ...current,
              artifacts:
                url.searchParams.get("type") === "story"
                  ? (state.lag ?? stories)
                      .filter(() => !state.draft || !url.searchParams.get("q"))
                      .map((item) => {
                        const last = history.get(item.path);
                        return !state.lag &&
                          last?.actor === actor &&
                          last.until &&
                          !state.expired
                          ? {
                              ...item,
                              priority: {
                                ...item.priority,
                                reviewedPlacement: {
                                  revision: last.revision,
                                  version: reviewedUntil
                                    ? state.placementVersion
                                    : item.priority.version,
                                  applied:
                                    !reviewedUntil ||
                                    item.priority.version ===
                                      state.placementVersion,
                                  until: last.until,
                                },
                              },
                            }
                          : item;
                      })
                  : [],
            },
            [`${base}/artifact`]: story && {
              ...current,
              backlinks: [],
              incomingRelationships: [],
              outgoingRelationships: [],
              historical: false,
              sourceRevision: revision(),
              artifact: story,
              priorityVersion: story.priority.version,
              delivery: story.delivery,
              deliveryHistory: history.has(story.path)
                ? [
                    {
                      ...history.get(story.path),
                      from: history.get(story.path)!.before.status,
                      to: story.delivery.status,
                      at: "2026-12-01T10:00:00Z",
                      cause: story.delivery.status,
                      added: [],
                      removed: [],
                    },
                  ]
                : [],
            },
          };
          if (
            state.pause &&
            client === page &&
            url.pathname === `${base}/artifacts` &&
            url.searchParams.get("type") === "story"
          )
            return route.fulfill({
              json: {
                ...current,
                indexedRevision: "a".repeat(39) + "1",
                artifacts: initial,
              },
            });
          return route.fulfill({ json: responses[url.pathname] ?? [] });
        },
      );
      await client.goto("/atlas/product");
      await expect(
        client.getByText(done ? "Export receipts" : "Refund a payment", {
          exact: true,
        }),
      ).toBeVisible();
    }),
  );
  const column = (client: Page, name: string) =>
    client.getByRole("region", { name, exact: true });
  const menu = (client: Page, title: string) =>
    client.getByRole("button", { name: `Actions for ${title}` });
  const move = (client: Page, target: string) =>
    client.getByRole("menuitem", { name: `Move to ${target}` });
  function acceptReview(status = "in-review") {
    reviewedUntil = new Date(Date.now() + 60_000).toISOString();
    state.review = false;
    const before = { ...refund.delivery, pending: false };
    refund.delivery = { ...before, status };
    refund.priority.version = state.placementVersion;
    version++;
    history.set(refund.path, {
      actor: "Sam",
      before,
      revision: revision(),
      position: refund.priority.position,
      until: reviewedUntil,
    });
    if (state.unrelated) version++;
  }
  function editCriteria() {
    version++;
    refund.markdown = "Payments with a receipt";
    history.set(refund.path, {
      actor: "Ada",
      revision: revision(),
      before: refund.delivery,
      position: refund.priority.position,
    });
  }
  return {
    peer,
    column,
    menu,
    move,
    refund,
    receipts,
    stories,
    state,
    acceptReview,
    editCriteria,
    revision,
  };
}

test("only the original editor can undo duplicate pending moves without reloading", async ({
  page,
  browser,
}) => {
  const { peer, menu, move, refund, state, acceptReview, column } =
    await boards(page, browser);
  state.review = true;
  await menu(peer, refund.title).click();
  await menu(page, refund.title).click();
  await move(page, "In review").click();
  await expect(
    page.getByText("Move submitted for review", { exact: true }),
  ).toBeVisible();
  await move(peer, "In review").click();
  await expect(
    peer.getByText("Move submitted for review", { exact: true }),
  ).toBeVisible();
  acceptReview();
  await expect(column(peer, "In review").getByText(refund.title)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Undo", exact: true }),
  ).toBeVisible();
  await expect(
    peer.getByRole("button", { name: "Undo", exact: true }),
  ).toHaveCount(0);
  await peer.close();
});

test("Board sends Story searches to the server with delivery enabled", async ({
  page,
  browser,
}) => {
  const { peer } = await boards(page, browser);
  const request = page.waitForRequest(
    (req) =>
      req.url().includes("/artifacts?") &&
      new URL(req.url()).searchParams.get("q") === "Refund",
  );
  await page.getByLabel("Search stories").fill("Refund");
  await page.getByLabel("Search stories").press("Enter");
  expect(
    Object.fromEntries(new URL((await request).url()).searchParams),
  ).toMatchObject({
    type: "story",
    capability: "product",
    storyWork: "true",
    q: "Refund",
  });
  await peer.close();
});

for (const mode of [
  "direct",
  "review",
  "expired",
  "expiring",
  "draft",
  "failed position",
]) {
  test(`Board polls for the original move: ${mode}`, async ({
    page,
    browser,
  }) => {
    const { peer, menu, move, refund, state, acceptReview, column } =
      await boards(page, browser);
    state.unrelated = true;
    state.review = mode === "review" || mode === "failed position";
    state.expired = mode === "expired";
    if (mode === "expiring") state.lifetime = 3500;
    state.draft = mode === "draft" || mode === "failed position";
    if (state.draft) {
      await page.reload();
      await page.getByLabel("Search stories").fill("Unpublished");
      await page.getByLabel("Search stories").press("Enter");
      await expect(page).toHaveURL(/q=Unpublished/);
      await expect(
        page.getByText("Export receipts", { exact: true }),
      ).toHaveCount(0);
    }
    await menu(page, refund.title).click();
    await move(page, "In review").click();
    if (state.review) {
      await expect(page.getByText("Pending delivery review")).toBeVisible();
      acceptReview();
      if (mode === "failed position")
        Object.assign(refund.priority, {
          version: crypto.randomUUID(),
          failedPlacement: state.placementVersion,
        });
    }
    await expect(
      column(page, "In review").getByText(refund.title),
    ).toBeVisible();
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    if (mode === "failed position")
      await expect(
        page.getByText("Card position changed", { exact: true }),
      ).toBeVisible();
    if (mode === "expiring") {
      await expect(undo).toBeVisible();
      await expect(undo).toHaveCount(0, { timeout: 6500 });
    } else if (state.expired || mode === "failed position") {
      await expect(undo).toHaveCount(0);
    } else {
      const version = refund.priority.version;
      await undo.click({ timeout: 6500 });
      await expect
        .poll(() => state.undos)
        .toEqual([
          {
            path: refund.path,
            action: "undo",
            baseRevision: "a".repeat(39) + "2",
            placement: { version },
          },
        ]);
    }
    await peer.close();
  });
}

test("Choose position disables Move when a review becomes pending", async ({
  page,
  browser,
}) => {
  const { peer, menu, move, refund, state } = await boards(page, browser);
  await menu(page, refund.title).click();
  await page.getByRole("menuitem", { name: "Choose position" }).click();
  const submit = page
    .getByRole("dialog")
    .getByRole("button", { name: "Move", exact: true });
  await expect(submit).toBeEnabled();
  state.review = true;
  await menu(peer, refund.title).click();
  await move(peer, "In review").click();
  await expect(submit).toBeDisabled();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await peer.close();
});

for (const entry of ["Choose position", "Drop", "Confirm Done"]) {
  test(`${entry} cannot complete criteria changed during polling`, async ({
    page,
    browser,
  }) => {
    const { peer, menu, refund, revision, editCriteria, column, move } =
      await boards(page, browser);
    const original = revision();
    const dragging = entry === "Drop";
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    if (dragging) {
      await column(page, "Not started")
        .getByRole("listitem")
        .filter({ hasText: refund.title })
        .dispatchEvent("dragstart", { dataTransfer: transfer });
    } else {
      await menu(page, refund.title).click();
      if (entry === "Confirm Done") await move(page, "Done").click();
      else
        await page.getByRole("menuitem", { name: "Choose position" }).click();
    }
    const dialog = page.getByRole("dialog");
    if (!dragging) await expect(dialog).toBeVisible();
    const poll = page.waitForResponse(
      (r) =>
        r.url().includes("/artifacts?") && r.url().includes("storyWork=true"),
    );
    editCriteria();
    await peer.getByRole("link", { name: refund.title, exact: true }).click();
    await expect(
      peer.getByText(refund.markdown, { exact: true }),
    ).toBeVisible();
    await poll;
    const submitted = page.waitForRequest((req) =>
      req.url().endsWith("/stories/delivery"),
    );
    if (dragging)
      await column(page, "Done").dispatchEvent("drop", {
        dataTransfer: transfer,
      });
    else if (entry === "Confirm Done")
      await dialog.getByRole("button", { name: "Mark Done anyway" }).click();
    else {
      await dialog.getByLabel("Column", { exact: true }).selectOption("done");
      await dialog.getByLabel("Position").selectOption("");
      await dialog.getByRole("button", { name: "Move", exact: true }).click();
    }
    expect((await submitted).postDataJSON().baseRevision).toBe(original);
    await expect(
      page.getByText("Not started. Last change by Ada."),
    ).toBeVisible();
    expect(refund.delivery.status).toBe("not-started");
    await peer.close();
  });
}

for (const mode of [
  "direct",
  "review",
  "cancel",
  "stale",
  "retry",
  "leave",
  "mounted",
]) {
  test(`Board Undo after navigation: ${mode}`, async ({ page, browser }) => {
    const { peer, refund, menu, state, acceptReview, revision, editCriteria } =
      await boards(page, browser, true);
    state.review = mode === "review";
    await page.getByRole("button", { name: "Show done (1)" }).click();
    await menu(page, refund.title).click();
    await page.getByRole("menuitem", { name: "Reopen" }).click();
    if (state.review) {
      await expect(page.getByText("Pending delivery review")).toBeVisible();
      acceptReview("in-progress");
      state.review = true;
    }
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await expect(undo).toBeVisible();
    const original = {
      action: "undo",
      path: refund.path,
      baseRevision: revision(),
      placement: { version: refund.priority.version },
    };
    if (mode !== "mounted") {
      await page.getByRole("link", { name: refund.title, exact: true }).click();
      await expect(
        page.getByRole("heading", { name: refund.title }),
      ).toBeVisible();
    }
    if (mode === "leave") {
      await page.getByRole("link", { name: "Werkli", exact: true }).click();
      await expect(page).not.toHaveURL(/atlas/);
      await undo.click();
      await expect(
        page.getByText("Open the original workspace to undo this change."),
      ).toBeVisible();
      expect(state.undos).toEqual([]);
      await peer.close();
      return;
    }
    await undo.click();
    const confirm = page.getByRole("button", { name: "Mark Done anyway" });
    await expect(confirm).toBeVisible();
    expect(state.undos).toEqual([original]);
    if (mode === "cancel") {
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(confirm).toBeHidden();
      expect(state.undos).toEqual([original]);
    } else {
      if (mode === "stale") editCriteria();
      state.offline = mode === "retry";
      await confirm.click();
      if (mode === "retry") {
        await expect(page.getByText("Git is unavailable.")).toBeVisible();
        state.offline = false;
        await page.getByRole("button", { name: "Retry", exact: true }).click();
      }
      if (mode === "stale")
        await expect(
          page.getByText("In progress. Last change by Ada."),
        ).toBeVisible();
      else if (mode === "review")
        await expect(
          page.getByText("Undo submitted for review", { exact: true }),
        ).toBeVisible();
      else if (mode === "mounted")
        await expect(
          page.getByText("Move undone", { exact: true }),
        ).toBeVisible();
      else
        await expect(
          page.getByRole("combobox", { name: "Delivery status", exact: true }),
        ).toHaveValue("done");
      expect(state.undos.at(-1)).toEqual({
        ...original,
        confirmOpenWork: true,
      });
    }
    await peer.close();
  });
}

test("report an accepted status when the chosen neighbor moved", async ({
  page,
  browser,
}) => {
  const { peer, menu, move, refund, state, acceptReview } = await boards(
    page,
    browser,
  );
  state.review = true;
  await menu(page, refund.title).click();
  await move(page, "In review").click();
  await expect(page.getByText("Pending delivery review")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Pending delivery review")).toBeVisible();
  acceptReview();
  Object.assign(refund.priority, {
    version: crypto.randomUUID(),
    failedPlacement: state.placementVersion,
  });
  await expect(
    page.getByText("Card position changed", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Undo", exact: true }),
  ).toHaveCount(0);
  await peer.close();
});

test("offer Undo when the reviewed position reaches both boards", async ({
  page,
  browser,
}) => {
  const { peer, column, menu, move, refund, state, acceptReview } =
    await boards(page, browser);
  state.review = true;
  await menu(page, refund.title).click();
  await move(page, "In review").click();
  await expect(
    column(peer, "Not started").getByText("Pending delivery review"),
  ).toBeVisible();
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Pending delivery review")).toBeVisible();
  acceptReview();
  await expect(column(peer, "In review").getByText(refund.title)).toBeVisible();
  await expect(
    peer.getByRole("button", { name: "Undo", exact: true }),
  ).toHaveCount(0);
  await expect(undo).toBeVisible();
  const request = page.waitForRequest((req) =>
    req.url().endsWith("/stories/delivery"),
  );
  await undo.click();
  expect((await request).postDataJSON()).toMatchObject({
    action: "undo",
    placement: { version: state.placementVersion },
  });
  await expect(
    column(peer, "Not started").getByText(refund.title),
  ).toBeVisible();
  await peer.close();
});

test("choose a destination neighbor from the board menu", async ({
  page,
  browser,
}) => {
  const { peer, menu, move, refund, receipts } = await boards(page, browser);
  await menu(page, receipts.title).click();
  await move(page, "In review").click();
  await expect(
    page.getByRole("region", { name: "In review" }).getByText(receipts.title),
  ).toBeVisible();
  await menu(page, refund.title).press("Enter");
  const choose = page.getByRole("menuitem", { name: "Choose position" });
  await expect(choose).toBeVisible();
  await choose.press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Column", { exact: true }).selectOption("in-review");
  await dialog
    .getByLabel("Position")
    .selectOption({ label: `After ${receipts.title}` });
  const request = page.waitForRequest((req) =>
    req.url().endsWith("/stories/delivery"),
  );
  const version = refund.priority.version;
  await dialog
    .getByRole("button", { name: "Move", exact: true })
    .press("Enter");
  expect((await request).postDataJSON()).toMatchObject({
    action: "in-review",
    placement: {
      version,
      side: "after",
      anchor: receipts.id,
      anchorVersion: receipts.priority.version,
    },
  });
  const column = peer.getByRole("region", { name: "In review" });
  await expect(column.locator("h3")).toHaveText([receipts.title, refund.title]);
  const acceptedVersion = refund.priority.version;
  const undo = page.waitForRequest((req) =>
    req.url().endsWith("/stories/delivery"),
  );
  await page
    .locator('[data-slot="toast-content"]')
    .filter({ hasText: refund.title })
    .getByRole("button", { name: "Undo" })
    .click();
  expect((await undo).postDataJSON()).toMatchObject({
    action: "undo",
    placement: { version: acceptedVersion },
  });
  await expect(column.locator("h3")).toHaveText([receipts.title]);
  if (test.info().project.name === "desktop") {
    const board = page.getByRole("region", { name: "Story board" });
    const source = board
      .getByRole("listitem")
      .filter({ hasText: refund.title });
    const target = board
      .getByRole("listitem")
      .filter({ hasText: receipts.title });
    const drop = page.waitForRequest((req) =>
      req.url().endsWith("/stories/delivery"),
    );
    await source.dragTo(target, { targetPosition: { x: 10, y: 10 } });
    expect((await drop).postDataJSON().placement).toMatchObject({
      side: "before",
      anchor: receipts.id,
    });
    await expect(column.locator("h3")).toHaveText([
      refund.title,
      receipts.title,
    ]);
    await page.reload();
    await expect(
      page.getByRole("region", { name: "In review" }).locator("h3"),
    ).toHaveText([refund.title, receipts.title]);
  }
  await peer.close();
});

test("move a Story, coordinate assigned work and undo across two boards", async ({
  page,
  browser,
}) => {
  const { peer, column, menu, move, refund, receipts } = await boards(
    page,
    browser,
  );
  await menu(page, refund.title).press("Enter");
  await move(page, "In progress").press("Enter");
  await expect(
    column(peer, "In progress").getByLabel("Assignee: @sam@team.example"),
  ).toBeVisible();
  await menu(page, receipts.title).click();
  await move(page, "In progress").click();
  await expect(
    column(peer, "In progress").getByLabel(/^Assignee:/),
  ).toHaveCount(2);
  await page
    .locator('[data-slot="toast-content"]')
    .filter({ hasText: receipts.title })
    .getByRole("button", { name: "Undo" })
    .click();
  await expect(
    column(peer, "Not started").getByText(receipts.title),
  ).toBeVisible();
  await page.reload();
  await expect(
    column(page, "Not started").getByLabel("Assignee: @ada@team.example"),
  ).toBeVisible();
  await peer.close();
});

test("Manage delivery keeps the original position and revision through Done confirmation", async ({
  page,
  browser,
}) => {
  const { peer, menu, refund, editCriteria, revision } = await boards(
    page,
    browser,
  );
  await menu(page, refund.title).click();
  await page.getByRole("menuitem", { name: "Manage delivery" }).click();
  const dialog = page.getByRole("dialog");
  const original = {
    baseRevision: revision(),
    placement: { version: refund.priority.version },
  };
  await dialog
    .getByLabel("Delivery status", { exact: true })
    .selectOption("done");
  const confirm = dialog.getByRole("button", { name: "Mark Done anyway" });
  await expect(confirm).toBeVisible();
  editCriteria();
  refund.priority.version = crypto.randomUUID();
  await page.waitForResponse(
    (res) => res.url().includes("/artifact?") && res.status() === 200,
  );
  const request = page.waitForRequest((req) =>
    req.url().endsWith("/stories/delivery"),
  );
  await confirm.click();
  expect((await request).postDataJSON()).toMatchObject({
    ...original,
    action: "done",
    confirmOpenWork: true,
  });
  await expect(dialog.getByText("Delivery changed.")).toBeVisible();
  expect(refund.delivery.status).toBe("not-started");
  await peer.close();
});

test("the delivery dialog follows the same assignment rule and Undo removes the mover", async ({
  page,
  browser,
}) => {
  const { peer, column, menu, refund, receipts, stories, state } = await boards(
    page,
    browser,
  );
  receipts.priority.position = 1;
  refund.priority.position = 2;
  stories.push({
    ...receipts,
    id: "story-2",
    path: "context/product/stories/story-2.md",
    title: "View balance",
    priority: { position: 3, version: crypto.randomUUID() },
  });
  const ordered = (client: Page) =>
    expect(column(client, "Not started").getByRole("listitem")).toContainText([
      receipts.title,
      refund.title,
      "View balance",
    ]);
  await page.reload();
  await ordered(page);
  await menu(page, refund.title).click();
  await page.getByRole("menuitem", { name: "Manage delivery" }).click();
  const original = refund.priority.version;
  state.lag = structuredClone(stories);
  state.unrelated = true;
  const submitted = page.waitForRequest((req) =>
    req.url().endsWith("/stories/delivery"),
  );
  await page
    .getByRole("dialog")
    .getByLabel("Delivery status", { exact: true })
    .selectOption("in-progress");
  expect((await submitted).postDataJSON().placement).toEqual({
    version: original,
  });
  await page.waitForResponse(
    (res) => res.url().includes("/artifacts?") && res.status() === 200,
  );
  await expect(
    page.getByRole("button", {
      name: "Undo",
      exact: true,
      includeHidden: true,
    }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  state.lag = undefined;
  await expect(
    column(peer, "In progress").getByLabel("Assignee: @sam@team.example"),
  ).toBeVisible();
  const accepted = refund.priority.version;
  const undone = page.waitForRequest((req) =>
    req.url().endsWith("/stories/delivery"),
  );
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  expect((await undone).postDataJSON()).toMatchObject({
    baseRevision: "a".repeat(39) + "2",
    placement: { version: accepted },
  });
  await ordered(peer);
  await expect(
    column(peer, "Not started").getByText("Unassigned"),
  ).toBeVisible();
  await page.reload();
  await ordered(page);
  await expect(
    column(page, "Not started").getByText("Unassigned"),
  ).toBeVisible();
  await peer.close();
});

test("cancel completion, retry a failed move and reopen after dropping onto collapsed Done", async ({
  page,
  browser,
}) => {
  const { peer, column, menu, move, refund, state } = await boards(
    page,
    browser,
  );
  await menu(page, refund.title).click();
  await move(page, "Done").click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(
    column(page, "Not started").getByText(refund.title),
  ).toBeVisible();
  state.offline = true;
  if (test.info().project.name === "desktop") {
    await column(page, "Not started")
      .getByRole("listitem")
      .filter({ hasText: refund.title })
      .dragTo(column(page, "Done"));
  } else {
    await menu(page, refund.title).tap();
    await move(page, "Done").tap();
  }
  await expect(page.getByText("Git is unavailable.")).toBeVisible();
  state.offline = false;
  await page.getByRole("button", { name: "Retry" }).click();
  await page.getByRole("button", { name: "Mark Done anyway" }).click();
  await peer.getByRole("button", { name: "Show done (1)" }).click();
  await menu(peer, refund.title).click();
  await peer.getByRole("menuitem", { name: "Reopen" }).click();
  await expect(
    column(page, "In progress").getByLabel("Assignee: @ada@team.example"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(
    page.getByText("In progress. Last change by Ada."),
  ).toBeVisible();
  await page.reload();
  await expect(
    column(page, "In progress").getByText(refund.title),
  ).toBeVisible();
  await peer.close();
});

test("show the other mover, accept an independent move and leave a review in its original column", async ({
  page,
  browser,
}) => {
  const { peer, column, menu, move, refund, receipts, state, stories } =
    await boards(page, browser);
  state.pause = true;
  await menu(peer, refund.title).click();
  await move(peer, "In review").click();
  await expect(column(peer, "In review").getByText(refund.title)).toBeVisible();
  stories.push({
    ...structuredClone(refund),
    id: "third",
    title: "View balance",
    path: "context/product/stories/third.md",
    priority: { position: 1, version: crypto.randomUUID() },
  });
  refund.priority.position = 2;
  receipts.priority.position = 3;
  await menu(page, receipts.title).click();
  await move(page, "In progress").click();
  await expect(
    column(peer, "In progress").getByText(receipts.title),
  ).toBeVisible();
  await menu(page, refund.title).click();
  await move(page, "In progress").click();
  const conflict = page.getByRole("dialog", { name: "Could not move Story" });
  await expect(conflict).toContainText(
    "In review, position 2. Last move by Ada.",
  );
  await conflict.getByRole("button", { name: "Dismiss" }).click();
  await expect(column(page, "In review").getByRole("listitem")).toContainText([
    "View balance",
    refund.title,
  ]);
  await expect(column(page, "In review").getByText(refund.title)).toBeVisible();
  state.review = true;
  await menu(page, refund.title).click();
  await move(page, "Not started").click();
  await expect(page.getByText("Move submitted for review")).toBeVisible();
  await expect(
    column(peer, "In review").getByText("Pending delivery review"),
  ).toBeVisible();
  await page.reload();
  await expect(
    column(page, "In review").getByText("Pending delivery review"),
  ).toBeVisible();
  await menu(page, refund.title).click();
  await expect(move(page, "In progress")).toHaveCount(0);
  await page.keyboard.press("Escape");
  refund.delivery.pending = false;
  refund.delivery.status = "not-started";
  await expect(
    column(page, "Not started").getByText(refund.title),
  ).toBeVisible();
  await expect(
    column(peer, "Not started").getByText(refund.title),
  ).toBeVisible();
  await peer.close();
});
