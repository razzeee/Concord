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
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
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
