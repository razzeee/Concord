import { expect, test, type Page } from "@playwright/test";
import { selectComboboxOption } from "./combobox";

async function setup(page: Page) {
  const workspaceId = "11111111-2222-4333-8444-555555555555";
  const base = `/api/workspaces/${workspaceId}`;
  const revision = "a".repeat(40);
  const daysAgo = (days: number) =>
    new Date(Date.now() - days * 86_400_000).toISOString();
  const user = {
    id: "aaaaaaaa-2222-4333-8444-555555555555",
    name: "Sam Lee",
    handle: "@sam@team.example",
    email: "sam@example.com",
  };
  const stories = [
    "Email receipts",
    "Download invoices",
    "View payment history",
  ].map((title, index) => ({
    id: `story-${index}`,
    title,
    storyDates: {
      createdAt: daysAgo(10 - index),
      updatedAt: daysAgo(index + 2),
    },
    type: "story",
    status: index === 2 ? "approved" : "proposed",
    path: `context/product/stories/story-${index}.md`,
    owners: ["lee@example.com"],
    authoritative: true,
    capabilities: ["product"],
    properties: {},
    markdown: `## Description\n${title}`,
    errors: [],
    links: [],
    relationships: [{ type: "depends-on", target: "billing" }],
  }));
  const drafts = stories.slice(0, 2).map((artifact, index) => ({
    id: `11111111-2222-4333-8444-55555555555${index}`,
    number: index + 1,
    status: "draft",
    artifact,
    path: artifact.path,
    baseRevision: revision,
    createdAt: daysAgo(6 - index),
    updatedAt: daysAgo(index + 1),
  }));
  const batches: unknown[] = [];
  let review = false;
  let canEdit = true;
  const updated: unknown[] = [];
  await page.route("/api/**", async (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    if (pathname === `${base}/drafts` && request.method() === "POST") {
      throw new Error("Published stories must not create drafts");
    }
    if (pathname === `${base}/stories/bulk-edit`) {
      batches.push(request.postDataJSON());
      return route.fulfill({
        json: {
          revision: "b".repeat(40),
          reviewUrl: review ? "https://example.com/reviews/1" : null,
        },
      });
    }
    if (request.method() === "PATCH") {
      updated.push(request.postDataJSON());
      if (pathname.endsWith(drafts[1]!.id))
        return route.fulfill({
          status: 409,
          json: {
            error: {
              code: "draft_changed",
              requestId: "req-1",
              message:
                "Another editor saved changes. Compare them before saving yours.",
            },
          },
        });
      return route.fulfill({ json: drafts[0] });
    }
    const responses: Record<string, unknown> = {
      "/api/session": { user },
      [`${base}/member-identities`]: [user],
      "/api/account/theme": { themePreference: "system" },
      "/api/workspaces": [
        {
          id: workspaceId,
          slug: "atlas",
          name: "Atlas",
          contextPublicationMode: review ? "forge_review" : "direct",
          archivedAt: null,
          actions: canEdit
            ? ["workspace.view", "product.use"]
            : ["workspace.view"],
          roles: canEdit ? ["product_owner"] : ["viewer"],
          capabilities: ["core", "product"],
        },
      ],
      [`${base}/repositories`]: [{ kind: "context", revision }],
      [`${base}/stories/drafts`]: { drafts },
      [`${base}/drafts`]: { drafts },
      [`${base}/drafts/2`]: {
        ...drafts[1],
        artifact: { ...stories[1], title: "Download paid invoices" },
      },
      [`${base}/artifacts`]: {
        indexedRevision: revision,
        indexStatus: "current",
        artifacts:
          searchParams.get("type") === "feature"
            ? [
                {
                  ...stories[0],
                  type: "feature",
                  id: "payments",
                  title: "Payments",
                  path: "context/product/features/payments.md",
                },
              ]
            : stories,
      },
    };
    return route.fulfill({ json: responses[pathname] ?? [] });
  });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  return {
    base,
    stories,
    drafts,
    batches,
    updated,
    button,
    user,
    revision,
    useReview: () => {
      review = true;
    },
    setEditAccess: (allowed: boolean) => {
      canEdit = allowed;
    },
  };
}

test("map one legacy owner without matching names or remote Handles", async ({
  page,
}) => {
  const { button, user, batches } = await setup(page);
  await page.goto("/atlas/product");
  await button("Select stories").click();
  await page.getByRole("checkbox", { name: "Select Email receipts" }).click();
  await button("Edit selected (1)").click();
  const dialog = page.getByRole("dialog");
  const member = dialog.getByRole("button", {
    name: /Sam Lee @sam@team.example/,
  });
  const input = dialog.getByLabel("Replace owners");
  for (const owner of ["Lee, Sam", "Sam Lee", "@sam@remote.example"]) {
    await input.fill(owner);
    await input.press("Enter");
  }
  await expect(member).toHaveAttribute("aria-pressed", "false");
  await member.click();
  await member.click();
  await expect(member).toHaveAttribute("aria-pressed", "false");
  await dialog
    .getByLabel("Map Sam Lee to a personal Handle")
    .selectOption(user.handle);
  await expect(member).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: /Publish 1 story/ }).click();
  expect(batches[0]).toMatchObject({
    changes: { owners: ["Lee, Sam", user.handle, "@sam@remote.example"] },
  });
});

test("bulk edits publish one batch and report concurrent draft changes", async ({
  page,
}) => {
  const {
    base,
    stories,
    drafts,
    batches,
    updated,
    button,
    user,
    revision,
    useReview,
  } = await setup(page);
  await page.goto("/atlas/product");
  const sort = page.getByLabel("Sort stories");
  const titles = page.getByRole("link", {
    name: /^(Email receipts|Download invoices|View payment history)$/,
  });
  await expect(sort).toHaveValue("updated");
  await expect(titles.first()).toHaveText("Email receipts");
  await sort.selectOption("newest");
  await expect(titles.first()).toHaveText("View payment history");
  await page.reload();
  await expect(sort).toHaveValue("newest");
  await sort.selectOption("oldest");
  await expect(titles.first()).toHaveText("Email receipts");
  await sort.selectOption("az");
  await expect(titles.first()).toHaveText("Download invoices");
  await sort.selectOption("za");
  await expect(titles.first()).toHaveText("View payment history");
  const search = page.getByPlaceholder("Search stories...");
  await search.fill("payment");
  await search.press("Enter");
  await expect(sort).toHaveValue("relevance");
  await button("Clear").click();
  await expect(sort).toHaveValue("updated");
  await button("Select stories").click();
  await button("Cancel selection").click();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await button("Select stories").click();
  await button("Select all").click();
  await button("Edit selected (3)").click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("button", { name: "Publish changes" }),
  ).toBeDisabled();
  await dialog.getByLabel("Artifact status").selectOption("approved");
  await expect(button("Publish 2 stories")).toBeEnabled();
  await expect(
    dialog.getByRole("listitem").filter({ hasText: "View payment history" }),
  ).toContainText("Unchanged");
  await dialog.getByLabel("Artifact status").selectOption("");
  await expect(dialog.getByText("Unchanged")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(batches).toHaveLength(0);
  await button("Deselect all").click();
  await expect(button("Edit selected (0)")).toBeDisabled();
  await page.getByRole("checkbox", { name: "Select Email receipts" }).click();
  await page
    .getByRole("checkbox", { name: "Select Download invoices" })
    .click();
  await button("Edit selected (2)").click();
  await dialog.getByLabel("Artifact status").selectOption("approved");
  await selectComboboxOption(dialog.getByLabel("Parent feature"), "payments");
  await dialog.getByRole("button", { name: /Sam Lee/ }).click();
  await expect(dialog.getByText("View payment history")).toHaveCount(0);
  await button("Publish 2 stories").click();
  await expect(dialog).toBeHidden();
  const paths = stories.slice(0, 2).map((story) => story.path);
  expect(batches).toEqual([
    {
      baseRevision: revision,
      publicationMode: "direct",
      paths,
      changes: {
        owners: [user.handle],
        status: "approved",
        feature: "payments",
      },
    },
  ]);
  useReview();
  await page.reload();
  await button("Select stories").click();
  await button("Select all").click();
  await button("Edit selected (3)").click();
  await dialog.getByLabel("Artifact status").selectOption("approved");
  await button("Request review").click();
  await expect(
    dialog.getByRole("link", { name: "Open review" }),
  ).toHaveAttribute("href", "https://example.com/reviews/1");
  expect(batches).toHaveLength(2);
  expect(batches[1]).toMatchObject({ publicationMode: "forge_review", paths });
  await button("Done").click();
  await button("Select stories").click();
  await page.getByLabel("Bulk edit target").selectOption("changes");
  await button("Select all").click();
  await button("Edit selected (2)").click();
  await dialog.getByLabel("Artifact status").selectOption("approved");
  await button("Update 2 stories").click();
  await expect(dialog).toContainText("Updated 1 of 2 stories");
  await expect(
    dialog.getByRole("link", { name: "Download invoices" }),
  ).toHaveAttribute("href", /\/atlas\/drafts\/2(\?|$)/);
  await expect(dialog.getByRole("alert")).not.toContainText("Email receipts");
  await expect(dialog.getByRole("alert")).toContainText(
    "Another editor saved changes.",
  );
  await expect(button("Retry failed saves")).toHaveCount(0);
  expect(updated).toHaveLength(2);
  expect(updated[0]).toMatchObject({
    expectedUpdatedAt: drafts[0]!.updatedAt,
    owners: stories[0]!.owners,
    status: "approved",
  });
  await button("Done").click();
  for (let index = stories.length; index < 80; index++) {
    stories.push({
      ...stories[0]!,
      id: `extra-${index}`,
      path: `context/product/stories/extra-${index}.md`,
      title: `Extra story ${index}`,
    });
  }
  await page.reload();
  await button("Select stories").click();
  await button("Select all").click();
  await button("Edit selected (80)").click();
  const selection = dialog.getByRole("list", { name: "Selected stories" });
  await expect(selection.getByRole("listitem").first()).toHaveAttribute(
    "aria-setsize",
    "80",
  );
  expect(await selection.getByRole("listitem").count()).toBeLessThan(80);
  await selection.press("End");
  await expect
    .poll(() =>
      selection.evaluate((list) =>
        Math.abs(list.scrollHeight - list.clientHeight - list.scrollTop),
      ),
    )
    .toBeLessThanOrEqual(1);
  await expect(selection.getByRole("listitem").last()).toHaveAttribute(
    "aria-posinset",
    "80",
  );
  await selection.press("Home");
  await expect(selection.getByRole("listitem").first()).toHaveAttribute(
    "aria-posinset",
    "1",
  );
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.route(`**${base}/artifacts*`, (route) =>
    route.fulfill({
      status: 503,
      json: { error: { code: "unavailable", message: "Index unavailable" } },
    }),
  );
  await page.reload();
  await expect(page.getByText("Could not load stories")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Email receipts" }),
  ).toHaveAttribute("href", /\/drafts\/1$/);
});

test("an empty published list waits for unpublished changes before offering a first story", async ({
  page,
}) => {
  const { base, stories, drafts, button } = await setup(page);
  stories.length = 0;
  await page.route(`**${base}/stories/drafts`, (route) =>
    route.fulfill({
      status: 503,
      json: { error: { message: "Drafts unavailable." } },
    }),
  );
  await page.goto("/atlas/product");
  await expect(
    page.getByText("Could not load unpublished changes"),
  ).toBeVisible();
  await expect(page.getByText("No stories yet")).toHaveCount(0);
  await page.unroute(`**${base}/stories/drafts`);
  await button("Retry").click();
  await expect(
    page.getByRole("link", { name: "Email receipts" }),
  ).toBeVisible();
  drafts.length = 0;
  await page.reload();
  await expect(page.getByText("No stories yet")).toBeVisible();
});

test("an offline review waits for an explicit retry and a lost reply blocks duplicates", async ({
  page,
}) => {
  const { base, button, useReview } = await setup(page);
  useReview();
  let requests = 0;
  await page.route(`**${base}/stories/bulk-edit`, (route) => {
    requests++;
    return route.abort("connectionreset");
  });
  await page.goto("/atlas/product");
  await button("Select stories").click();
  await button("Select all").click();
  await button("Edit selected (3)").click();
  await page.getByLabel("Artifact status").selectOption("approved");
  await page.context().setOffline(true);
  const dialog = page.getByRole("dialog");
  await expect(button("Request review")).toBeDisabled();
  await expect(dialog.getByRole("alert")).toContainText("Reconnect");
  await page.context().setOffline(false);
  await expect(button("Request review")).toBeEnabled();
  await expect(dialog.getByLabel("Artifact status")).toHaveValue("approved");
  expect(requests).toBe(0);
  await button("Request review").click();
  await expect(dialog.getByRole("alert")).toContainText("Check open reviews");
  await expect(button("Request review")).toBeDisabled();
  expect(requests).toBe(1);
  await button("Cancel").click();
  await expect(dialog).toBeHidden();
});

async function updateDrafts(page: Page) {
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page.goto("/atlas/product");
  await button("Select stories").click();
  await page.getByLabel("Bulk edit target").selectOption("changes");
  await button("Select all").click();
  await button("Edit selected (2)").click();
  await page.getByLabel("Artifact status").selectOption("approved");
  await button("Update 2 stories").click();
  return page.getByRole("dialog");
}

test("losing edit access during a save stops the rest of the batch", async ({
  page,
}) => {
  const { base, drafts, updated, setEditAccess } = await setup(page);
  const reply = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  await page.route(`**${base}/drafts/${drafts[0]!.id}`, async (route) => {
    started.resolve();
    await reply.promise;
    await route.fulfill({ json: drafts[0] });
  });
  const dialog = await updateDrafts(page);
  await started.promise;
  setEditAccess(false);
  await expect(dialog).toBeHidden({ timeout: 10000 });
  const completed = page.waitForResponse(
    (response) => response.request().method() === "PATCH",
  );
  reply.resolve();
  await completed;
  setEditAccess(true);
  await expect(
    page.getByRole("button", { name: "Select stories" }),
  ).toBeVisible({ timeout: 10000 });
  expect(updated).toHaveLength(0);
});

test("retry keeps the original version and skips a concurrent edit", async ({
  page,
}) => {
  const { base, button, drafts, updated } = await setup(page);
  const attempts: unknown[] = [];
  await page.route(`**${base}/drafts/${drafts[0]!.id}`, (route) => {
    attempts.push(route.request().postDataJSON());
    if (attempts.length === 1) return route.abort("connectionreset");
    return route.fulfill({ json: drafts[0] });
  });
  const dialog = await updateDrafts(page);
  await expect(dialog).toContainText("Could not confirm the save.");
  await button("Retry failed saves").click();
  await expect(dialog).toContainText("Updated 1 of 2 stories");
  await expect(dialog).toContainText("Another editor saved changes.");
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
  expect(attempts[1]).toMatchObject({
    expectedUpdatedAt: drafts[0]!.updatedAt,
  });
  expect(updated).toHaveLength(1);
  await expect(button("Retry failed saves")).toHaveCount(0);
  await dialog.getByRole("link", { name: "Download invoices" }).press("Enter");
  await expect(page).toHaveURL(/\/atlas\/drafts\/2$/);
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "Download paid invoices",
  );
});

for (const status of [401, 403]) {
  test(`bulk saves stop after ${status}`, async ({ page }) => {
    const { base, button } = await setup(page);
    let attempts = 0;
    await page.route(`**${base}/drafts/*`, (route) => {
      attempts++;
      return route.fulfill({
        status,
        json: {
          error: {
            message:
              status === 401 ? "Sign in again." : "Editing access revoked.",
          },
        },
      });
    });
    const dialog = await updateDrafts(page);
    await expect(dialog).toContainText("Updated 0 of 2 stories");
    expect(attempts).toBe(1);
    await expect(dialog.getByRole("alert")).toContainText(
      "Download invoices: Not attempted",
    );
    await expect(button("Retry failed saves")).toHaveCount(0);
  });
}
