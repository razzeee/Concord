import { expect, test } from "@playwright/test";
import { selectComboboxOption } from "./combobox";

test("bulk edits publish one batch and report concurrent draft changes", async ({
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
  const batches: unknown[] = [];
  let review = false;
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
          contextPublicationMode: review ? "forge_review" : "direct",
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
        owners: [user.email],
        status: "approved",
        feature: "payments",
      },
    },
  ]);
  review = true;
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
  await expect(dialog.getByRole("alert")).toContainText("Download invoices");
  await expect(button("Retry failed saves")).toHaveCount(0);
  expect(updated).toHaveLength(2);
  expect(updated[0]).toMatchObject({
    expectedUpdatedAt: drafts[0]!.updatedAt,
    owners: stories[0]!.owners,
    status: "approved",
  });
  await button("Done").click();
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
