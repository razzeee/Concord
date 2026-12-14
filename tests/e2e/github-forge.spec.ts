import { expect, test } from "@playwright/test";

test("an admin can test, save and disconnect GitHub", async ({ page }) => {
  const id = "11111111-2222-4333-8444-555555555555";
  const base = `/api/workspaces/${id}`;
  const account = { id: 8, username: "octo" };
  const baseUrl = "https://github.com";
  const connection = {
    id,
    workspaceId: id,
    provider: "github",
    baseUrl,
    account,
    status: "current",
    errorCode: null,
    generation: 1,
    credentialConfigured: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  let saved = false;
  const sources = new Map<string, object>();
  const choices = ["app", "context"].map((name, index) => ({
    externalRepositoryId: index + 1,
    fullName: `team/${name}`,
    url: `https://github.com/team/${name}.git`,
    defaultBranch: "main",
    push: index === 0,
    admin: false,
  }));
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === `${base}/git-forge/project`)
        return route.fulfill({
          json: {
            connectionId: id,
            generation: 1,
            accessible: 5,
            repositories: choices,
          },
        });
      if (path === `${base}/repositories`)
        return route.fulfill({ json: [...sources.values()] });
      if (path.startsWith(`${base}/repositories/`)) {
        const kind = path.split("/").at(-1)!;
        if (request.method() === "DELETE") {
          sources.delete(kind);
          return route.fulfill({ status: 204 });
        }
        const index = kind === "primary_application" ? 0 : 1;
        const choice = choices[index]!;
        expect(request.postDataJSON()).toEqual({
          url: choice.url,
          ref: "main",
          project: {
            connectionId: id,
            generation: 1,
            externalRepositoryId: index + 1,
          },
        });
        const source = {
          id: crypto.randomUUID(),
          workspaceId: id,
          kind,
          url: choice.url,
          ref: "main",
          generation: 1,
          sourceGeneration: 1,
          status: "current",
          revision: "a".repeat(40),
          provider: null,
        };
        sources.set(kind, source);
        return route.fulfill({ status: 202, json: source });
      }
      if (path === `${base}/events`)
        return route.fulfill({ contentType: "text/event-stream", body: "" });
      if (path === `${base}/git-forge/test` || path === `${base}/git-forge`) {
        if (["POST", "PUT"].includes(request.method())) {
          expect(request.postDataJSON()).toEqual({
            provider: "github",
            baseUrl,
            token: "example",
          });
          if (request.method() === "POST")
            return route.fulfill({ json: account });
          saved = true;
        }
        if (request.method() === "DELETE") {
          saved = false;
          return route.fulfill({ status: 204 });
        }
        return saved
          ? route.fulfill({ json: connection })
          : route.fulfill({
              status: 404,
              json: { error: { code: "not_found" } },
            });
      }
      const data: Record<string, unknown> = {
        "/api/session": {
          user: { id, name: "Admin", email: "admin@example.com" },
        },
        "/api/account/theme": { themePreference: "system" },
        "/api/workspaces": [
          {
            id,
            name: "Billing",
            slug: "billing",
            roles: ["admin"],
            capabilities: ["core"],
            actions: [
              "workspace.view",
              "repositories.manage",
              "workspace.setup",
            ],
          },
        ],
      };
      return route.fulfill({ json: data[path] ?? [] });
    },
  );
  await page.goto("/billing/repositories");
  const provider = page.getByLabel("Provider", { exact: true });
  await provider.selectOption("github");
  await expect(page.getByLabel("Git host base URL")).toHaveValue(baseUrl);
  const token = page.getByLabel("Access token", { exact: true });
  await token.fill("example");
  await page.getByRole("button", { name: "Test connection" }).click();
  await expect(page.getByText("Connection succeeded for octo.")).toBeVisible();
  await page.getByRole("button", { name: "Save connection" }).click();
  await expect(page.getByText("GitHub host", { exact: true })).toBeVisible();
  await expect(page.getByLabel("New access token")).toHaveValue("");
  const setup = page
    .locator("section")
    .filter({
      has: page.getByRole("heading", { name: "Connect an existing project" }),
    })
    .last();
  const load = setup.getByRole("button", { name: "Check public repositories" });
  await load.click({ timeout: 5000 });
  await expect(
    setup.getByText(/credential can list 5 repositories/i),
  ).toBeVisible();
  await setup.getByLabel("Application repository").selectOption("1");
  await expect(setup.getByText(/push allowed/i)).toBeVisible();
  await setup.getByRole("button", { name: "Connect application" }).click();
  await expect(setup.getByText(/team\/app.git/)).toBeVisible();
  await page.reload();
  await load.click();
  await expect(setup.getByText(/team\/app.git/)).toBeVisible();
  await setup.getByLabel("Separate context repository").selectOption("2");
  await expect(setup.getByText(/push unavailable/i)).toBeVisible();
  await setup.getByRole("button", { name: "Connect context" }).click();
  await expect(setup.getByText(/team\/context.git/)).toBeVisible();
  for (const name of ["Primary application", "Context repository"]) {
    await page
      .getByRole("article")
      .filter({ hasText: name })
      .getByRole("button", { name: "Remove", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Remove repository", exact: true })
      .click();
    await expect(
      setup.getByLabel(
        name === "Primary application"
          ? "Application repository"
          : "Separate context repository",
      ),
    ).toBeVisible();
  }
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Disconnect" })
    .click();
  await expect(
    page.getByText("No external git host is connected to this workspace."),
  ).toBeVisible();
  await expect(provider).toHaveValue("forgejo");
});
