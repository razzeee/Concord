import { expect, test } from "@playwright/test";

const workspaceId = "2ec2e12b-826b-4eb8-a51b-49912c035be1";
const draftId = "2ec2e12b-826b-4eb8-a51b-49912c035be2";
const draftNumber = 1;
const base = `/api/workspaces/${workspaceId}`;
const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Crypto.prototype, "randomUUID", { value: undefined });
  });
  const responses: Record<string, unknown> = {
    "/api/session": {
      user: {
        name: "Author",
        email: "author@example.com",
        isAdministrator: false,
      },
    },
    "/api/account/theme": { themePreference: "system" },
    "/api/workspaces": [
      {
        id: workspaceId,
        name: "Product workspace",
        slug: "product-workspace",
        roles: ["admin"],
        capabilities: ["core", "product", "delivery"],
        actions: ["workspace.view", "product.use", "delivery.use"],
      },
    ],
    [`${base}/artifacts`]: { artifacts: [] },
    [`${base}/pull-requests`]: { pullRequests: [] },
    [`${base}/stories/drafts`]: { drafts: [] },
    [`${base}/repositories`]: [
      { kind: "context", status: "current", revision: "a".repeat(40) },
    ],
  };
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    (route) => {
      const path = new URL(route.request().url()).pathname;
      if (
        [`${base}/stories/drafts`, `${base}/impact-reports/drafts`].includes(
          path,
        ) &&
        route.request().method() === "POST"
      ) {
        return route.fulfill({
          status: 201,
          json: { id: draftId, number: draftNumber },
        });
      }
      if (path === `${base}/drafts/${draftNumber}`)
        return route.fulfill({
          status: 404,
          json: { error: { message: "Draft not found" } },
        });
      return route.fulfill({ json: responses[path] ?? [] });
    },
  );
});

test("creates a story draft when the browser lacks crypto.randomUUID", async ({
  page,
}) => {
  await page.goto("/product-workspace/product");
  const create = page.locator("#start-story");
  await expect(create).toBeEnabled();
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url().endsWith(`${base}/stories/drafts`) &&
        response.request().method() === "POST",
    ),
    create.click(),
  ]);
  expect(response.request().postDataJSON().requestId).toMatch(uuid);
  await expect(page).toHaveURL(new RegExp(`/drafts/${draftNumber}$`));
});

test("animates publication confirmed by a refresh but not on reopening", async ({
  page,
}) => {
  let status = "publishing";
  await page.route(`**${base}/drafts/${draftNumber}`, (route) =>
    route.fulfill({
      json: {
        id: draftId,
        number: draftNumber,
        status,
        path: "context/product/stories/refund-receipt.md",
        artifact: { type: "story", title: "Send a refund receipt" },
        publishedRevision: status === "published" ? "a".repeat(40) : null,
      },
    }),
  );
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(`/product-workspace/drafts/${draftNumber}`);
  await expect(page.getByText(/Your request is processing/)).toBeVisible();
  status = "published";
  const check = page
    .getByRole("alert")
    .filter({ hasText: "Changes published" })
    .locator("svg path");
  await expect(check).toHaveCSS("animation-name", "publication-check");
  await page.reload();
  await expect(check).toHaveCSS("animation-name", "none");
});

test("saves a requirement impact draft when the browser lacks crypto.randomUUID", async ({
  page,
}) => {
  const path = "context/product/requirements/refunds.md";
  const before = { path, revision: "a".repeat(40), text: "Limit each refund." };
  const after = {
    path,
    revision: "b".repeat(40),
    text: "Limit cumulative refunds.",
  };
  const latest = {
    path,
    revision: "c".repeat(40),
    text: "Limit refunds per invoice.",
  };
  await page.route(`**${base}/artifact?*`, (route) =>
    route.fulfill({
      json: {
        artifact: {
          id: "refunds",
          type: "requirement",
          path,
          title: "Refund limit",
          status: "active",
          authoritative: true,
          owners: ["author@example.com"],
          properties: {},
          markdown: after.text,
          links: [],
        },
        indexedRevision: after.revision,
        indexStatus: "current",
        sourceStatus: "current",
        backlinks: [],
        incomingRelationships: [],
        outgoingRelationships: [],
      },
    }),
  );
  await page.route(`**${base}/requirements/refunds/revisions`, (route) =>
    route.fulfill({ json: [before.revision, after.revision, latest.revision] }),
  );
  await page.route(`**${base}/requirements/refunds/impact`, (route) => {
    const selected =
      route.request().postDataJSON().after === latest.revision ? latest : after;
    return route.fulfill({
      json: {
        contextConnectionId: workspaceId,
        before,
        after: selected,
        change: {
          explanation: "The limit now applies cumulatively.",
          beforeExcerpt: before.text,
          afterExcerpt: selected.text,
        },
        features: [],
        relatedArtifacts: [],
        deletedArtifacts: [],
        notes: [],
      },
    });
  });

  const save = page.getByRole("button", {
    name: "Save impact report as draft",
  });
  for (const selected of [after, latest]) {
    await page.goto(`/product-workspace/artifacts/${path}`);
    await page.getByLabel("Before revision").selectOption(before.revision);
    await page.getByLabel("After revision").selectOption(selected.revision);
    await page
      .getByRole("button", { name: "Compare requirement revisions" })
      .click();
    const [response] = await Promise.all([
      page.waitForResponse(`**${base}/impact-reports/drafts`),
      save.click(),
    ]);
    const body = response.request().postDataJSON();
    expect(body.target).toBe("refunds");
    for (const version of [before, selected]) {
      expect(body.markdown).toContain(version.text);
      expect(body.markdown).toContain(version.revision);
    }
    await expect(page).toHaveURL(new RegExp(`/drafts/${draftNumber}$`));
  }
});
