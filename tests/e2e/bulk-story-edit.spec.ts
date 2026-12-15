import { expect, test } from "@playwright/test";
import { selectComboboxOption } from "./combobox";

test("bulk edits create separate drafts and report concurrent draft changes", async ({
  page,
}) => {
  const workspaceId = "11111111-2222-4333-8444-555555555555";
  const base = `/api/workspaces/${workspaceId}`;
  const revision = "a".repeat(40);
  const daysAgo = (days: number) =>
    new Date(Date.now() - days * 86_400_000).toISOString();
  const user = {
    id: "aaaaaaaa-2222-4333-8444-555555555555",
    name: "Sam Lee",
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
  const created: unknown[] = [];
  const updated: unknown[] = [];
  await page.route("/api/**", async (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    if (pathname === `${base}/drafts` && request.method() === "POST") {
      created.push(request.postDataJSON());
      if (created.length === 2) return route.abort("connectionreset");
      return route.fulfill({ json: drafts[created.length === 1 ? 0 : 1] });
    }
    if (request.method() === "PATCH") {
      updated.push(request.postDataJSON());
      if (pathname.endsWith(drafts[1]!.id))
        return route.fulfill({
          status: 409,
          json: {
            code: "draft_changed",
            message: "Another editor saved changes.",
          },
        });
      return route.fulfill({ json: drafts[0] });
    }
    const responses: Record<string, unknown> = {
      "/api/session": { user },
      "/api/account/theme": { themePreference: "system" },
      "/api/workspaces": [
        {
          id: workspaceId,
          slug: "atlas",
          name: "Atlas",
          archivedAt: null,
          actions: ["workspace.view", "product.use"],
          roles: ["product_owner"],
          capabilities: ["core", "product"],
        },
      ],
      [`${base}/repositories`]: [{ kind: "context", revision }],
      [`${base}/stories/drafts`]: { drafts },
      [`${base}/drafts`]: { drafts },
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
  await page.goto("/atlas/product");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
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
    dialog.getByRole("button", { name: "Save drafts" }),
  ).toBeDisabled();
  await dialog.getByLabel("Artifact status").selectOption("approved");
  await expect(button("Save 2 drafts")).toBeEnabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(created).toHaveLength(0);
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
  await button("Save 2 drafts").click();
  await expect(dialog).toContainText("Saved 1 of 2 drafts");
  expect(created).toHaveLength(2);
  await button("Retry failed saves").click();
  await expect(dialog).toBeHidden();
  expect(created).toHaveLength(3);
  expect(created[1]).toMatchObject({ requestId: expect.any(String) });
  expect(created[2]).toEqual(created[1]);
  for (const [index, story] of stories.slice(0, 2).entries()) {
    expect(created[index]).toMatchObject({
      existing: true,
      path: story.path,
      baseRevision: revision,
      artifact: {
        id: story.id,
        markdown: story.markdown,
        owners: [user.email],
        status: "approved",
        relationships: [
          ...story.relationships,
          { type: "part-of", target: "payments" },
        ],
      },
    });
  }
  await page.getByRole("tab", { name: /Drafts/ }).click();
  await expect(sort).toHaveValue("updated");
  await sort.selectOption("newest");
  await expect(titles.first()).toHaveText("Download invoices");
  await sort.selectOption("updated");
  await expect(titles.first()).toHaveText("Email receipts");
  await button("Select stories").click();
  await button("Select all").click();
  await button("Edit selected (2)").click();
  await dialog.getByLabel("Artifact status").selectOption("approved");
  await button("Save 2 drafts").click();
  await expect(dialog).toContainText("Saved 1 of 2 drafts");
  await expect(dialog.getByRole("alert")).toContainText("Download invoices");
  await expect(button("Retry failed saves")).toHaveCount(0);
  expect(updated).toHaveLength(2);
  expect(updated[0]).toMatchObject({
    expectedUpdatedAt: drafts[0]!.updatedAt,
    owners: stories[0]!.owners,
    status: "approved",
  });
  await button("Done").click();
});
