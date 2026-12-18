import { expect, test, type Page } from "@playwright/test";

const secondary = "e702ed96-1052-47bf-9132-242e005587ec";
const createdAt = "2026-11-30T09:30:00Z";
const updatedAt = "2026-12-03T16:45:00Z";
const ownerId = "b1629929-ba6a-4db4-b632-4d719a660501";

async function openOverview(
  page: Page,
  scenario: "outage" | "request error" | "not connected" | "empty" | "recent",
  { product = false, engineer = true, showAvatars = false } = {},
) {
  const id = "2ec2e12b-826b-4eb8-a51b-49912c035be1";
  const base = `/api/workspaces/${id}`;
  const actor = {
    id: ownerId,
    name: "Ada Lovelace",
  };
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const { pathname, searchParams } = new URL(route.request().url());
      const fullName =
        searchParams.get("connectionId") === secondary
          ? "team/mobile"
          : searchParams.get("repositoryKind") === "context"
            ? "team/docs"
            : "team/web";
      if (pathname === `${base}/pull-requests` && scenario === "request error")
        return route.fulfill({ status: 503, json: {} });
      if (showAvatars && pathname === `${base}/avatars/${actor.id}`) {
        return route.fulfill({
          contentType: "image/png",
          body: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS+kAAAAASUVORK5CYII=",
            "base64",
          ),
        });
      }
      const responses: Record<string, unknown> = {
        "/api/session": {
          user: { name: "Engineer", email: "eng@example.com" },
        },
        "/api/workspaces": [
          {
            id,
            name: "Storefront",
            slug: "storefront",
            roles: [engineer ? "engineer" : "viewer"],
            capabilities: product
              ? ["core", "product", "delivery"]
              : ["core", "delivery"],
            actions: engineer
              ? ["workspace.view", "engineering.use", "delivery.use"]
              : ["workspace.view"],
          },
        ],
        [`${base}/repositories`]: [
          {
            id: "5a95368d-d0c5-446c-9d6a-d88d0f9fefb4",
            kind: "context",
            status: "current",
          },
          {
            id: "9ab530eb-c54a-420a-af18-879c14249707",
            kind: "primary_application",
            status: "current",
            provider: { fullName: "team/web" },
          },
          {
            id: secondary,
            kind: "application",
            sourceGeneration: 2,
            provider: { fullName: "team/mobile" },
          },
        ],
        [`${base}/agents`]: [{ enabled: true }],
        [`${base}/member-identities`]: showAvatars ? [actor] : [],
        [`${base}/artifacts`]: {
          artifacts:
            showAvatars && searchParams.get("type") === "story"
              ? [
                  {
                    id: "story-checkout",
                    title: "Check out",
                    path: "context/product/stories/story-checkout.md",
                    status: "approved",
                    owners: [actor.id],
                    relationships: [],
                    errors: [],
                  },
                ]
              : [],
        },
        [`${base}/activity`]: showAvatars
          ? [
              {
                id: 1,
                action: "context_draft.published",
                actor,
                createdAt: new Date().toISOString(),
                outcome: "succeeded",
                metadata: {},
              },
            ]
          : [],
        [`${base}/penpot/sources`]: { sources: [] },
        [`${base}/pull-requests`]: {
          ...(scenario === "not connected"
            ? {
                provider: null,
                repositoryFullName: null,
                repositoryUrl: null,
              }
            : {
                provider: "forgejo",
                repositoryFullName: fullName,
                repositoryUrl: `https://forge.example/${fullName}`,
              }),
          delivery: { unavailable: scenario === "outage" },
          pullRequests:
            scenario === "recent" && fullName !== "team/mobile"
              ? (fullName === "team/docs"
                  ? ["open"]
                  : ["open", "closed", "merged"]
                ).map((state, index) => ({
                  number: index + 1,
                  title: `Change ${index + 1}`,
                  state,
                  headRef: "topic",
                  url: `https://forge.example/team/web/pulls/${index + 1}`,
                  createdAt,
                  updatedAt,
                }))
              : fullName === "team/mobile" &&
                  searchParams.get("include") === "41"
                ? [
                    {
                      number: 41,
                      title: "Older mobile change",
                      state: "closed",
                      headRef: "mobile",
                      baseRef: "main",
                      url: "https://forge.example/team/mobile/pulls/41",
                    },
                  ]
                : [],
        },
        [`${base}/pull-requests/3/diff`]: { changedFiles: [], diff: "" },
        [`${base}/pull-requests/41/diff`]: { changedFiles: [], diff: "" },
      };
      return route.fulfill({ json: responses[pathname] ?? [] });
    },
  );
  await page.goto("/storefront");
  const card = page.getByRole("link", { name: /Recent open pull requests/ });
  await expect(card).toHaveAccessibleDescription(
    /latest 30 pull requests in the primary application repository team\/web/,
  );
  await expect(card).toHaveAttribute("href", "/storefront/delivery");
  const count = card.locator('[data-slot="card-title"]');
  return { card, count };
}

for (const scenario of ["outage", "request error"] as const) {
  test(`Overview reports unavailable pull requests: ${scenario}`, async ({
    page,
  }) => {
    const { card, count } = await openOverview(page, scenario);
    await expect(count).toHaveText("Unavailable");
    await expect(page.getByText(/Could not check pull requests/)).toBeVisible();
    await expect(page.getByText(/all caught up/)).toHaveCount(0);
    if (scenario === "outage") {
      await card.click();
      await expect(
        page.getByText("Could not load pull requests from Forgejo"),
      ).toBeVisible();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        "Recent pull requests",
      );
      await expect(
        page.getByText("No recent pull requests", { exact: true }),
      ).toHaveCount(0);
    }
  });
}
test("Overview reports a disconnected primary application", async ({
  page,
}) => {
  const { count } = await openOverview(page, "not connected");
  await expect(count).toHaveText("Not connected");
  await expect(
    page.getByText(/the primary application repository is not connected/),
  ).toBeVisible();
});
test("Filter recent pull requests by state and return from a review", async ({
  page,
}) => {
  const { card } = await openOverview(page, "recent");
  await card.click();
  const tabs = page.getByRole("tablist", { name: "Pull request state" });
  const rows = page.getByRole("link", { name: /^Change \d / });
  const heading = page.getByRole("heading", { level: 1 });
  await expect(rows).toHaveCount(3);
  for (const [index, state] of ["Open", "Closed", "Merged"].entries()) {
    await tabs.getByRole("tab", { name: state }).click();
    await expect(heading).toHaveAccessibleName("Recent pull requests 1");
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(`Change ${index + 1}`);
  }
  await rows.click();
  await page
    .getByRole("link", { name: "Back to recent pull requests" })
    .click();
  await expect(
    tabs.getByRole("tab", { name: "Merged", selected: true }),
  ).toBeVisible();
  await expect(rows).toHaveCount(1);
  await tabs.getByRole("tab", { name: "All" }).click();
  await expect(heading).toHaveAccessibleName("Recent pull requests 3");
  await expect(rows).toHaveCount(3);
  await tabs.getByRole("tab", { name: "Closed" }).click();
  await page
    .getByRole("combobox", { name: "Repository under review" })
    .selectOption("context");
  await expect(page.getByText("No recent closed pull requests")).toBeVisible();
  await page
    .getByRole("link", { name: "Show all recent pull requests" })
    .click();
  await expect(
    tabs.getByRole("tab", { name: "All", selected: true }),
  ).toBeVisible();
  await expect(rows).toHaveCount(1);
  await expect(page.getByText("team/docs", { exact: true })).toBeVisible();
});
test("Recent pull requests show creation and last update dates", async ({
  page,
}) => {
  const { card } = await openOverview(page, "recent");
  await card.click();
  await page
    .getByRole("combobox", { name: "Repository under review" })
    .selectOption("context");
  await expect(page.getByText("team/docs", { exact: true })).toBeVisible();
  const row = page.getByRole("link", { name: /^Change 1 / });
  const created = row.getByText(/^Created /);
  const updated = row.getByText(/^Last updated /);
  await expect(created).toBeVisible();
  await expect(updated).toBeVisible();
  await expect(created.locator("time")).toHaveAttribute("datetime", createdAt);
  await expect(updated.locator("time")).toHaveAttribute("datetime", updatedAt);
});
test("Overview leads to the secondary repository's forge list and pinned review", async ({
  page,
}) => {
  const { card, count } = await openOverview(page, "recent");
  await expect(count).toHaveText("1");
  await card.click();
  await page
    .getByRole("combobox", { name: "Repository under review" })
    .selectOption(secondary);
  await expect(page).toHaveURL(new RegExp(`connectionId=${secondary}`));
  await page.getByRole("button", { name: "Repository actions" }).click();
  await expect(
    page.getByRole("menuitem", {
      name: "Open all pull requests in Forgejo",
    }),
  ).toHaveAttribute("href", "https://forge.example/team/mobile/pulls");
  await page.keyboard.press("Escape");
  const pinned = new URL(page.url());
  pinned.searchParams.set("pr", "41");
  pinned.searchParams.set(
    "prUrl",
    "https://forge.example/team/mobile/pulls/41",
  );
  await page.goto(pinned.href);
  await expect(
    page.getByRole("heading", { name: "#41 Older mobile change" }),
  ).toBeVisible();
  await page
    .getByRole("link", { name: "Back to recent pull requests" })
    .click();
  await expect(
    page.getByRole("combobox", { name: "Repository under review" }),
  ).toHaveValue(secondary);
  await expect(
    page.getByText("No recent pull requests", { exact: true }),
  ).toBeVisible();
});
for (const access of [
  { name: "engineer without Product", product: false, engineer: true },
  { name: "viewer with Product", product: true, engineer: false },
]) {
  test(`Empty application queue: ${access.name}`, async ({ page }) => {
    const { card, count } = await openOverview(page, "empty", access);
    await expect(count).toHaveText("0");
    await expect(page.getByText(/all caught up/)).toBeVisible();
    await card.click();
    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading).toHaveAccessibleName("Recent pull requests 0");
    await expect(
      page.getByText("This list shows up to 30 recent pull requests."),
    ).toBeVisible();
    await expect(
      page.getByText(
        "Pull requests for this application appear here for review.",
      ),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Go to stories" })).toHaveCount(
      0,
    );
  });
}
test("An engineer with Product can open stories from an empty application queue and review documents in Context", async ({
  page,
}) => {
  const { card } = await openOverview(page, "empty", { product: true });
  await card.click();
  await expect(
    page.getByRole("link", { name: "Go to stories" }),
  ).toHaveAttribute("href", "/storefront/product");
  await page
    .getByRole("combobox", { name: "Repository under review" })
    .selectOption("context");
  await expect(
    page.getByText(
      "Pull requests for document changes appear here for review.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Go to stories" })).toHaveCount(
    0,
  );
});

test("shows saved profile photos for activity actors and published story owners", async ({
  page,
}) => {
  await openOverview(page, "empty", {
    product: true,
    engineer: false,
    showAvatars: true,
  });
  const loadedAvatar = '[data-slot="avatar"][data-loading-status="loaded"]';
  await expect(
    page.locator(`${loadedAvatar} img[src$="/avatars/${ownerId}"]`),
  ).toBeVisible();
  await page.goto("/storefront/product");
  await expect(
    page.locator(`${loadedAvatar} img[src$="/avatars/${ownerId}"]`),
  ).toBeVisible();
  await expect(page.getByRole("main").getByText("Ada Lovelace")).toBeVisible();
});
