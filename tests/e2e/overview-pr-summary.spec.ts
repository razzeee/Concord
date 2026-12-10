import { expect, test } from "@playwright/test";

for (const scenario of [
  "outage",
  "request error",
  "not connected",
  "empty",
  "recent",
] as const) {
  test(`Overview primary application pull request summary: ${scenario}`, async ({
    page,
  }) => {
    const id = "2ec2e12b-826b-4eb8-a51b-49912c035be1";
    const secondary = "e702ed96-1052-47bf-9132-242e005587ec";
    const base = `/api/workspaces/${id}`;
    await page.route(
      (url) => url.pathname.startsWith("/api/"),
      async (route) => {
        const { pathname, searchParams } = new URL(route.request().url());
        const fullName =
          searchParams.get("connectionId") === secondary
            ? "team/mobile"
            : "team/web";
        if (
          pathname === `${base}/pull-requests` &&
          scenario === "request error"
        )
          return route.fulfill({ status: 503, json: {} });
        const responses: Record<string, unknown> = {
          "/api/session": {
            user: { name: "Engineer", email: "eng@example.com" },
          },
          "/api/workspaces": [
            {
              id,
              name: "Storefront",
              slug: "storefront",
              roles: ["engineer"],
              capabilities: ["core", "delivery"],
              actions: ["workspace.view", "delivery.use"],
            },
          ],
          [`${base}/repositories`]: [
            { kind: "context", status: "current" },
            {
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
          [`${base}/artifacts`]: { artifacts: [] },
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
              scenario === "recent" && !searchParams.has("delivery")
                ? ["open", "closed", "merged"].map((state, index) => ({
                    number: index + 1,
                    title: `Change ${index + 1}`,
                    state,
                    headRef: "topic",
                    url: `https://forge.example/team/web/pulls/${index + 1}`,
                  }))
                : [],
          },
        };
        return route.fulfill({ json: responses[pathname] ?? [] });
      },
    );
    await page.goto("/storefront");
    const card = page.getByRole("link", { name: /Recent open pull requests/ });
    await expect(card).toContainText(
      "latest 30 pull requests in the primary application",
    );
    await expect(card).toContainText("team/web");
    await expect(card).toHaveAttribute("href", "/storefront/delivery");
    const count = card.locator('[data-slot="card-title"]');
    if (scenario === "outage" || scenario === "request error") {
      await expect(count).toHaveText("Unavailable");
      await expect(
        page.getByText(/Could not check pull requests/),
      ).toBeVisible();
      await expect(page.getByText(/all caught up/)).toHaveCount(0);
    } else if (scenario === "not connected") {
      await expect(count).toHaveText("Not connected");
      await expect(
        page.getByText(/the primary application repository is not connected/),
      ).toBeVisible();
    } else if (scenario === "empty") {
      await expect(count).toHaveText("0");
      await expect(page.getByText(/all caught up/)).toBeVisible();
    } else {
      await expect(count).toHaveText("1");
      await card.click();
      await page.getByRole("button", { name: "team/mobile" }).click();
      await expect(page).toHaveURL(new RegExp(`connectionId=${secondary}`));
      await expect(
        page.getByRole("link", { name: "Open in Forgejo" }),
      ).toHaveAttribute("href", "https://forge.example/team/mobile/pulls");
    }
  });
}
